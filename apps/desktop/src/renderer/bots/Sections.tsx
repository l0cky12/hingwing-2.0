import type { BotId } from '@highwing/hermes/domain'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react'
import { run } from '../store'
import { DRAG_SLOP, dropTargetOf, SECTION_NAME_MAX, type DropTarget, type Hit, type SectionCalls } from './sections-view'

export const SECTION_CALLS: SectionCalls = {
  file: (bot, section) => run({ do: 'fileBot', bot, section }),
  refile: (section, name) => run({ do: 'refileSection', section, name }),
  placeBot: (bot, beside, side) => run({ do: 'placeBot', bot, beside, side }),
  placeSection: (section, beside, side) => run({ do: 'placeSection', section, beside, side })
}

interface SectionDialogProps {
  readonly title: string
  readonly submitLabel: string
  /** null: the section is new. */
  readonly current: string | null
  /** Words under the field for the name typed so far, which never stop Save. */
  readonly noteOf: (typed: string) => string | null
  readonly onSubmit: (name: string) => void
  readonly onClose: () => void
}

export function SectionDialog({ title, submitLabel, current, noteOf, onSubmit, onClose }: SectionDialogProps) {
  const [typed, setTyped] = useState(current ?? '')
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const ids = useId()
  useLayoutEffect(() => {
    const shown = dialog.current
    if (shown?.open === false) shown.showModal()
    field.current?.focus()
    field.current?.select()
    return () => shown?.close()
  }, [])

  const name = typed.trim()
  const note = noteOf(typed)
  const ready = name !== '' && name !== current
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (ready) onSubmit(name)
  }

  return (
    <dialog ref={dialog} className="bot-form group-form group-editor" aria-labelledby={`${ids}-title`} onCancel={event => { event.preventDefault(); onClose() }}>
      <form onSubmit={submit} noValidate>
        <h2 id={`${ids}-title`}>{title}</h2>
        <div className="stacked">
          <label htmlFor={`${ids}-name`}>Name</label>
          <input
            ref={field} id={`${ids}-name`} type="text" value={typed} maxLength={SECTION_NAME_MAX} autoComplete="off"
            aria-describedby={note === null ? undefined : `${ids}-note`} onChange={event => setTyped(event.target.value)}
          />
          {note !== null && <p className="field-note" id={`${ids}-note`}>{note}</p>}
        </div>
        <div className="form-choices">
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={!ready}>{submitLabel}</button>
        </div>
      </form>
    </dialog>
  )
}

function hitAt(x: number, y: number): Hit {
  const under = document.elementFromPoint(x, y)
  const row = under?.closest<HTMLElement>('[data-drag-bot]')
  if (row != null) {
    const box = row.getBoundingClientRect()
    return { row: { bot: row.dataset.dragBot as BotId, key: row.dataset.dragKey ?? '', down: (y - box.top) / box.height }, heading: null }
  }
  return { row: null, heading: under?.closest<HTMLElement>('[data-section-head]')?.dataset.sectionHead ?? null }
}

export interface BotDrag {
  readonly bot: BotId
  readonly target: DropTarget | null
}

/**
 * Drags a bot's row with the pointer. A press becomes a drag once the pointer has moved `DRAG_SLOP` px, so a click still
 * opens the bot. Releasing over a target calls `onDrop`. Escape, or a release anywhere else, drops nothing.
 */
export function useBotDrag(onDrop: (bot: BotId, target: DropTarget) => void) {
  const [drag, setDrag] = useState<BotDrag | null>(null)
  const drop = useRef(onDrop)
  drop.current = onDrop
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const press = (bot: BotId, headingKey: string, event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return
    stop.current?.()
    const [x, y] = [event.clientX, event.clientY]
    let target: DropTarget | null = null
    let dragging = false
    const end = (dropped: boolean) => {
      stop.current?.()
      if (!dragging) return
      // The release is a click too, when it lands on the row the drag began on. It must not open the bot.
      const swallow = (click: MouseEvent) => { click.preventDefault(); click.stopPropagation() }
      window.addEventListener('click', swallow, true)
      setTimeout(() => window.removeEventListener('click', swallow, true))
      if (dropped && target !== null) drop.current(bot, target)
    }
    const move = (moved: globalThis.PointerEvent) => {
      if (!dragging && Math.hypot(moved.clientX - x, moved.clientY - y) < DRAG_SLOP) return
      dragging = true
      target = dropTargetOf(bot, headingKey, hitAt(moved.clientX, moved.clientY))
      setDrag({ bot, target })
    }
    const up = () => end(true)
    const cancel = () => end(false)
    const onKey = (pressed: KeyboardEvent) => {
      if (pressed.key !== 'Escape' || !dragging) return
      pressed.preventDefault()
      pressed.stopPropagation()
      end(false)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', onKey, true)
    stop.current = () => {
      stop.current = null
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', onKey, true)
      setDrag(null)
    }
  }
  return { drag, press }
}
