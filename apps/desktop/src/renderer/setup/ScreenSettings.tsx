import type { BotId } from '@highwing/hermes/domain'
import { useEffect, useId, useState } from 'react'
import { Switch } from '../chrome/Switch'
import { screenAutoStart, setScreenAutoStart, useTopic } from '../store'
import { BotRow, type BotPick } from './BotPick'

type Read = { readonly at: 'reading' } | { readonly at: 'read'; readonly on: boolean } | { readonly at: 'failed'; readonly words: string }

/** Whether the picked bot's Hermes starts its screen by itself. Hermes keeps the setting, so the row asks it each time it shows, for each bot and each connection. */
export function ScreenAutoStart({ pick }: { readonly pick: BotPick }) {
  const online = useTopic('link')?.state === 'online'
  return (
    <div className="card rows">
      {online && <BotRow pick={pick} keeps="screen setting" />}
      <AutoStartRow key={`${pick.target ?? ''} ${online}`} bot={pick.target} name={pick.bot?.name ?? null} online={online} />
    </div>
  )
}

function AutoStartRow({ bot, name, online }: { readonly bot: BotId | null; readonly name: string | null; readonly online: boolean }) {
  const [read, setRead] = useState<Read>({ at: 'reading' })
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [tries, setTries] = useState(0)
  const id = useId()

  useEffect(() => {
    if (!online) return
    let current = true
    setRead({ at: 'reading' })
    void screenAutoStart(bot).then(outcome => {
      if (current) setRead(outcome.ok ? { at: 'read', on: outcome.value } : { at: 'failed', words: outcome.refusal.message })
    })
    return () => { current = false }
  }, [online, bot, tries])

  const change = async (on: boolean) => {
    setSaving(true)
    setProblem(null)
    const outcome = await setScreenAutoStart(bot, on)
    setSaving(false)
    if (outcome.ok) return setRead({ at: 'read', on: outcome.value })
    setProblem(outcome.refusal.message)
    // A save that got no answer may have landed, so the switch shows nothing until Hermes says what it holds.
    setTries(count => count + 1)
  }

  return (
    <div className="row">
      <div className="text">
        <p className="label" id={id}>Start the screen automatically when the bot needs it</p>
        <p className="desc" id={`${id}-desc`}>
          Hermes starts {name ?? 'this bot'}&rsquo;s screen the first time it uses its computer, where the machine Hermes runs on has no display.
        </p>
        {!online && <p className="desc">Connect to Hermes to change this.</p>}
        {online && read.at === 'reading' && <p className="desc">Asking Hermes…</p>}
        {online && read.at === 'failed' && <p className="desc problem-line" role="alert">{read.words}</p>}
        {problem !== null && <p className="desc problem-line" role="alert">{problem}</p>}
      </div>
      <div className="control">
        {online && read.at === 'failed'
          ? <button type="button" className="btn" onClick={() => setTries(count => count + 1)}>Try again</button>
          : <Switch aria-labelledby={id} aria-describedby={`${id}-desc`} checked={read.at === 'read' && read.on} disabled={!online || read.at !== 'read' || saving} onChange={event => void change(event.target.checked)} />}
      </div>
    </div>
  )
}
