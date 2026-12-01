import type { BotId } from './bots'
import type { SessionId } from './session'

/** What a bot's face shows. One at a time: waiting over working over unread. */
export type BotActivity = 'waiting' | 'working' | 'unread'
/** A chat whose turn ended while no window showed it. Kept across restarts. */
export interface UnreadChat { readonly chat: SessionId; readonly bot: BotId }
/** A chat with a turn under way, and whether it waits on the user. */
export type ChatBusy = 'working' | 'waiting'
export interface Busy { readonly bot: BotId; readonly busy: ChatBusy }
export type BusyChats = ReadonlyMap<SessionId, Busy>

/**
 * A chat with a turn under way, in any bot. One row per chat, for every view that lists or counts chats across bots:
 * Needs you, the tray and the app icon read the `waiting` rows. Plain JSON: it crosses IPC.
 */
export interface ChatAttention {
  readonly chat: SessionId
  /** null: a chat of the socket's own profile while no roster names its bot. */
  readonly bot: BotId | null
  readonly busy: ChatBusy
  /** As Hermes titles the chat. Empty while it has no title. */
  readonly title: string
  /** When Highwing saw the chat turn `busy`, in epoch ms. null: it was already so when Highwing first looked, so how long is not known. */
  readonly since: number | null
  /** Highwing has the chat attached, so its session carries the approval or question to answer. */
  readonly held: boolean
}
export type LiveChat = Omit<ChatAttention, 'since'>

export interface Attention {
  /** Newest first. A chat busy for an unknown time comes last. */
  readonly chats: readonly ChatAttention[]
  /** false: Hermes lists no live chats to this socket, so `chats` holds only the attached ones. */
  readonly everyChat: boolean
}
export const NO_ATTENTION: Attention = { chats: [], everyChat: true }

export const waitingIn = (attention: Attention): readonly ChatAttention[] => attention.chats.filter(chat => chat.busy === 'waiting')

const newestFirst = (a: ChatAttention, b: ChatAttention): number => {
  if (a.since === b.since) return a.chat < b.chat ? -1 : 1
  if (a.since === null) return 1
  return b.since === null ? -1 : b.since - a.since
}

/**
 * Times each live chat. A chat keeps its time while its `busy` stays the same, and one that changed takes `now`.
 * `unseen` says a chat new to `before` was out of sight until now, so nobody saw it begin.
 */
export function timed(before: readonly ChatAttention[], live: readonly LiveChat[], now: number, unseen: (chat: LiveChat) => boolean): readonly ChatAttention[] {
  const held = new Map(before.map(row => [row.chat, row]))
  return live.map(row => {
    const was = held.get(row.chat)
    const since = was === undefined ? (unseen(row) ? null : now) : was.busy === row.busy ? was.since : now
    return { ...row, since }
  }).sort(newestFirst)
}

export function sameAttention(a: Attention, b: Attention): boolean {
  return a.everyChat === b.everyChat && a.chats.length === b.chats.length && a.chats.every((one, at) => {
    const other = b.chats[at]!
    return one.chat === other.chat && one.bot === other.bot && one.busy === other.busy && one.title === other.title && one.since === other.since && one.held === other.held
  })
}

/** What a bot's row shows beyond its roster line. The three are independent: a muted bot still waits, and a working bot can hold an unread reply. */
export interface BotStatus {
  /** A turn under way in one of its chats. Waiting over working. */
  readonly busy: ChatBusy | null
  /** A reply no window has shown, or the user marked the bot unread. */
  readonly unread: boolean
  /** The user muted its notifications on this computer. */
  readonly muted: boolean
}
/** Bots with something set. A bot not in it is `NO_STATUS`. Plain JSON: it crosses IPC. */
export type BotStatuses = Readonly<Partial<Record<BotId, BotStatus>>>
export const NO_STATUS: BotStatus = { busy: null, unread: false, muted: false }

/** An own key only: a bot may be named `constructor`. */
export const statusIn = (statuses: BotStatuses | undefined, bot: BotId): BotStatus =>
  statuses !== undefined && Object.hasOwn(statuses, bot) ? statuses[bot] ?? NO_STATUS : NO_STATUS

export const faceOf = (status: BotStatus): BotActivity | null => status.busy ?? (status.unread ? 'unread' : null)

/**
 * What is unread on one connection. `chats`: turns that ended while no window showed them, read once a window shows the
 * chat. `marked`: bots the user marked unread by hand, read only when the user opens the bot or marks it read.
 */
export interface Unread { readonly chats: readonly UnreadChat[]; readonly marked: readonly BotId[] }
export const NOTHING_UNREAD: Unread = { chats: [], marked: [] }

/**
 * A chat busy `before` and not `after` ended its turn: unread, unless a window shows it. A shown
 * chat is read. The same array when nothing changed, so a caller can skip a write.
 */
export function unreadAfter(unread: readonly UnreadChat[], before: BusyChats, after: BusyChats, shown: ReadonlySet<SessionId>): readonly UnreadChat[] {
  const held = new Set(unread.map(each => each.chat))
  const ended = [...before].flatMap(([chat, { bot }]) => (after.has(chat) || shown.has(chat) || held.has(chat) ? [] : [{ chat, bot }]))
  const seen = unread.some(each => shown.has(each.chat))
  if (ended.length === 0 && !seen) return unread
  return [...unread.filter(each => !shown.has(each.chat)), ...ended]
}

/** on: the bot is marked. off: its mark and its unread chats go. The same object when nothing changed. */
export function withUnread(unread: Unread, bot: BotId, on: boolean): Unread {
  if (on) return unread.marked.includes(bot) ? unread : { ...unread, marked: [...unread.marked, bot] }
  if (!unread.marked.includes(bot) && !unread.chats.some(each => each.bot === bot)) return unread
  return { chats: unread.chats.filter(each => each.bot !== bot), marked: unread.marked.filter(each => each !== bot) }
}

/** The user went to the bot, which reads a mark made by hand. Its unread chats are left to `unreadAfter`. The same object when nothing changed. */
export const openedBot = (unread: Unread, bot: BotId): Unread =>
  unread.marked.includes(bot) ? { ...unread, marked: unread.marked.filter(each => each !== bot) } : unread

export function statusesOf(busy: BusyChats, unread: Unread, muted: readonly BotId[]): BotStatuses {
  const statuses = new Map<BotId, BotStatus>()
  const set = (bot: BotId, change: (status: BotStatus) => BotStatus) => statuses.set(bot, change(statuses.get(bot) ?? NO_STATUS))
  for (const { bot, busy: state } of busy.values()) set(bot, status => (status.busy === 'waiting' ? status : { ...status, busy: state }))
  for (const bot of [...unread.chats.map(each => each.bot), ...unread.marked]) set(bot, status => ({ ...status, unread: true }))
  for (const bot of muted) set(bot, status => ({ ...status, muted: true }))
  return Object.fromEntries(statuses)
}

export function sameStatuses(a: BotStatuses, b: BotStatuses): boolean {
  const keys = Object.keys(a) as BotId[]
  return keys.length === Object.keys(b).length && keys.every(bot => {
    const [one, other] = [statusIn(a, bot), statusIn(b, bot)]
    return one.busy === other.busy && one.unread === other.unread && one.muted === other.muted
  })
}
