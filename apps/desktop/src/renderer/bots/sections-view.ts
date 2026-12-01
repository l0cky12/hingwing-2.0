import type { Bot, BotId, Bots, CommandOutcome, Link, Marked, Side } from '@highwing/hermes/domain'
import type { MenuAction, MenuChoice, MenuItem } from './bot-menu'
import type { FocusTarget } from './focus'
import type { PendingRun } from './marks'
import { NEW_BOT_BLOCKS } from './roster-view'
import type { RowGroup, SidebarView } from './sidebar-view'

export const SECTION_NAME_MAX = 60

/** The calls that file bots and order the column. The first two write to Hermes. The last two change this computer's order alone. */
export interface SectionCalls {
  readonly file: (bot: BotId, section: string | null) => Promise<CommandOutcome<Marked>>
  /** `name` null deletes the section. */
  readonly refile: (section: string, name: string | null) => Promise<CommandOutcome<Marked>>
  readonly placeBot: (bot: BotId, beside: BotId, side: Side) => Promise<CommandOutcome<Marked>>
  readonly placeSection: (section: string, beside: string, side: Side) => Promise<CommandOutcome<Marked>>
}

export type MoveAction = Extract<MenuAction, 'up' | 'down'>
export type SectionAction = Extract<MenuAction, 'edit' | 'up' | 'down' | 'delete'>

const SIDES: { readonly [A in MoveAction]: Side } = { up: 'before', down: 'after' }

/** Every section Hermes holds a bot in, from the top, whatever the search shows. */
export const sectionsIn = (bots: Bots | undefined): readonly string[] =>
  (bots?.state === 'listed' ? bots.roster.sections.flatMap(section => (section.name === null ? [] : [section.name])) : [])

export const sectionOf = (bots: Bots | undefined, bot: BotId): string | null =>
  (bots?.state === 'listed' ? bots.roster.sections.find(section => section.bots.some(held => held.id === bot))?.name ?? null : null)

const offlineBlock = (link: Link | undefined): string | null => (link?.state === 'online' ? null : NEW_BOT_BLOCKS.offline)

const besideIn = <K>(keys: readonly K[], key: K, action: MoveAction): K | null => keys[keys.indexOf(key) + (action === 'up' ? -1 : 1)] ?? null

const sectionGroups = (view: SidebarView): readonly RowGroup[] => (view.show === 'groups' ? view.groups.filter(group => group.place === 'section') : [])
const groupOf = (view: SidebarView, bot: BotId): RowGroup | null => sectionGroups(view).find(group => group.bots.some(held => held.id === bot)) ?? null

/** Where Move up or Move down puts a bot: beside the row drawn above or below it under the same heading. null: it is at that end. */
export function botMove(view: SidebarView, bot: BotId, action: MoveAction): { readonly beside: BotId; readonly side: Side } | null {
  const beside = besideIn(groupOf(view, bot)?.bots.map(held => held.id) ?? [], bot, action)
  return beside === null ? null : { beside, side: SIDES[action] }
}

/** As `botMove`, for a section among the sections drawn. Unassigned stays last, so nothing moves past it. */
export function sectionMove(view: SidebarView, section: string, action: MoveAction): { readonly beside: string; readonly side: Side } | null {
  const beside = besideIn(sectionGroups(view).flatMap(group => (group.section === null ? [] : [group.section])), section, action)
  return beside === null ? null : { beside, side: SIDES[action] }
}

const END_WORDS: { readonly [A in MoveAction]: string } = { up: 'first', down: 'last' }

/**
 * What the bot menu's Section, Move up and Move down rows hold. Section lists every section with the bot's own checked,
 * and is off while the link is down, since filing writes to Hermes. The two moves ask Hermes nothing, so they stay on.
 */
