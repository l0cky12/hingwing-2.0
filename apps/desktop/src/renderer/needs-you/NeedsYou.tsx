import { NO_ATTENTION, type PromptId, type PromptReply, type SessionId } from '@highwing/hermes/domain'
import { threadView, type AskCard as Ask, type ThreadNode } from '@highwing/thread'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { Avatar } from '../bots/Avatar'
import { AskCard, type RequestAnswer } from '../chat/Asks'
import { NONE_OPEN } from '../chat/open'
import { Node } from '../chat/Thread'
import { TIME_ZONE, useWakeAt } from '../chat/wake'
import { Bar } from '../chrome/Chrome'
import { run, useTopic } from '../store'
import { NOTHING_WAITS, OTHER_CHATS_UNSEEN, waitRows, type WaitRow } from './needs-you-view'

const isAsking = (node: ThreadNode) => node.kind === 'prompt' && node.card.state === 'asking'
const NO_TOGGLE = () => {}

function HeldAsk({ card, onAnswer }: { readonly card: Ask; readonly onAnswer: RequestAnswer }) {
  const [changing, setChanging] = useState<string | null>(null)
  return <AskCard card={card} changing={changing} onChange={setChanging} onAnswer={onAnswer} />
}

function HeldCards({ chat }: { readonly chat: SessionId }) {
  const session = useTopic(`session:${chat}`)
  const [tick, wake] = useReducer((count: number) => count + 1, 0)
  const view = useMemo(() => (session === undefined ? null : threadView(session, { now: Date.now(), timeZone: TIME_ZONE })), [session, tick])
  useWakeAt(view?.changesAt ?? null, tick, wake)
  const onAnswer = useCallback(async (promptId: PromptId, reply: PromptReply) => {
    const outcome = await run({ do: 'answer', sessionId: chat, promptId, reply })
    return outcome.ok ? outcome.value : undefined
  }, [chat])
  const onAnswerRequest = useCallback<RequestAnswer>(async (requestId, reply) => (await run({ do: 'answer', sessionId: chat, requestId, reply })).ok, [chat])
  if (view === null) return null
  const prompts = view.turns.at(-1)?.nodes.filter(isAsking) ?? []
  return (
    <div className="needs-you-cards">
      {prompts.map(node => <Node key={node.key} node={node} endTone="asking" elapsed={null} open={NONE_OPEN} onToggle={NO_TOGGLE} onAnswer={onAnswer} onAskAgain={null} helpers={null} />)}
      {view.asks.map(card => <HeldAsk key={card.key} card={card} onAnswer={onAnswerRequest} />)}
    </div>
  )
}

export interface Note { readonly chat: SessionId; readonly words: string }

interface WaitsProps {
  readonly rows: readonly WaitRow[]
  readonly everyChat: boolean
  readonly note: Note | null
  readonly onOpen: (row: WaitRow) => void
  readonly cards: (chat: SessionId) => ReactNode
}

export function Waits({ rows, everyChat, note, onOpen, cards }: WaitsProps) {
  return (
    <>
      {rows.length === 0 && <p className="notice">{NOTHING_WAITS}</p>}
      {!everyChat && <p className="notice">{OTHER_CHATS_UNSEEN}</p>}
      {rows.length > 0 && (
        <ul className="needs-you-rows">
          {rows.map(row => {
            const bot = row.face?.name ?? null
            return (
              <li key={row.chat} className="needs-you-row">
                <button type="button" className="needs-you-chat" aria-label={`Open ${row.title}${bot === null ? '' : `, ${bot}`}, ${row.waited}`} onClick={() => onOpen(row)}>
                  {row.face !== null && <Avatar bot={row.face} size={32} />}
                  <span className="needs-you-names">
                    <span className="needs-you-title">{row.title}</span>
                    <span className="needs-you-detail">{bot === null ? row.waited : `${bot} · ${row.waited}`}</span>
                  </span>
                  <span className="needs-you-go" aria-hidden="true">Open chat</span>
                </button>
                {row.held && cards(row.chat)}
                {note?.chat === row.chat && <p className="notice caution" role="status">{note.words}</p>}
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}

const MINUTE_MS = 60_000

function useMinuteTick() {
  const [, tick] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    const timer = setInterval(tick, MINUTE_MS)
    return () => clearInterval(timer)
  }, [])
}

const heldCards = (chat: SessionId) => <HeldCards chat={chat} />

function focusIsNowhereOrInTheHiddenChat(): boolean {
  const held = document.activeElement
  return held === null || held === document.body || !held.checkVisibility()
}

export function NeedsYou({ onClose }: { readonly onClose: () => void }) {
  const attention = useTopic('attention') ?? NO_ATTENTION
  const bots = useTopic('bots')
  useMinuteTick()
  const rows = waitRows(attention, bots, Date.now())
  const [note, setNote] = useState<Note | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusIsNowhereOrInTheHiddenChat()) heading.current?.focus()
  }, [])
  const open = useCallback((row: WaitRow) => {
    setNote(null)
    void run({ do: 'open', ref: { kind: 'chat', sessionId: row.chat, ...(row.bot === null ? {} : { bot: row.bot }) } }).then(outcome => {
      if (outcome.ok) onClose()
      else setNote({ chat: row.chat, words: outcome.refusal.message })
    })
  }, [onClose])
  return (
    <div className="screen">
      <Bar where="Needs you">
        <button type="button" onClick={onClose}>Close</button>
      </Bar>
      <main>
        <div className="needs-you">
          <h2 ref={heading} tabIndex={-1}>Needs you</h2>
          <Waits rows={rows} everyChat={attention.everyChat} note={note} onOpen={open} cards={heldCards} />
        </div>
      </main>
    </div>
  )
}
