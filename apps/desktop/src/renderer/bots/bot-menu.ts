import type { Bot, BotDeleted, BotId, BotMark, BotStatus, Command, CommandOutcome, GroupId, Link } from '@highwing/hermes/domain'
import { anchorAt, type Anchor, type Box, type Opener } from '../chrome/popup-menu'
import { NEW_GROUP_BLOCKS } from './plus-menu'
import type { BotPlace } from './sidebar-view'

/** Set on this computer alone, at once, with no call to Hermes. */
export type SwitchAction = 'read' | 'unread' | 'mute' | 'unmute'
export type MenuAction = 'open' | 'new' | 'edit' | 'memory' | 'duplicate' | BotMark | SwitchAction | 'delete'
export type GroupAction = Extract<MenuAction, 'open' | 'edit' | 'delete'>
type OffSide = Exclude<MenuAction, 'memory' | 'read' | 'unmute'>

export const MENUS: { readonly [P in BotPlace]: readonly (readonly OffSide[])[] } = {
  section: [['open', 'new'], ['unread', 'mute'], ['edit', 'duplicate'], ['pin', 'hide'], ['delete']],
  pinned: [['open', 'new'], ['unread', 'mute'], ['edit', 'duplicate'], ['unpin', 'hide'], ['delete']],
  card: [['open', 'new'], ['unread', 'mute'], ['edit', 'duplicate'], ['hide']],
  hidden: [['open', 'new'], ['unread', 'mute'], ['edit', 'duplicate'], ['show'], ['delete']]
}

const flipped = (action: OffSide, status: BotStatus): MenuAction =>
  (action === 'unread' && status.unread ? 'read' : action === 'mute' && status.muted ? 'unmute' : action)

export const SWITCH_COMMANDS: { readonly [A in SwitchAction]: (bot: BotId) => Extract<Command, { do: 'setBotMuted' | 'setBotUnread' }> } = {
  read: bot => ({ do: 'setBotUnread', bot, unread: false }),
  unread: bot => ({ do: 'setBotUnread', bot, unread: true }),
  mute: bot => ({ do: 'setBotMuted', bot, muted: true }),
  unmute: bot => ({ do: 'setBotMuted', bot, muted: false })
}

/** What the sidebar's status line says once a switch is set, since the face may not change. */
export const SWITCH_SAID: { readonly [A in SwitchAction]: (name: string) => string } = {
  read: name => `Marked ${name} as read.`,
  unread: name => `Marked ${name} as unread.`,
  mute: name => `Muted ${name}.`,
  unmute: name => `Unmuted ${name}.`
}

const LABELS: { readonly [A in MenuAction]: string } = {
  open: 'Open chat',
  new: 'New chat',
  edit: 'Edit…',
  memory: 'Memory…',
  duplicate: 'Duplicate',
  read: 'Mark as read',
  unread: 'Mark as unread',
  mute: 'Mute notifications',
  unmute: 'Unmute',
  pin: 'Pin to top',
  unpin: 'Unpin',
  hide: 'Hide from list',
  show: 'Show in list',
  delete: 'Delete…'
}

/** `asks`: the item calls Hermes, so it can't be used while the link is down. */
const GROUP_MENU: readonly (readonly { readonly action: GroupAction; readonly label: string; readonly asks: boolean }[])[] = [
  [{ action: 'open', label: 'Open', asks: false }, { action: 'edit', label: 'Edit…', asks: true }],
  [{ action: 'delete', label: 'Delete…', asks: true }]
]

/** A row of a row's menu. `block`: why it can't be used now, said to a screen reader and shown as its title. The row stays focusable. */
export interface MenuItem<A extends MenuAction = MenuAction> {
  readonly action: A
  readonly label: string
  readonly block: string | null
}

/**
 * Memory… sits beside Edit… only for the default bot. The call edits the home the socket was launched with, which is that bot.
 * Delete… is blocked on the default bot, and on every bot while Hermes can't delete one for Highwing (`deletes`).
 * Duplicate is blocked while the link is down, since it asks Hermes to make the copy.
 */
