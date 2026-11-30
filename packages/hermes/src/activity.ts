import { openedBot, sameAttention, sameStatuses, statusesOf, unreadAfter, withUnread, type BotStatuses, type Busy, type BusyChats, type ChatAttention, type ChatBusy, type Unread } from './domain/activity'
import type { BotId } from './domain/bots'
import { activityOf } from './domain/reduce'
import type { SessionContent, SessionId, SidebarRow } from './domain/session'
import { BADGES } from './sidebar'
import { METHOD_NOT_FOUND, Offline, RpcRefusal, type Connection, type Served } from './wire/link'

type LiveStatus = Served['session.active_list']['result']['sessions'][number]['status']

/** gateway/session_active_list.py `_status`: 'waiting' is a turn an approval or a viewer request holds, 'idle' an open chat with no turn. */
export const STATUS_BUSY: { readonly [S in LiveStatus]: ChatBusy | null } = {
  idle: null, starting: 'working', working: 'working', streaming: 'working', resuming: 'working', waiting: 'waiting'
}

const BADGE_BUSY: { readonly [B in SidebarRow['badge']]: ChatBusy | null } = { none: null, running: 'working', asking: 'waiting' }

export const busyOf = (session: SessionContent): ChatBusy | null => BADGE_BUSY[BADGES[activityOf(session).kind]]

/** A chat an attached actor knows. Fresher than a poll, so an idle one is not busy whatever the poll said. */
export interface Attached { readonly bot: BotId | undefined; readonly busy: ChatBusy | null; readonly title: string }

interface Live { readonly busy: ChatBusy; readonly title: string; readonly since: number }

export interface ActivityDesk {
  readonly statuses: BotStatuses
  /** Every busy chat, polled or attached, of every bot, newest first. */
  readonly attention: readonly ChatAttention[]
  /** Reads the attached and the shown chats again. */
  update(): void
  /** Asks each listed bot for its live chats, one at a time. Asked during a sweep, it sweeps once more after it. */
  poll(): void
  /** The listed bots, or null while there is no roster. A new set is polled, and a bot that left takes its unread chats, its mark and its mute with it. */
  roster(bots: readonly BotId[] | null): void
  /** The chat is gone from its bot, so it can never be opened to be read. */
  forget(chat: SessionId): void
  mute(bot: BotId, muted: boolean): void
  /** true: marks the bot unread until the user opens it or marks it read. false: forgets the mark and every unread chat of the bot. */
  markUnread(bot: BotId, unread: boolean): void
  /** The user opened this bot, which reads its mark. */
  opened(bot: BotId): void
}

export interface ActivityDeps {
  readonly unread: Unread
  readonly keep: (unread: Unread) => void
  readonly muted: readonly BotId[]
  readonly keepMuted: (bots: readonly BotId[]) => void
  readonly local: () => { readonly attached: ReadonlyMap<SessionId, Attached>; readonly shown: ReadonlySet<SessionId> }
  readonly changed: () => void
}

/**
 * Owns which bots are busy, which are unread and which are muted. Hermes lists a profile's live chats on
 * `session.active_list`, so each bot is asked through its own profile, and only on a socket that
 * reaches every profile. A Hermes without the call shows what attached chats say.
 */
