import type { Reaction } from '@highwing/hermes/domain'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon, type IconName } from '../chrome/icons'
import { PopupMenu, type PopupItem } from '../chrome/PopupMenu'
import { anchorAt } from '../chrome/popup-menu'
import { CopyIcon } from './Copy'
import { Reactions } from './Reactions'

export interface Act { readonly disabled: boolean; readonly run: () => void }

/** The actions a message has. `MessageActions` owns their order and which sit in the More menu. */
export interface MessageActs {
  readonly copy?: { readonly text: string; readonly name: string }
  readonly reply?: Act
  readonly edit?: Act
  readonly regenerate?: Act
  readonly react?: { readonly given: readonly Reaction[]; readonly disabled: boolean; readonly onReact: (emoji: string | null) => void }
  readonly branch?: Act
}

function ActButton({ name, icon, act }: { readonly name: string; readonly icon: IconName; readonly act: Act }) {
  return <button type="button" className="act" aria-label={name} disabled={act.disabled} onClick={act.run}><Icon name={icon} /></button>
}

/**
 * The tooltip sits beside its button, not inside it, so a press on the tooltip never reaches the button. CSS draws its
 * words from `data-tip`, so selecting the thread or finding in it never picks them up.
 */
function Tip({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return <span className="tipped">{children}<span className="act-tip" data-tip={name} aria-hidden /></span>
}

const ICON_ROW: readonly ((acts: MessageActs) => ReactNode)[] = [
  ({ copy }) => copy && <Tip key="copy" name={copy.name}><CopyIcon {...copy} inRow /></Tip>,
  ({ reply }) => reply && <Tip key="reply" name="Reply"><ActButton name="Reply" act={reply} icon="reply" /></Tip>,
  ({ edit }) => edit && <Tip key="edit" name="Edit message"><ActButton name="Edit message" act={edit} icon="edit" /></Tip>,
  ({ regenerate }) => regenerate && <Tip key="regenerate" name="Regenerate"><ActButton name="Regenerate" act={regenerate} icon="regenerate" /></Tip>,
  ({ react }) => react && <Tip key="react" name="React"><Reactions {...react} /></Tip>
]

const MORE_ROW = [{ id: 'branch', label: 'Branch from here' }] as const

export function hasActs(acts: MessageActs): boolean {
  return Object.values(acts).some(act => act !== undefined)
}

function More({ items }: { readonly items: readonly { readonly label: string; readonly act: Act }[] }) {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const top = toggle.current?.getBoundingClientRect().top
    // A scroll event lands a frame after the scroll, so one from before the menu opened arrives after it.
    const close = () => { if (toggle.current?.getBoundingClientRect().top !== top) setOpen(false) }
    document.addEventListener('scroll', close, true)
    return () => document.removeEventListener('scroll', close, true)
  }, [open])
  const enabled = items.filter(item => !item.act.disabled)
  const groups: readonly (readonly PopupItem<string>[])[] = [enabled.map(item => ({ id: item.label, label: item.label }))]
  return (
    <>
      <button
        ref={toggle} type="button" className="act" aria-label="More actions" aria-haspopup="menu" aria-expanded={open}
        disabled={enabled.length === 0} onClick={() => setOpen(!open)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <PopupMenu
          label="More actions" className="message-menu" groups={groups}
          anchor={() => {
            const box = toggle.current?.getBoundingClientRect() ?? { left: 0, top: 0, right: 0, bottom: 0 }
            return anchorAt({ by: 'more' }, box, box.right)
          }}
          owns={target => toggle.current?.contains(target) === true}
          onChoose={label => { setOpen(false); items.find(item => item.label === label)?.act.run() }}
          onClose={how => { if (how !== 'away') toggle.current?.focus({ preventScroll: true }); setOpen(false) }}
        />
      )}
    </>
  )
}

/** Escape hides the tooltips until focus moves or the pointer comes back, whether focus is in the row or the pointer is over it. */
function Toolbar({ children }: { readonly children: ReactNode }) {
  const [quiet, setQuiet] = useState(false)
  const [pointed, setPointed] = useState(false)
  useEffect(() => {
    if (!pointed) return
    const hush = (event: KeyboardEvent) => { if (event.key === 'Escape') setQuiet(true) }
    window.addEventListener('keydown', hush, true)
    return () => window.removeEventListener('keydown', hush, true)
  }, [pointed])
  return (
    <span
      className="acts" data-quiet={quiet || undefined}
      onKeyDown={event => { if (event.key === 'Escape') setQuiet(true) }}
      onFocus={() => setQuiet(false)}
      onMouseEnter={() => { setPointed(true); setQuiet(false) }}
      onMouseLeave={() => setPointed(false)}
    >
      {children}
    </span>
  )
}

export function MessageActions({ acts }: { readonly acts: MessageActs }) {
  if (!hasActs(acts)) return null
  const more = MORE_ROW.flatMap(({ id, label }) => { const act = acts[id]; return act === undefined ? [] : [{ label, act }] })
  return (
    <Toolbar>
      {ICON_ROW.map(draw => draw(acts))}
      {more.length > 0 && <Tip name="More actions"><More items={more} /></Tip>}
    </Toolbar>
  )
}
