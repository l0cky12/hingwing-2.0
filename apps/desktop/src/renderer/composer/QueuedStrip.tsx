import type { AdmissionId, QueuedAction } from '@highwing/hermes/domain'
import type { PendingRow } from '@highwing/thread'

export type QueuedRow = Extract<PendingRow, { readonly admissionId: AdmissionId }>

export interface QueueControls {
  readonly canAct: boolean
  readonly pressed: ReadonlyMap<AdmissionId, QueuedAction>
  readonly onAct: (row: QueuedRow, action: QueuedAction) => void
}

const LISTED_WORDS = {
  queued: 'Queued',
  steering: 'On its way into this turn',
  lost: "Hermes restarted during this message and can't finish it. Messages behind it wait until you discard it."
} as const satisfies Record<QueuedRow['status'], string>

const ACTION_WORDS = {
  sendNow: { label: 'Send now', pressed: 'Sending…' },
  edit: { label: 'Edit', pressed: 'Saving…' },
  cancel: { label: 'Cancel', pressed: 'Cancelling…' },
  release: { label: 'Discard', pressed: 'Discarding…' }
} as const satisfies Record<QueuedAction, { label: string; pressed: string }>

const HEAD_ID = 'queued-head'

const firstLine = (text: string) => text.split('\n', 1)[0] ?? ''

const attachedWords = (count: number) => (count === 1 ? '1 attachment' : `${count} attachments`)

function Row({ row, queue }: { readonly row: QueuedRow; readonly queue: QueueControls }) {
  const sent = queue.pressed.get(row.admissionId)
  const textId = `queued-${row.key}`
  return (
    <li className={`queued-row ${row.status}`}>
      <p className="queued-text" id={textId} title={row.text}>{firstLine(row.text)}</p>
      <p className="queued-state">
        <span className="tag">{LISTED_WORDS[row.status]}</span>
        {row.status === 'queued' && row.from === 'elsewhere' && <span className="tag">From another app</span>}
        {row.attachments.length > 0 && <span>{attachedWords(row.attachments.length)}</span>}
      </p>
      {row.actions.length > 0 && (
        <div className="queued-actions">
          {row.actions.map(action => (
            <button key={action} type="button" aria-describedby={textId} disabled={!queue.canAct || sent !== undefined} onClick={() => queue.onAct(row, action)}>
              {sent === action ? ACTION_WORDS[action].pressed : ACTION_WORDS[action].label}
            </button>
          ))}
        </div>
      )}
    </li>
  )
}

/** The messages Hermes holds for this chat, drawn over the message box so they stay in view while the thread scrolls. */
export function QueuedStrip({ rows, queue }: { readonly rows: readonly QueuedRow[]; readonly queue: QueueControls }) {
  if (rows.length === 0) return null
  return (
    <section className="queued-strip" aria-labelledby={HEAD_ID}>
      <p className="queued-head" id={HEAD_ID}>Waiting for Hermes · {rows.length}</p>
      <ul>{rows.map(row => <Row key={row.key} row={row} queue={queue} />)}</ul>
    </section>
  )
}
