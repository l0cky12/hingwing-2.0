import type RFB from '@novnc/novnc'
import type { BotId, Control, Screen, ScreenView } from '@highwing/hermes/domain'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { blobUrlOf } from '../bots/pictures'
import { Epoch, run, useTopic } from '../store'
import { CARD_WORDS, closeComputer, closedWords, CONTROL_WORDS, failedWords, pressOf, showComputer, stepFixOf, stoppedWords, useComputerShown, WAIT_WORDS } from './computer-model'
import { askForPort, portSocket } from './port'

const close = () => closeComputer()

function useFrame(thumbnail: string | null): string | null {
  const url = useMemo(() => (thumbnail === null ? null : blobUrlOf(thumbnail)), [thumbnail])
  useEffect(() => () => {
    if (url !== null) URL.revokeObjectURL(url)
  }, [url])
  return url
}

/** Above the composer while the agent uses its screen: the latest frame, and the way into the live view. */
export function ComputerCard({ control, thumbnail }: { readonly control: Control; readonly thumbnail: string | null }) {
  const frame = useFrame(thumbnail)
  return (
    <div className="computer-card">
      <button type="button" aria-label="Open screen" onClick={() => showComputer(true)}>
        {frame === null ? <span className="computer-thumb" /> : <img className="computer-thumb" src={frame} alt="" data-frame="shown" />}
        <span>{CARD_WORDS[control]}</span>
      </button>
    </div>
  )
}

/**
 * noVNC draws a JPEG or PNG rectangle of the screen from a `data:` URL (core/display.js `imageRect`), which the window's
 * policy refuses, so this view's display draws each from a `blob:` URL instead.
 */
function drawFromBlobs({ _display: display }: RFB) {
  display.imageRect = (x, y, width, height, mime, bytes) => {
    if (width === 0 || height === 0) return
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
    const img = new Image()
    const free = () => URL.revokeObjectURL(url)
    img.addEventListener('load', free, { once: true })
    img.addEventListener('error', free, { once: true })
    img.src = url
    display._renderQPush({ type: 'img', img, x, y, width, height })
  }
}

type Live = { readonly at: 'connecting' } | { readonly at: 'live' } | { readonly at: 'closed'; readonly code: number }

/** The screen itself, over a port main opens to Hermes. Input reaches it only while `control` is `you`, and Hermes checks that too. */
function LiveScreen({ control }: { readonly control: Control }) {
  const epoch = useContext(Epoch)
  const target = useRef<HTMLDivElement>(null)
  const rfb = useRef<RFB | null>(null)
  const [live, setLive] = useState<Live>({ at: 'connecting' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let gone = false
    let code = 1000
    const watch = (viewer: RFB) => {
      drawFromBlobs(viewer)
      viewer.scaleViewport = true
      viewer.viewOnly = true
      viewer.addEventListener('connect', () => setLive({ at: 'live' }))
      viewer.addEventListener('disconnect', () => {
        rfb.current = null
        if (gone) return
        if (closedWords(code).again) setAttempt(at => at + 1)
        else setLive({ at: 'closed', code })
      })
      rfb.current = viewer
    }
    setLive({ at: 'connecting' })
    const withdraw = askForPort(epoch, port => {
      // noVNC reads the window as it loads, so it is loaded only when a view opens.
      void import('@novnc/novnc').then(({ default: Viewer }) => {
        if (gone || target.current === null) return port.close()
        watch(new Viewer(target.current, portSocket(port, closed => (code = closed)), { shared: true }))
      })
    })
    return () => {
      gone = true
      withdraw()
      rfb.current?.disconnect()
      rfb.current = null
    }
  }, [epoch, attempt])

  useEffect(() => {
    if (rfb.current === null) return
    rfb.current.viewOnly = control !== 'you'
    if (control === 'you') rfb.current.focus()
  }, [control, live])

  return (
    <div className="computer-live" data-live={live.at} data-control={control}>
      <div className="computer-canvas" ref={target} hidden={live.at === 'closed'} />
      {live.at === 'connecting' && <p className="preview-note" role="status">Connecting to the screen</p>}
      {live.at === 'closed' && (
        <div className="preview-failed" role="alert">
          <p>{closedWords(live.code).words}</p>
          <button type="button" onClick={() => setAttempt(at => at + 1)}>Reconnect</button>
        </div>
      )}
    </div>
  )
}

/** At the foot of the sidebar, for a bot whose Hermes can show its screen: the way into the view, whether or not the screen runs. */
export function ScreenButton() {
  const state = useTopic('screen')?.screen.state
  const shown = useComputerShown()
  if (state === undefined || state === 'asking' || state === 'unavailable') return null
  return (
    <button type="button" className="screen-open" aria-label="Bot screen" aria-pressed={shown} title="The open bot's screen" onClick={() => (shown ? closeComputer() : showComputer(true))}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="11.5" rx="1.5" /><path d="M9 20h6M12 16.5V20" /></svg>
    </button>
  )
}

function InstallLog({ log }: { readonly log: readonly string[] }) {
  const end = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    if (end.current !== null) end.current.scrollTop = end.current.scrollHeight
  }, [log])
  return log.length === 0 ? null : <pre ref={end} className="computer-log" role="log" aria-label="Install log" tabIndex={0}>{log.join('\n')}</pre>
}

