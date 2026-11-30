import { useId, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import { isShortcut, MAC, useShortcuts } from '../keys'
import { capsOf, SECTIONS, WHEN, type Shortcut } from '../shortcuts'

/** A shortcut's key caps, or Not set once another shortcut took its keys. */
export const KeyCaps = ({ row }: { readonly row: Shortcut }) => {
  const caps = capsOf(row, MAC)
  return caps.length === 0 ? <span className="unset">Not set</span> : caps.map(cap => <kbd key={cap}>{cap}</kbd>)
}

/** `back` is what had focus when the sheet opened. */
export function ShortcutSheet({ back, onClose }: { readonly back: Element | null; readonly onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const leaving = useRef(false)
  const heading = useId()
  const table = useShortcuts()
  useLayoutEffect(() => {
    if (dialog.current?.open === false) dialog.current.showModal()
  }, [])

  // The dialog closes first: while it is modal, nothing outside it can take focus.
  const dismiss = () => {
    leaving.current = true
    dialog.current?.close()
    if (back instanceof HTMLElement && back.isConnected) back.focus()
    onClose()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    // The window's own Escape listeners, such as Find's, would take the Escape that cancels the sheet.
    event.stopPropagation()
    if (event.nativeEvent.isComposing || !isShortcut(event.nativeEvent, 'sheet')) return
    event.preventDefault()
    if (!event.repeat) dismiss()
  }
  const closeOnBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
    if (event.target === event.currentTarget) dismiss()
  }
  return (
    <dialog
      ref={dialog} className="shortcut-sheet" aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); dismiss() }}
      // The browser closes it outright, with no cancel, when no click or key came since its last cancel.
      onClose={() => { if (!leaving.current) dismiss() }}
      onKeyDown={onKeyDown} onClick={closeOnBackdrop}
    >
      <div className="shortcut-body">
        <h2 id={heading}>Keyboard shortcuts</h2>
        {SECTIONS.map(section => (
          <section key={section} aria-label={section}>
            <h3>{section}</h3>
            <ul>
              {table.filter(shortcut => shortcut.section === section).map(shortcut => (
                <li key={shortcut.id}>
                  <span>{shortcut.label}<span className="where">{WHEN[shortcut.when]}</span></span>
                  <span className="keys"><KeyCaps row={shortcut} /></span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </dialog>
  )
}
