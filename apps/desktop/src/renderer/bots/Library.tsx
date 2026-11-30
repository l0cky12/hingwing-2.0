import type { BotId, CommandOutcome, LibraryItemId } from '@highwing/hermes/domain'
import { useEffect, useRef, useState } from 'react'
import { NO_LIBRARY_MARKS, type LibraryMarks, type LibraryShelf, type LibraryStep } from '../../ipc-contract'
import { TIME_ZONE } from '../chat/wake'
import { Icon } from '../chrome/icons'
import { PopupMenu } from '../chrome/PopupMenu'
import { anchorAt } from '../chrome/popup-menu'
import { afterStep, libraryViewOf, SHOW_PAGE_SIZE, type LibraryPages, type LibraryRow, type LibraryView } from './library-view'

export interface LibraryProps {
  readonly bot: BotId
  readonly name: string
  readonly onRead: (bot: BotId, step: number) => Promise<CommandOutcome<LibraryStep>>
  readonly onPreview: (bot: BotId, id: LibraryItemId) => Promise<CommandOutcome<void>>
  readonly onSave: (bot: BotId, id: LibraryItemId) => Promise<CommandOutcome<string | null>>
  readonly onPin: (bot: BotId, id: LibraryItemId, pin: boolean) => Promise<CommandOutcome<LibraryMarks>>
  readonly onShelve: (bot: BotId, shelf: LibraryShelf) => Promise<CommandOutcome<void>>
  /** An item is in the pane, which the panel covers. */
  readonly onShown: () => void
}

type Said = { readonly words: string; readonly tone: 'status' | 'alert' }
type Busy = LibraryItemId | 'older' | null

export function Library({ bot, name, onRead, onPreview, onSave, onPin, onShelve, onShown }: LibraryProps) {
  const [read, setRead] = useState<CommandOutcome<LibraryPages> | null>(null)
  const [marks, setMarks] = useState<LibraryMarks>(NO_LIBRARY_MARKS)
  const [shown, setShown] = useState(SHOW_PAGE_SIZE)
  const [said, setSaid] = useState<Said | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  useEffect(() => {
    let current = true
    void onRead(bot, 0).then(outcome => {
      if (!current) return
      if (outcome.ok) setMarks(outcome.value.marks)
      setRead(outcome.ok ? { ok: true, value: afterStep(null, 0, outcome.value) } : outcome)
    })
    return () => { current = false }
  }, [bot, onRead])

  const view = libraryViewOf(read, marks, name, { now: Date.now(), timeZone: TIME_ZONE }, shown)
  const showing = view.state === 'read' ? view.shown : 0

  const older = async () => {
    setSaid(null)
    if (read?.ok !== true) return
    const step = read.value.step + 1
    setBusy('older')
    const outcome = await onRead(bot, step)
    setBusy(null)
    if (!outcome.ok) {
      setSaid({ words: outcome.refusal.message, tone: 'alert' })
      return
    }
    setRead(held => (held?.ok === true ? { ok: true, value: afterStep(held.value, step, outcome.value) } : held))
    setShown(showing + SHOW_PAGE_SIZE)
  }
  const open = async (row: LibraryRow) => {
    setSaid(null)
    const outcome = await onPreview(bot, row.id)
    if (outcome.ok) onShown()
    else setSaid({ words: outcome.refusal.message, tone: 'alert' })
  }
  const save = async (row: LibraryRow) => {
    setSaid(null)
    setBusy(row.id)
    const outcome = await onSave(bot, row.id)
    setBusy(null)
    if (!outcome.ok) setSaid({ words: outcome.refusal.message, tone: 'alert' })
    else if (outcome.value !== null) setSaid({ words: `Saved ${row.name} to ${outcome.value}.`, tone: 'status' })
  }
  const pin = async (row: LibraryRow) => {
    setSaid(null)
    setBusy(row.id)
    const outcome = await onPin(bot, row.id, !row.pinned)
    setBusy(null)
    if (outcome.ok) setMarks(held => ({ ...held, pins: outcome.value.pins }))
    else setSaid({ words: outcome.refusal.message, tone: 'alert' })
  }
  const shelve = (shelf: LibraryShelf) => {
    setSaid(null)
    setMarks(held => ({ ...held, shelf }))
    setShown(SHOW_PAGE_SIZE)
    void onShelve(bot, shelf)
  }

  return (
    <>
      {said === null ? null : <p className={said.tone === 'alert' ? 'library-note library-refused' : 'library-note'} role={said.tone}>{said.words}</p>}
      <LibraryList
        view={view} busy={busy}
        onOpen={row => void open(row)} onSave={row => void save(row)} onPin={row => void pin(row)} onShelf={shelve}
        onMore={() => setShown(count => count + SHOW_PAGE_SIZE)} onOlder={() => void older()}
      />
    </>
  )
}