export const botMenuOf = (bot: Bot, place: BotPlace, featured: boolean, deletes: boolean, status: BotStatus, link: Link | undefined): readonly (readonly MenuItem[])[] => {
  const blocks: { readonly [A in MenuAction]?: string | null } = {
    delete: featured || !deletes ? deleteRefusal(bot, featured) : null,
    duplicate: link?.state === 'online' ? null : NEW_GROUP_BLOCKS.offline
  }
  return MENUS[place].map(group => group.flatMap((action): MenuAction[] => (featured && action === 'edit' ? [action, 'memory'] : [flipped(action, status)]))
    .map(action => ({ action, label: LABELS[action], block: blocks[action] ?? null })))
}

export const groupMenuOf = (link: Link | undefined): readonly (readonly MenuItem<GroupAction>[])[] => {
  const block = link?.state === 'online' ? null : NEW_GROUP_BLOCKS.offline
  return GROUP_MENU.map(group => group.map(({ action, label, asks }) => ({ action, label, block: asks ? block : null })))
}

/**
 * Hermes never deletes its default profile (hermes_cli/profiles.py:1699-1704). A Hermes without `DELETE /api/profiles/{name}`,
 * or one that won't take it from this connection, deletes a profile only from its own machine, so Delete… says how.
 */
export const deleteRefusal = (bot: Bot, featured: boolean): string =>
  featured
    ? "The default bot can't be deleted."
    : `This Hermes can't delete bots from Highwing. To delete ${bot.name}, run hermes profile delete ${bot.id} on the Hermes machine.`

export const DELETE_WORDS: { readonly group: string; readonly bot: (name: string) => string } = {
  group: "Hermes ends this group chat and deletes its messages. It can't bring them back.",
  bot: name => `Hermes stops ${name} and deletes it, with its chats, memory, skills, routines and settings. It can't bring them back.`
}

/** Where a bot's delete dialog stands. `refused`: Hermes said no, and Delete can be tried again. `pending`: the bot is deleted, and `retry` is left to run on the Hermes machine. */
export type BotDelete =
  | { readonly bot: Bot; readonly phase: 'asking' | 'deleting' }
  | { readonly bot: Bot; readonly phase: 'refused'; readonly why: string }
  | { readonly bot: Bot; readonly phase: 'pending'; readonly retry: string }

/** The dialog after Hermes answered. null: the bot is deleted with nothing left to do, so the dialog closes. */
export function afterDelete(bot: Bot, outcome: CommandOutcome<BotDeleted>): BotDelete | null {
  if (outcome.ok) return outcome.value.retry === null ? null : { bot, phase: 'pending', retry: outcome.value.retry }
  return { bot, phase: 'refused', why: outcome.refusal.kind === 'unsupported' ? deleteRefusal(bot, false) : outcome.refusal.message }
}

export type MenuOwner = { readonly kind: 'bot'; readonly bot: BotId } | { readonly kind: 'group'; readonly group: GroupId }

export const sameOwner = (a: MenuOwner, b: MenuOwner): boolean =>
  a.kind === 'bot' ? b.kind === 'bot' && a.bot === b.bot : b.kind === 'group' && a.group === b.group

export interface OpenMenu {
  readonly owner: MenuOwner
  readonly opener: Opener
  readonly above: string
  readonly scrolled: number
}

/** Under the row's ⋯, or under the whole card for the default bot, from ⋯ or the keyboard. Beside a row with no ⋯ drawn (`more` null). */
export const anchorOf = (opener: Opener, place: BotPlace, { row, more }: { readonly row: Box; readonly more: Box | null }): Anchor =>
  more === null
    ? (opener.by === 'pointer' ? anchorAt(opener, row, row.right) : { at: 'point', x: row.right, y: row.top })
    : anchorAt(opener, place === 'card' ? row : more, more.right)
