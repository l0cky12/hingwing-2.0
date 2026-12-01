import type { ReactNode } from 'react'
import { ICON, Icon } from '../chrome/icons'
import type { Anchor } from '../chrome/popup-menu'
import { PopupMenu } from '../chrome/PopupMenu'
import type { ChosenAction, MenuAction, MenuItem, SectionPick } from './bot-menu'
import { isIn, type FocusTarget } from './focus'

const BUBBLE = 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'

const ICONS: { readonly [A in MenuAction]: ReactNode } = {
  open: <svg {...ICON}><path d={BUBBLE} /></svg>,
  new: <svg {...ICON}><path d={BUBBLE} /><path d="M12 7v6M9 10h6" /></svg>,
  edit: <Icon name="edit" />,
  memory: <svg {...ICON}><path d="M6 3h9l3 3v15H6z" /><path d="M15 3v3h3M8 11h8M8 15h6" /></svg>,
  pin: <Icon name="pin" />,
  unpin: <Icon name="unpin" />,
  hide: <svg {...ICON}><path d="M10.7 5.1A10 10 0 0 1 12 5c7 0 10 7 10 7a13 13 0 0 1-1.7 2.7M6.6 6.6A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.4-1.6" /><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2M3 3l18 18" /></svg>,
  show: <svg {...ICON}><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>,
  read: <svg {...ICON}><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></svg>,
  unread: <svg {...ICON}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3" fill="currentColor" /></svg>,
  mute: <Icon name="bellOff" />,
  unmute: <Icon name="bell" />,
  section: <svg {...ICON}><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>,
  up: <svg {...ICON}><path d="M12 19V5M6 11l6-6 6 6" /></svg>,
  down: <svg {...ICON}><path d="M12 5v14M6 13l6 6 6-6" /></svg>,
  delete: <Icon name="delete" />
}

export interface RowMenuProps<A extends MenuAction> {
  readonly name: string
  readonly items: readonly (readonly MenuItem<A>[])[]
  /** The row's ⋯ button. A press on it closes the menu by toggling, not as a press away. */
  readonly more: FocusTarget
  readonly anchor: () => Anchor
  readonly onChoose: (action: ChosenAction<A>) => void
  /** A choice beside one of the rows was picked. */
  readonly onPick?: (pick: SectionPick) => void
  readonly onBlocked: (why: string) => void
  readonly onClose: (how: 'escape' | 'tab' | 'away') => void
}

export function RowMenu<A extends MenuAction>({ name, items, more, anchor, onChoose, onPick, onBlocked, onClose }: RowMenuProps<A>) {
  const picks = new Map<string, SectionPick>(items.flat().flatMap(item => (item.choices ?? []).map((choice, at) => [`${item.action}:${at}`, choice.pick] as const)))
  return (
    <PopupMenu<string>
      label={`More for ${name}`} className="bot-menu"
      groups={items.map(group => group.map(({ action, label, block, choices }) => ({
        id: action, label, icon: ICONS[action], ...(block === null ? {} : { block }),
        ...(choices === undefined || block !== null ? {} : { submenu: choices.map(({ label: words, checked, disabled }, at) => ({ id: `${action}:${at}`, label: words, ...(checked === undefined ? {} : { checked }), ...(disabled ? { disabled } : {}) })) })
      })))}
      anchor={anchor} owns={target => isIn(target, more)} onChoose={id => {
        const pick = picks.get(id)
        if (pick === undefined) onChoose(id as ChosenAction<A>)
        else onPick?.(pick)
      }} onBlocked={onBlocked} onClose={onClose}
    />
  )
}
