import type { CommandOutcome, LibraryItem, LibraryItemId, LibraryRead } from '@highwing/hermes/domain'
import { daysBefore, whenWords, joinLibrary, type ViewClock } from '@highwing/thread'
import { LIBRARY_SHELVES, type LibraryMarks, type LibraryShelf } from '../../ipc-contract'

/** Every step read so far, as one list. `step`: the last step read. `chats`: how many chats the steps looked at. */
export interface LibraryPages { readonly step: number; readonly items: readonly LibraryItem[]; readonly chats: number; readonly reach: 'more' | 'all'; readonly unread: number }

export interface LibraryRow {
  readonly id: LibraryItemId
  readonly type: 'File' | 'Page' | 'Image' | 'Link'
  readonly name: string
  /** When the newest chat row that names it was stored. Empty when that chat stores no times. */
  readonly when: string
  /** A file of the Hermes machine, which can be saved here. */
  readonly saves: boolean
  readonly pinned: boolean
}

export type LibraryGroupLabel = 'Pinned' | 'Today' | 'This week' | 'Earlier'
export interface LibraryGroup { readonly label: LibraryGroupLabel; readonly rows: readonly LibraryRow[] }
export interface LibraryChip { readonly shelf: LibraryShelf; readonly label: string; readonly count: number }

/**
 * `groups`: the pinned items, then the rest shown so far by age, leaving out empty groups. `empty`: what the tab says when no group is left.
 * `shown`: how many unpinned items show. `more`: items of the chosen shelf are held back for Show more. `reached`: how far back the list goes, when it is not every chat or
 * a chat went unread. `older`: there are older chats to look in, offered once Show more has nothing left to show.
 */
export type LibraryView =
  | { readonly state: 'loading' }
  | { readonly state: 'refused'; readonly message: string }
  | {
    readonly state: 'read'; readonly shelf: LibraryShelf; readonly chips: readonly LibraryChip[]; readonly groups: readonly LibraryGroup[]
    readonly empty: string | null; readonly shown: number; readonly more: boolean; readonly reached: string | null; readonly older: boolean
  }

export const SHOW_PAGE_SIZE = 20

const TYPES: { readonly [K in LibraryItem['kind']]: LibraryRow['type'] } = { file: 'File', page: 'Page', image: 'Image', link: 'Link' }
const SHELF_OF: { readonly [K in LibraryItem['kind']]: Exclude<LibraryShelf, 'all'> } = { file: 'files', page: 'pages', image: 'media', link: 'links' }
const SHELVES: { readonly [S in LibraryShelf]: { readonly label: string; readonly emptyNoun: string } } = {
  all: { label: 'All', emptyNoun: 'a file, a page, an image or a link' },
  pages: { label: 'Pages', emptyNoun: 'a page' },
  media: { label: 'Media', emptyNoun: 'an image' },
  links: { label: 'Links', emptyNoun: 'a link' },
  files: { label: 'Files', emptyNoun: 'a file' }
}
const AGES = ['Today', 'This week', 'Earlier'] as const

function ageOf(at: number | null, clock: ViewClock): (typeof AGES)[number] {
  if (at === null) return 'Earlier'
  const days = daysBefore(at, clock)
  return days <= 0 ? 'Today' : days < 7 ? 'This week' : 'Earlier'
}

export function afterStep(held: LibraryPages | null, step: number, read: LibraryRead): LibraryPages {
  return {
    step,
    items: joinLibrary(held?.items ?? [], read.items),
    chats: (held?.chats ?? 0) + read.chats,
    reach: read.reach,
    unread: (held?.unread ?? 0) + read.unread
  }
}

function reachedWords({ chats, reach, unread }: LibraryPages, bot: string): string | null {
  const missed = unread === 0 ? '' : `Highwing couldn't read ${unread} of `
  if (reach === 'all') return unread === 0 ? null : `${missed}${bot}'s chats.`
  return `From ${bot}'s ${chats} newest chats.${unread === 0 ? '' : ` ${missed}them.`}`
}

/** `shown`: how many unpinned items of the chosen shelf to show. A pin shows as the newest read of its item, else as it was pinned. */
export function libraryViewOf(read: CommandOutcome<LibraryPages> | null, { shelf, pins }: LibraryMarks, bot: string, clock: ViewClock, shown: number): LibraryView {
  if (read === null) return { state: 'loading' }
  if (!read.ok) return { state: 'refused', message: read.refusal.message }
  const pages = read.value
  const pinnedIds = new Set(pins.map(pin => pin.id))
  const pinned = pins.map(pin => joinLibrary([pin], pages.items.filter(item => item.id === pin.id))[0] ?? pin)
  const rest = pages.items.filter(item => !pinnedIds.has(item.id))
  const every = [...pinned, ...rest]
  const on = (item: LibraryItem) => shelf === 'all' || SHELF_OF[item.kind] === shelf
  const rowOf = (item: LibraryItem): LibraryRow => ({
    id: item.id, type: TYPES[item.kind], name: item.name, when: item.at === null ? '' : whenWords(item.at, clock), saves: item.where.on === 'hermes', pinned: pinnedIds.has(item.id)
  })
  const listed = rest.filter(on)
  const showing = listed.slice(0, shown)
  const groups = [
    { label: 'Pinned' as const, rows: pinned.filter(on).map(rowOf) },
    ...AGES.map(label => ({ label, rows: showing.filter(item => ageOf(item.at, clock) === label).map(rowOf) }))
  ].filter(group => group.rows.length > 0)
  const chips = LIBRARY_SHELVES.map(each => ({ shelf: each, label: SHELVES[each].label, count: every.filter(item => each === 'all' || SHELF_OF[item.kind] === each).length }))
  const nothing = `${bot}'s chats haven't made ${SHELVES[shelf].emptyNoun} yet.`
  const empty = groups.length > 0 ? null : shelf === 'all' ? nothing : `Nothing in ${SHELVES[shelf].label}. ${nothing}`
  const more = listed.length > shown
  return { state: 'read', shelf, chips, groups, empty, shown: showing.length, more, reached: reachedWords(pages, bot), older: pages.reach === 'more' && !more }
}
