import type { BackgroundProcess, CommandOutcome, ControlAction, ProcessId, SessionControl, SessionId } from '@highwing/hermes/domain'
import type { PlanView } from '@highwing/thread'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ICON } from '../chrome/icons'
import { CopyButton } from '../chat/Copy'
import { branches, Entries } from '../chat/Helpers'
import { cx } from '../chat/Step'
import { doingNow, usePlanLine, type PlanSource } from './plan-line'
import { countsDown, goalParts, heartbeatParts, lastLines, loopParts, pressesOf, processChip, processesParts, processesWords, ranWords, tookWords, VERDICT_WORDS, type Card, type Press, type ProcessChip } from './stack'

interface StatusStackProps {
  readonly chat: SessionId
  /** The chat's newest plan. undefined while the thread is not read yet. */
  readonly plan: PlanSource | null | undefined
  readonly processes: readonly BackgroundProcess[]
  readonly control: SessionControl | null
  readonly disabled: boolean
  readonly onKill: (processId: ProcessId) => Promise<CommandOutcome>
  readonly onControl: (action: ControlAction) => Promise<CommandOutcome<string | null>>
  /** Where focus goes when the plan line it was on goes away. */
  readonly returnFocus: () => void
}

type Row = Card | 'processes'
type Said = { readonly words: string; readonly refused: boolean } | null

function flip<T>(held: ReadonlySet<T>, item: T): ReadonlySet<T> {
  const next = new Set(held)
  if (!next.delete(item)) next.add(item)
  return next
}

function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])
  return now
}

interface PanelProps {
  readonly title: string
  readonly parts: readonly string[]
  readonly open: boolean
  readonly onToggle: () => void
  readonly live?: boolean
  readonly children: ReactNode
}

function Panel({ title, parts, open, onToggle, live = false, children }: PanelProps) {
  return (
    <div className={open ? 'panel open' : 'panel'}>
      <button type="button" className="head" aria-expanded={open} onClick={onToggle}>
        {live && <span className="live" aria-hidden="true" />}
        <span className="title">{title}</span>
        {parts.map(part => <span key={part} className="count"> {part}</span>)}
        <span className="chev" aria-hidden="true" />
      </button>
      {open && <div className="record">{children}</div>}
    </div>
  )
}

interface PlanRowProps {
  readonly plan: PlanView
  readonly open: boolean
  readonly live: boolean
  readonly onToggle: () => void
  readonly onHide: () => void
  readonly returnFocus: () => void
}

function PlanRow({ plan, open, live, onToggle, onHide, returnFocus }: PlanRowProps) {
  const list = useId()
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = box.current
    return () => {
      if (element?.contains(document.activeElement) === true) returnFocus()
    }
  }, [returnFocus])
  const doing = doingNow(plan)
  return (
    <div ref={box} className={cx('panel', 'plan-line', open && 'open', live && 'live')}>
      <button type="button" className="head" aria-expanded={open} {...(open ? { 'aria-controls': list } : {})} onClick={onToggle}>
        <span className="title">Plan</span>
        <span className="plan-line-bar" aria-hidden="true"><span style={{ width: `${plan.total === 0 ? 100 : Math.round((100 * plan.done) / plan.total)}%` }} /></span>
        <span className="count">{plan.done} of {plan.total}</span>
        {doing !== null && <span className="plan-line-doing">{doing.text}</span>}
        <span className="chev" aria-hidden="true" />
      </button>
      <button type="button" className="plan-line-hide" aria-label="Hide plan" onClick={onHide}>Hide</button>
      {open && <ul className="items plan-line-items" id={list} aria-label="Plan entries"><Entries rows={branches(plan.entries)} /></ul>}
    </div>
  )
}

const GLYPH: Readonly<Record<ProcessChip['is'], ReactNode>> = {
  running: <circle cx="12" cy="12" r="4" fill="currentColor" stroke="none" />,
  done: <path d="M20 6 9 17l-5-5" />,
  failed: <path d="M18 6 6 18M6 6l12 12" />,
  stopped: <rect width="10" height="10" x="7" y="7" rx="1" />,
  lost: <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" />,
  ended: <path d="M5 12h14" />
}