export interface LibraryListProps {
  readonly view: LibraryView
  readonly busy: Busy
  readonly onOpen: (row: LibraryRow) => void
  readonly onSave: (row: LibraryRow) => void
  readonly onPin: (row: LibraryRow) => void
  readonly onShelf: (shelf: LibraryShelf) => void
  readonly onMore: () => void
  readonly onOlder: () => void
}

export function LibraryList({ view, busy, onOpen, onSave, onPin, onShelf, onMore, onOlder }: LibraryListProps) {
  if (view.state === 'loading') return <p className="library-note" aria-busy="true">Loading the library…</p>
  if (view.state === 'refused') return <p className="library-note library-refused" role="alert">{view.message}</p>
  return (
    <>
      <div className="hub-chips library-chips" role="group" aria-label="Show">
        {view.chips.map(chip => (
          <button key={chip.shelf} type="button" aria-pressed={view.shelf === chip.shelf} onClick={() => onShelf(chip.shelf)}>
            {chip.label} <span className="hub-count">{chip.count}</span>
          </button>
        ))}
      </div>
      {view.empty === null ? null : <p className="library-note">{view.empty}</p>}
      {view.groups.map(group => (
        <section key={group.label} className="library-group">
          <h3 className="library-heading">{group.label}</h3>
          <ul className="library" aria-label={group.label}>
            {group.rows.map(row => (
              <li key={row.id} className="library-item" aria-busy={busy === row.id}>
                <button type="button" className="library-name" onClick={() => onOpen(row)}>{row.name}</button>
                <span className="library-about">{row.when === '' ? row.type : `${row.type} · ${row.when}`}</span>
                <span className="library-controls">
                  {row.saves ? <button type="button" disabled={busy !== null} aria-label={`Save ${row.name}…`} onClick={() => onSave(row)}>Save…</button> : null}
                  <ItemMenu row={row} disabled={busy !== null} onPin={onPin} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {view.more ? <button type="button" className="library-older" onClick={onMore}>Show more</button> : null}
      {view.reached === null ? null : <p className="library-note">{view.reached}</p>}
      {view.older ? <button type="button" className="library-older" disabled={busy !== null} aria-busy={busy === 'older'} onClick={onOlder}>Look in older chats</button> : null}
    </>
  )
}

function ItemMenu({ row, disabled, onPin }: { readonly row: LibraryRow; readonly disabled: boolean; readonly onPin: (row: LibraryRow) => void }) {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const label = `More for ${row.name}`
  return (
    <>
      <button ref={toggle} type="button" className="library-more" aria-label={label} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        <Icon name="more" />
      </button>
      {open && (
        <PopupMenu
          label={label} className="library-menu"
          groups={[[row.pinned ? { id: 'unpin', label: 'Unpin', icon: <Icon name="unpin" /> } : { id: 'pin', label: 'Pin', icon: <Icon name="pin" /> }]]}
          anchor={() => {
            const box = toggle.current?.getBoundingClientRect() ?? { left: 0, top: 0, right: 0, bottom: 0 }
            return anchorAt({ by: 'more' }, box, box.right)
          }}
          owns={target => toggle.current?.contains(target) === true}
          onChoose={() => { setOpen(false); onPin(row) }}
          onClose={how => { if (how !== 'away') toggle.current?.focus({ preventScroll: true }); setOpen(false) }}
        />
      )}
    </>
  )
}
