import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { DELETE_WORDS, type BotDelete } from './bot-menu'

interface DeleteDialogProps {
  readonly name: string
  /** What deleting it takes with it, and that Hermes cannot bring it back. */
  readonly words: string
  /** Hermes is deleting it: neither button nor Escape does anything until it answers. */
  readonly busy?: boolean
  /** Why Hermes didn't delete it, under the words. Delete can be tried again. */
  readonly refused?: string | null
  /** It is deleted, and this is what is left for the person to do. The dialog only closes. */
  readonly left?: ReactNode
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

export function DeleteDialog({ name, words, busy = false, refused = null, left = null, onCancel, onConfirm }: DeleteDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const heading = useId()
  const done = left !== null
  useLayoutEffect(() => {
    const shown = dialog.current
    if (shown?.open === false) {
      shown.showModal()
      cancel.current?.focus()
    }
    return () => shown?.close()
  }, [])
  // A button that was disabled or taken away while it held focus leaves the dialog with none.
  useLayoutEffect(() => {
    if (!busy && dialog.current?.contains(document.activeElement) === false) cancel.current?.focus()
  }, [busy, done])
  return (
    <dialog
      ref={dialog} className="confirm-dialog" aria-labelledby={heading} aria-busy={busy || undefined}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel() }}
    >
      <h2 id={heading}>{done ? `${name} is deleted` : `Delete ${name}?`}</h2>
      {done ? <p role="status">{left}</p> : <p>{words}</p>}
      {refused !== null && !done && <p className="refused" role="alert">{refused}</p>}
      <div className="actions">
        <button ref={cancel} type="button" disabled={busy} onClick={onCancel}>{done ? 'Close' : 'Cancel'}</button>
        {!done && <button type="button" className="primary" disabled={busy} onClick={onConfirm}>{busy ? 'Deleting…' : 'Delete'}</button>}
      </div>
    </dialog>
  )
}

export function BotDeleteDialog({ state, onCancel, onConfirm }: { readonly state: BotDelete; readonly onCancel: () => void; readonly onConfirm: () => void }) {
  return (
    <DeleteDialog
      name={state.bot.name} words={DELETE_WORDS.bot(state.bot.name)} busy={state.phase === 'deleting'} refused={state.phase === 'refused' ? state.why : null}
      left={state.phase === 'pending' ? <>To finish, run <code>{state.retry}</code> on the Hermes machine.</> : null}
      onCancel={onCancel} onConfirm={onConfirm}
    />
  )
}