export function StatusStack({ chat, plan, processes, control, disabled, onKill, onControl, returnFocus }: StatusStackProps) {
  const [open, setOpen] = useState<ReadonlySet<Row>>(new Set())
  const [sending, setSending] = useState(false)
  const [asking, setAsking] = useState<{ readonly card: Card; readonly press: Press } | null>(null)
  const [said, setSaid] = useState<Said>(null)
  const [whole, setWhole] = useState<ReadonlySet<ProcessId>>(new Set())
  const trigger = useRef<HTMLButtonElement | null>(null)
  const goal = control?.goal ?? null
  const loop = control?.loop ?? null
  const heartbeat = control?.heartbeat ?? null
  const now = useNow(loop !== null && countsDown(loop))
  const off = disabled || sending
  const planLine = usePlanLine(chat, plan)
  const { line } = planLine
  const planShown = plan && line.is !== 'none' && line.is !== 'hidden' ? { plan: plan.plan, live: plan.running, open: line.open } : null

  const toggle = (row: Row) => setOpen(held => flip(held, row))
  const toggleWhole = (id: ProcessId) => setWhole(held => flip(held, id))

  const send = async <T,>(call: () => Promise<CommandOutcome<T>>, words: (value: T) => string | null) => {
    setSending(true)
    setSaid(null)
    const outcome = await call().finally(() => setSending(false))
    const shown = outcome.ok ? words(outcome.value) : outcome.refusal.message
    setSaid(shown === null ? null : { words: shown, refused: !outcome.ok })
  }

  const settle = () => {
    setAsking(null)
    trigger.current?.focus()
  }

  const presses = (card: Card, status: Parameters<typeof pressesOf>[1], waiting = false) => (
    <>
      <div className="presses">
        {pressesOf(card, status, waiting).map(press => (
          <button
            key={press.act} type="button" aria-label={`${press.words} ${card}`} disabled={off}
            onClick={event => {
              trigger.current = event.currentTarget
              if (press.ask === null) void send(() => onControl({ act: press.act }), words => words)
              else setAsking({ card, press })
            }}
          >
            {press.words}
          </button>
        ))}
      </div>
      {asking?.card === card && (
        <div className="confirm" role="alert">
          <p>{asking.press.ask}</p>
          <button type="button" className="primary" disabled={off} onClick={() => { settle(); void send(() => onControl({ act: asking.press.act }), words => words) }}>
            {asking.press.words} {card}
          </button>
          <button type="button" autoFocus onClick={settle}>Cancel</button>
        </div>
      )}
    </>
  )

  return (
    <>
      {(processes.length > 0 || goal !== null || loop !== null || heartbeat !== null || planShown !== null) && (
        <section className="status-stack" aria-label="Working beside the chat">
          {processes.length > 0 && (
            <Panel
              title={processesWords(processes)} parts={processesParts(processes)} live={processes.some(process => process.state.s === 'running')}
              open={open.has('processes')} onToggle={() => toggle('processes')}
            >
              {processes.map(process => {
                const chip = processChip(process)
                const took = tookWords(process)
                const shown = whole.has(process.id)
                const tail = lastLines(process.tail)
                return (
                  <section key={process.id} className={`process ${chip.is}`}>
                    <div className="process-head">
                      <button type="button" className="command" aria-expanded={shown} onClick={() => toggleWhole(process.id)}>
                        <code>{process.command}</code>
                      </button>
                      <span className="outcome"><svg {...ICON}>{GLYPH[chip.is]}</svg>{chip.words}</span>
                      {took !== null && <span className="took">{took}</span>}
                      {chip.is === 'running' && (
                        <button type="button" className="stop" aria-label="Stop process" disabled={off} onClick={() => void send(() => onKill(process.id), () => null)}>Stop</button>
                      )}
                    </div>
                    {shown && <div className="copyable whole"><pre>{process.command}</pre><CopyButton text={process.command} name="Copy command" /></div>}
                    {process.tail !== '' && <pre className="tail">{shown ? process.tail.replace(/\n$/, '') : tail.shown}</pre>}
                    {tail.cut > 0 && (
                      <button type="button" className="more" aria-expanded={shown} onClick={() => toggleWhole(process.id)}>
                        {shown ? 'Show less' : `Show full output (${tail.cut} more ${tail.cut === 1 ? 'line' : 'lines'})`}
                      </button>
                    )}
                  </section>
                )
              })}
            </Panel>
          )}
          {goal !== null && (
            <Panel title="Goal" parts={goalParts(goal)} open={open.has('goal')} onToggle={() => toggle('goal')}>
              <p>{goal.title}</p>
              {goal.verdict !== null && <p className="quiet">Last check: {VERDICT_WORDS[goal.verdict.is]}{goal.verdict.why === null ? '' : `. ${goal.verdict.why}`}</p>}
              {goal.subgoals.length > 0 && (
                <>
                  <h4>Criteria</h4>
                  <ol>{goal.subgoals.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
                </>
              )}
              {presses('goal', goal.status, goal.waiting !== null)}
            </Panel>
          )}
          {loop !== null && (
            <Panel title="Loop" parts={loopParts(loop, now)} open={open.has('loop')} onToggle={() => toggle('loop')}>
              <p>{loop.prompt}</p>
              <p className="quiet">{ranWords(loop.ticks.fired, loop.ticks.max)}</p>
              {presses('loop', loop.status)}
            </Panel>
          )}
          {heartbeat !== null && (
            <Panel title="Heartbeat" parts={heartbeatParts(heartbeat)} open={open.has('heartbeat')} onToggle={() => toggle('heartbeat')}>
              <p>{heartbeat.prompt}</p>
              <p className="quiet">{ranWords(heartbeat.fired, 0)}</p>
              {presses('heartbeat', heartbeat.status)}
            </Panel>
          )}
          {planShown !== null && <PlanRow {...planShown} onToggle={planLine.toggle} onHide={planLine.hide} returnFocus={returnFocus} />}
        </section>
      )}
      <p className={said?.refused ? 'stack-said err' : 'stack-said'} role="status">{said?.words}</p>
    </>
  )
}