/** What the view shows in the screen's place while none runs: why, and Start or Install where Hermes can do either. */
function StoppedScreen({ bot, screen, onSaid }: { readonly bot: BotId | null; readonly screen: Exclude<Screen, { state: 'on' }>; readonly onSaid: (said: string | null) => void }) {
  const [pressing, setPressing] = useState(false)
  useEffect(() => void run({ do: 'checkScreen', bot }), [bot])
  if (screen.state !== 'off') {
    return (
      <div className="preview-page computer-stopped">
        <p className="preview-note" role="status">{WAIT_WORDS[screen.state]}</p>
        {screen.state === 'installing' && <InstallLog log={screen.log} />}
      </div>
    )
  }
  const { words, detail, command, press } = stoppedWords(screen.setup)
  const act = async (verb: NonNullable<typeof press>['do']) => {
    setPressing(true)
    const outcome = await run({ do: verb, bot })
    setPressing(false)
    onSaid(outcome.ok ? null : outcome.refusal.message)
  }
  return (
    <div className="preview-page computer-stopped">
      <p className="computer-off">{words}</p>
      <p className="preview-note">{detail}</p>
      {command !== null && <code className="computer-command">{command}</code>}
      {press !== null && <button type="button" className="primary" disabled={pressing} onClick={() => void act(press.do)}>{press.label}</button>}
      {screen.failed !== null && <p className="computer-failed" role="alert">{failedWords(screen.failed)}</p>}
      <InstallLog log={screen.log} />
    </div>
  )
}

/** Under a `computer_use` step that found no display: why, in plain words, and Start where the open chat's bot's screen can simply start. */
export function ScreenFix() {
  const view = useTopic('screen') ?? null
  const [said, setSaid] = useState<string | null>(null)
  const [pressing, setPressing] = useState(false)
  const { words, press } = stepFixOf(view?.screen)
  const act = async (how: NonNullable<typeof press>['act']) => {
    if (how === 'open') return showComputer(true)
    if (view === null) return
    setPressing(true)
    const outcome = await run({ do: 'startScreen', bot: view.bot })
    setPressing(false)
    setSaid(outcome.ok ? null : outcome.refusal.message)
  }
  return (
    <div className="step-fix">
      <p>{words}</p>
      {press !== null && <button type="button" disabled={pressing} onClick={() => void act(press.act)}>{press.label}</button>}
      {said !== null && <p className="computer-failed" role="alert">{said}</p>}
    </div>
  )
}

/** Over the window whenever Hermes waits for the sudo password of an install, whatever chat or page is open. Nothing typed here is kept. */
export function ScreenPassword() {
  const ask = useTopic('screenAsk') ?? null
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const [filled, setFilled] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const id = ask?.requestId ?? null
  useLayoutEffect(() => {
    if (id !== null && dialog.current?.open === false) dialog.current.showModal()
    setFilled(false)
    setSaid(null)
  }, [id])
  if (ask === null) return null
  const answer = async (password: string | null) => {
    if (field.current !== null) field.current.value = ''
    setFilled(false)
    const outcome = await run({ do: 'answerScreenAsk', requestId: ask.requestId, password })
    setSaid(outcome.ok ? null : outcome.refusal.message)
  }
  return (
    <dialog ref={dialog} className="remove screen-password" aria-labelledby="screen-password-title" aria-describedby="screen-password-detail" onCancel={event => { event.preventDefault(); void answer(null) }}>
      <p id="screen-password-title" className="remove-count">Hermes needs the sudo password</p>
      <p id="screen-password-detail">It installs the screen&rsquo;s programs on the machine it runs on, and that machine asks for the password of the account Hermes runs as. Highwing sends it to Hermes and keeps no copy.</p>
      {ask.command !== null && <code className="computer-command">{ask.command}</code>}
      <form data-private="" onSubmit={event => { event.preventDefault(); if (filled) void answer(field.current?.value ?? '') }}>
        <input key={ask.requestId} ref={field} type="password" autoComplete="off" spellCheck={false} aria-label="Sudo password" placeholder="Sudo password" autoFocus onInput={event => setFilled(event.currentTarget.value !== '')} />
        {said !== null && <p className="computer-failed" role="alert">{said}</p>}
        <div className="remove-choices">
          <button type="button" onClick={() => void answer(null)}>Cancel install</button>
          <button type="submit" className="primary" disabled={!filled}>Send password</button>
        </div>
      </form>
    </dialog>
  )
}

/** The pane beside the chat that shows the open chat's bot's screen. */
export function ComputerView({ view: { bot, screen } }: { readonly view: ScreenView }) {
  const [said, setSaid] = useState<string | null>(null)
  const [pressing, setPressing] = useState(false)
  const press = screen.state === 'on' ? pressOf(screen.control) : null
  useEffect(() => setSaid(null), [bot, screen.state])
  // A second press while Hermes moves the lease would act on the screen as it was, so the button waits for the first.
  const act = async (take: boolean) => {
    setPressing(true)
    const outcome = await run(take ? { do: 'takeControl', bot } : { do: 'handBack', bot })
    setPressing(false)
    setSaid(outcome.ok ? null : outcome.refusal.message)
  }
  return (
    <section className="preview computer" role="region" aria-label="Screen">
      <header className="preview-head">
        <button type="button" className="preview-back" onClick={close}>Back to chat</button>
        <h2>Screen</h2>
        {screen.state === 'on' && <span className="computer-control" role="status" data-control={screen.control}>{CONTROL_WORDS[screen.control]}</span>}
        {press !== null && <button type="button" disabled={pressing} onClick={() => void act(press.take)}>{press.label}</button>}
        <button type="button" className="preview-close" aria-label="Close screen" title="Close screen" onClick={close}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>
      {said !== null && <p className="computer-said" role="alert">{said}</p>}
      {screen.state === 'on'
        ? <LiveScreen key={bot ?? ''} control={screen.control} />
        : <StoppedScreen key={bot ?? ''} bot={bot} screen={screen} onSaid={setSaid} />}
    </section>
  )
}
