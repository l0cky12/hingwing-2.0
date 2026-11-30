import { COMPUTER_USE, computerUseHint, computerUseLine, CUA_DRIVER, setupSucceeded, type BotId, type ComputerUseStatus, type SetupRun } from '@highwing/hermes/domain'
import { useEffect, useState } from 'react'
import { run } from '../store'

export type ReadState = { readonly at: 'reading' } | { readonly at: 'read'; readonly status: ComputerUseStatus } | { readonly at: 'refused'; readonly words: string; readonly retry: boolean }

/** The setup Hermes runs in the background for a toolset, and how far it has got. `whyStopped` says why a run that has stopped did not finish. */
export interface SetupState {
  readonly toolset: string
  readonly key: string
  readonly at: 'starting' | 'running' | 'done' | 'failed'
  readonly lines: readonly string[]
  readonly whyStopped: string | null
}

const POLL_MS = 1_200
const POLLS = 150
const LOG_LINES = 8
const NAMES: { readonly [key: string]: string } = { [CUA_DRIVER]: 'cua-driver' }
const nameOf = (key: string) => NAMES[key] ?? key

const stopped = (read: SetupRun): string => (read.exitCode === null ? "Hermes didn't say how the install ended." : `It stopped with exit code ${read.exitCode}.`)

export function useComputerUse(bot: BotId | null, listed: boolean) {
  const [read, setRead] = useState<ReadState>({ at: 'reading' })
  const [setup, setSetup] = useState<SetupState | null>(null)
  const [round, setRound] = useState(0)
  const [followed, setFollowed] = useState(0)

  useEffect(() => {
    setSetup(null)
  }, [bot])

  useEffect(() => {
    if (!listed) return
    let over = false
    setRead({ at: 'reading' })
    void run({ do: 'computerUse', bot }).then(outcome => {
      if (!over) setRead(outcome.ok ? { at: 'read', status: outcome.value } : { at: 'refused', words: outcome.refusal.message, retry: outcome.refusal.kind !== 'unsupported' })
    })
    return () => { over = true }
  }, [bot, listed, round])

  const running = setup?.at === 'running' ? followed : null
  useEffect(() => {
    if (running === null) return
    let over = false
    let timer: number | undefined
    const poll = (attempt: number) => {
      timer = window.setTimeout(() => {
        void run({ do: 'toolsetSetup', bot }).then(outcome => {
          if (over) return
          if (!outcome.ok) return setSetup(held => held && { ...held, at: 'failed', whyStopped: outcome.refusal.message })
          const { running: on, lines } = outcome.value
          if (on && attempt < POLLS) {
            setSetup(held => held && { ...held, lines })
            return poll(attempt + 1)
          }
          const done = setupSucceeded(outcome.value)
          setSetup(held => held && { ...held, at: done ? 'done' : 'failed', lines, whyStopped: done ? null : on ? 'Highwing stopped waiting for it.' : stopped(outcome.value) })
          if (done) setRound(before => before + 1)
        })
      }, POLL_MS)
    }
    poll(0)
    return () => {
      over = true
      window.clearTimeout(timer)
    }
  }, [bot, running])

  const follow = (toolset: string, key: string) => {
    setSetup({ toolset, key, at: 'running', lines: [], whyStopped: null })
    setFollowed(before => before + 1)
  }
  const install = async () => {
    setSetup({ toolset: COMPUTER_USE, key: CUA_DRIVER, at: 'starting', lines: [], whyStopped: null })
    const started = await run({ do: 'startToolsetSetup', bot, toolset: COMPUTER_USE, key: CUA_DRIVER })
    if (started.ok) follow(COMPUTER_USE, CUA_DRIVER)
    else setSetup({ toolset: COMPUTER_USE, key: CUA_DRIVER, at: 'failed', lines: [], whyStopped: started.refusal.message })
  }
  return { read, setup, follow, install, recheck: () => setRound(before => before + 1) }
}

interface StatusProps {
  readonly state: ReadState
  readonly setup: SetupState | null
  readonly onInstall: () => void
  readonly onRecheck: () => void
}

export function ComputerUseNote({ state, setup, onInstall, onRecheck }: StatusProps) {
  if (state.at === 'reading') return <p className="hub-detail" data-wrap role="status">Checking whether computer use is ready…</p>
  if (state.at === 'refused') {
    return (
      <>
        <p className="hub-detail" data-wrap role="status">{state.words}</p>
        {state.retry && <div className="hub-steps"><button type="button" aria-label="Check computer use again" onClick={onRecheck}>Check again</button></div>}
      </>
    )
  }
  const { status } = state
  const hint = computerUseHint(status)
  const busy = setup?.at === 'starting' || setup?.at === 'running'
  return (
    <>
      <p className="hub-detail" data-wrap data-ready={status.at === 'installed' && status.ready === true ? true : undefined} role="status">{computerUseLine(status)}</p>
      {status.at === 'installed' && status.attention.map(check => <p key={check.label} className="hub-detail" data-wrap>{`${check.label}: ${check.message}`}</p>)}
      {status.at === 'installed' && status.error !== null && <p className="hub-detail" data-wrap>{status.error}</p>}
      {hint !== null && <p className="hub-detail" data-wrap>{hint}</p>}
      <div className="hub-steps">
        {status.at === 'missing' && setup?.at !== 'failed' && <button type="button" aria-label="Install cua-driver" disabled={busy} onClick={onInstall}>Install cua-driver</button>}
        {status.at !== 'unsupported' && <button type="button" aria-label="Check computer use again" disabled={busy} onClick={onRecheck}>Check again</button>}
      </div>
    </>
  )
}

export function SetupNote({ setup, onAgain }: { readonly setup: SetupState; readonly onAgain: (() => void) | null }) {
  const name = nameOf(setup.key)
  const shown = setup.lines.slice(-LOG_LINES)
  return (
    <>
      {setup.at === 'starting' && <p className="hub-detail" data-wrap role="status">{`Starting the ${name} install…`}</p>}
      {setup.at === 'running' && <p className="hub-detail" data-wrap role="status">{`Installing ${name}…`}</p>}
      {setup.at === 'done' && <p className="hub-detail" data-wrap role="status">{`Installed ${name}.`}</p>}
      {setup.at === 'failed' && <p className="hub-problem" role="alert">{`The ${name} install didn't finish. ${setup.whyStopped ?? ''}`.trim()}</p>}
      {shown.length > 0 && <pre className="hub-log" aria-label={`${name} install log`}>{shown.join('\n')}</pre>}
      {setup.at === 'failed' && onAgain !== null && <div className="hub-steps"><button type="button" aria-label={`Install ${name} again`} onClick={onAgain}>Install again</button></div>}
    </>
  )
}