export function activityDesk(conn: Pick<Connection, 'reach' | 'as'>, deps: ActivityDeps): ActivityDesk {
  let unread = deps.unread
  let muted = deps.muted
  let busy: BusyChats = new Map()
  let statuses = statusesOf(busy, unread, muted)
  let attention: readonly ChatAttention[] = []
  let bots: readonly BotId[] = []
  const polled = new Map<BotId, ReadonlyMap<SessionId, Live>>()
  /** Each live chat's message count at the last sweep. A turn can start and end between two sweeps, and only its count says so. */
  const counts = new Map<SessionId, number>()
  /** Chats a sweep found idle with more messages than the sweep before: a turn ended unseen by any sweep. An attached chat says for itself. */
  let ended = new Map<SessionId, Busy>()
  let unsupported = false
  let sweeping = false
  let again = false

  const update = () => {
    const { attached, shown } = deps.local()
    const after = new Map<SessionId, Busy>()
    const live = new Map<SessionId, Live>()
    for (const [bot, chats] of polled) for (const [chat, row] of chats) {
      after.set(chat, { bot, busy: row.busy })
      live.set(chat, row)
    }
    const rowOf = (chat: SessionId, bot: BotId | null, state: ChatBusy): ChatAttention => ({
      chat, bot, busy: state, title: attached.get(chat)?.title || live.get(chat)?.title || '', since: live.get(chat)?.since ?? null
    })
    const unowned: ChatAttention[] = []
    for (const [chat, known] of attached) {
      const bot = known.bot ?? after.get(chat)?.bot
      if (known.busy === null || bot === undefined) after.delete(chat)
      else after.set(chat, { bot, busy: known.busy })
      if (known.busy !== null && bot === undefined) unowned.push(rowOf(chat, null, known.busy))
    }
    const unseen = [...ended].filter(([chat]) => !attached.has(chat))
    const chats = unreadAfter(unread.chats, new Map([...unseen, ...busy]), after, shown)
    busy = after
    ended = new Map()
    if (chats !== unread.chats) keep({ ...unread, chats })
    const rows = [...[...after].map(([chat, { bot, busy: state }]) => rowOf(chat, bot, state)), ...unowned]
    publish(rows.sort((a, b) => (b.since ?? 0) - (a.since ?? 0)))
  }

  const publish = (rows: readonly ChatAttention[] = attention) => {
    const next = statusesOf(busy, unread, muted)
    const moved = !sameStatuses(next, statuses)
    const listed = !sameAttention(rows, attention)
    if (moved) statuses = next
    if (listed) attention = rows
    if (moved || listed) deps.changed()
  }

  const keep = (next: Unread) => {
    unread = next
    deps.keep(unread)
  }

  const apply = (next: Unread) => {
    if (next === unread) return
    keep(next)
    publish()
  }

  /** false: stop the sweep. */
  const ask = async (bot: BotId): Promise<boolean> => {
    try {
      const { sessions } = await conn.as(bot).call('session.active_list', {})
      // The roster may have dropped the bot while it was asked.
      if (!bots.includes(bot)) return true
      polled.set(bot, new Map(sessions.flatMap(row => {
        const state = STATUS_BUSY[row.status] ?? null
        return state === null ? [] : [[row.id as SessionId, { busy: state, title: row.title, since: Math.round(row.last_active * 1000) }] as const]
      })))
      for (const row of sessions) {
        const chat = row.id as SessionId
        const before = counts.get(chat)
        if (before !== undefined && row.message_count > before && STATUS_BUSY[row.status] === null) ended.set(chat, { bot, busy: 'working' })
        counts.set(chat, row.message_count)
      }
      update()
      return true
    } catch (error) {
      if (error instanceof RpcRefusal && error.code === METHOD_NOT_FOUND) {
        unsupported = true
        polled.clear()
        update()
        return false
      }
      if (error instanceof RpcRefusal) return true
      if (error instanceof Offline) return false
      throw error
    }
  }

  const sweep = async () => {
    sweeping = true
    try {
      for (const bot of bots) {
        if (!(await ask(bot))) break
      }
    } finally {
      sweeping = false
    }
    if (again) {
      again = false
      poll()
    }
  }

  const poll = () => {
    if (unsupported || conn.reach !== 'host' || bots.length === 0) return
    if (sweeping) again = true
    else void sweep()
  }

  return {
    get statuses() { return statuses },
    get attention() { return attention },
    update,
    poll,
    roster: next => {
      if (next === null) return
      const listed = new Set(next)
      if (next.length === bots.length && bots.every(bot => listed.has(bot))) return
      bots = next
      for (const bot of polled.keys()) if (!listed.has(bot)) polled.delete(bot)
      busy = new Map([...busy].filter(([, { bot }]) => listed.has(bot)))
      const kept = { chats: unread.chats.filter(each => listed.has(each.bot)), marked: unread.marked.filter(bot => listed.has(bot)) }
      if (kept.chats.length !== unread.chats.length || kept.marked.length !== unread.marked.length) keep(kept)
      if (muted.some(bot => !listed.has(bot))) {
        muted = muted.filter(bot => listed.has(bot))
        deps.keepMuted(muted)
      }
      update()
      poll()
    },
    forget: chat => {
      if (!unread.chats.some(each => each.chat === chat)) return
      keep({ ...unread, chats: unread.chats.filter(each => each.chat !== chat) })
      update()
    },
    mute: (bot, on) => {
      if (muted.includes(bot) === on) return
      muted = on ? [...muted, bot] : muted.filter(each => each !== bot)
      deps.keepMuted(muted)
      publish()
    },
    markUnread: (bot, on) => apply(withUnread(unread, bot, on)),
    opened: bot => apply(openedBot(unread, bot))
  }
}