export function botSectionItems(view: SidebarView, bots: Bots | undefined, bot: Bot, link: Link | undefined): { readonly [A in 'section' | MoveAction]: Pick<MenuItem, 'block' | 'choices'> } {
  const own = sectionOf(bots, bot.id)
  const choices: readonly MenuChoice[] = [
    ...sectionsIn(bots).map(name => ({ label: name, checked: name === own, pick: { to: 'section' as const, name } })),
    { label: 'New section…', pick: { to: 'new' } },
    { label: 'Remove from section', pick: { to: 'none' }, ...(own === null ? { disabled: true } : {}) }
  ]
  const heading = groupOf(view, bot.id)?.heading
  const ended = (action: MoveAction) => (botMove(view, bot.id, action) === null ? `${bot.name} is already ${END_WORDS[action]}${heading === undefined ? '' : ` in ${heading}`}.` : null)
  return { section: { block: offlineBlock(link), choices }, up: { block: ended('up') }, down: { block: ended('down') } }
}

const SECTION_MENU: readonly (readonly { readonly action: SectionAction; readonly label: string }[])[] = [
  [{ action: 'edit', label: 'Rename…' }],
  [{ action: 'up', label: 'Move up' }, { action: 'down', label: 'Move down' }],
  [{ action: 'delete', label: 'Delete section…' }]
]

export function sectionMenuOf(view: SidebarView, section: string, link: Link | undefined): readonly (readonly MenuItem<SectionAction>[])[] {
  const blocks: { readonly [A in SectionAction]: string | null } = {
    edit: offlineBlock(link),
    delete: offlineBlock(link),
    up: sectionMove(view, section, 'up') === null ? `${section} is already the first section.` : null,
    down: sectionMove(view, section, 'down') === null ? `${section} is already the last section.` : null
  }
  return SECTION_MENU.map(group => group.map(({ action, label }) => ({ action, label, block: blocks[action] })))
}

/**
 * What the name dialog says under a typed name that another section already has: the bots join that section, under its
 * id. `current`: the section being renamed, or null for a bot filed under a new section. null: no other section has the name.
 */
export function joinNote(typed: string, current: string | null, sections: readonly string[]): string | null {
  const name = typed.trim()
  if (name === current || !sections.includes(name)) return null
  return `There is already a section named ${name}. ${current === null ? 'The bot joins it.' : `The bots in ${current} join it.`}`
}

export const SECTION_WORDS = {
  deleting: (section: string) => `The bots in ${section} move to Unassigned. Hermes keeps the bots and their chats.`,
  filed: (bot: string, section: string) => `Filed ${bot} under ${section}.`,
  unfiled: (bot: string) => `Moved ${bot} to Unassigned.`,
  renamed: (from: string, to: string) => `Renamed ${from} to ${to}.`,
  deleted: (section: string) => `Deleted ${section}. Its bots are under Unassigned.`,
  moved: (name: string, action: MoveAction) => `Moved ${name} ${action}.`,
  placed: (name: string) => `Moved ${name}.`
} as const

/** A change to the sections or the order that Hermes or the hub has not answered yet, or whose roster has not arrived. */
export interface SectionRun extends PendingRun {
  readonly busy: readonly BotId[]
  readonly said: string
  /** Where focus goes once the change is drawn, if it is still in the column. */
  readonly focus: FocusTarget
}

/** Where a dragged bot would land: beside a row under its own heading, or under another heading. */
export type DropTarget = { readonly on: 'row'; readonly bot: BotId; readonly side: Side } | { readonly on: 'heading'; readonly key: string }

/** How far the pointer moves with the button down before a press becomes a drag. */
export const DRAG_SLOP = 6

export interface Hit {
  /** The row under the pointer, with its heading's key and how far down the row the pointer is, from 0 to 1. */
  readonly row: { readonly bot: BotId; readonly key: string; readonly down: number } | null
  /** The heading under the pointer. */
  readonly heading: string | null
}

/** `from`: the key of the heading the dragged bot sits under. Its own row and its own heading are no target. */
export function dropTargetOf(dragged: BotId, from: string, hit: Hit): DropTarget | null {
  if (hit.row !== null && hit.row.key === from) return hit.row.bot === dragged ? null : { on: 'row', bot: hit.row.bot, side: hit.row.down < 0.5 ? 'before' : 'after' }
  const key = hit.row?.key ?? hit.heading
  return key === null || key === from ? null : { on: 'heading', key }
}
