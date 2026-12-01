import { describe, expect, it } from 'vitest'
import { activityDesk, type Attached } from '../src/activity'
import { faceOf, NOTHING_UNREAD, sameAttention, statusesOf, statusIn, timed, unreadAfter, waitingIn, type BotStatuses, type Busy, type ChatAttention, type ChatBusy, type LiveChat, type Unread, type UnreadChat } from '../src/domain/activity'
import type { BotId } from '../src/domain/bots'
import type { SessionId } from '../src/domain/session'
import { METHOD_NOT_FOUND, RpcRefusal } from '../src/wire/link'

const [ADA, SAM] = ['ada', 'sam'] as BotId[] as [BotId, BotId]
const [ONE, TWO, THREE] = ['s1', 's2', 's3'] as SessionId[] as [SessionId, SessionId, SessionId]
const busy = (...chats: readonly [SessionId, BotId, ChatBusy][]) => new Map<SessionId, Busy>(chats.map(([chat, bot, state]) => [chat, { bot, busy: state }]))
const NONE = busy()
const NOTHING_SHOWN: ReadonlySet<SessionId> = new Set()

describe('unreadAfter', () => {
  it('marks a chat whose turn ended while no window showed it', () => {
    expect(unreadAfter([], busy([ONE, ADA, 'working']), NONE, NOTHING_SHOWN)).toEqual([{ chat: ONE, bot: ADA }])
    expect(unreadAfter([], busy([ONE, ADA, 'waiting']), NONE, NOTHING_SHOWN), 'a refused approval ends the turn too').toEqual([{ chat: ONE, bot: ADA }])
  })

  it('marks nothing for a turn that ended on screen, or one still under way', () => {
    expect(unreadAfter([], busy([ONE, ADA, 'working']), NONE, new Set([ONE]))).toEqual([])
    expect(unreadAfter([], busy([ONE, ADA, 'working']), busy([ONE, ADA, 'waiting']), NOTHING_SHOWN)).toEqual([])
  })

  it('marks a chat once, however many turns end in it', () => {
    const held: readonly UnreadChat[] = [{ chat: ONE, bot: ADA }]
    expect(unreadAfter(held, busy([ONE, ADA, 'working']), NONE, NOTHING_SHOWN)).toBe(held)
  })

  it('reads every chat a window shows', () => {
    const held: readonly UnreadChat[] = [{ chat: ONE, bot: ADA }, { chat: TWO, bot: SAM }]
    expect(unreadAfter(held, NONE, NONE, new Set([TWO]))).toEqual([{ chat: ONE, bot: ADA }])
  })

  it('returns the same list when nothing changed', () => {
    const held: readonly UnreadChat[] = [{ chat: ONE, bot: ADA }]
    expect(unreadAfter(held, busy([TWO, SAM, 'working']), busy([TWO, SAM, 'working']), new Set([THREE]))).toBe(held)
  })
})

const facesOf = (statuses: BotStatuses) => Object.fromEntries(Object.keys(statuses).map(bot => [bot, faceOf(statusIn(statuses, bot as BotId))]))
const unreadIn = (...chats: readonly [SessionId, BotId][]): Unread => ({ chats: chats.map(([chat, bot]) => ({ chat, bot })), marked: [] })

describe('statusesOf', () => {
  it('shows waiting over working over unread on the face, per bot', () => {
    const unread = unreadIn([THREE, ADA], ['s4' as SessionId, SAM])
    expect(facesOf(statusesOf(busy([ONE, ADA, 'working'], [TWO, ADA, 'waiting']), unread, []))).toEqual({ ada: 'waiting', sam: 'unread' })
    expect(facesOf(statusesOf(busy([ONE, ADA, 'working']), unread, []))).toEqual({ ada: 'working', sam: 'unread' })
    expect(facesOf(statusesOf(busy([TWO, ADA, 'waiting'], [ONE, ADA, 'working']), NOTHING_UNREAD, []))).toEqual({ ada: 'waiting' })
  })

  it('keeps an unread reply and a mute under a busy face', () => {
    expect(statusesOf(busy([ONE, ADA, 'waiting']), unreadIn([TWO, ADA]), [ADA])).toEqual({ ada: { busy: 'waiting', unread: true, muted: true } })
  })

  it('shows a bot marked by hand unread, and a muted bot with nothing else as muted', () => {
    expect(statusesOf(NONE, { chats: [], marked: [ADA] }, [SAM])).toEqual({ ada: { busy: null, unread: true, muted: false }, sam: { busy: null, unread: false, muted: true } })
  })

  it('leaves out a bot with nothing to show', () => {
    expect(statusesOf(NONE, NOTHING_UNREAD, [])).toEqual({})
  })
})

describe('a bot named like an object property', () => {
  it('still shows its status', () => {
    const [CONSTRUCTOR, TO_STRING] = ['constructor', 'toString'] as BotId[] as [BotId, BotId]
    const shown = statusesOf(busy([ONE, CONSTRUCTOR, 'working']), unreadIn([TWO, TO_STRING]), [])
    expect(faceOf(statusIn(shown, CONSTRUCTOR))).toBe('working')
    expect(faceOf(statusIn(shown, TO_STRING))).toBe('unread')
    expect(statusIn({}, CONSTRUCTOR)).toEqual({ busy: null, unread: false, muted: false })
  })
})

const live = (chat: SessionId, bot: BotId | null, state: ChatBusy, more: Partial<LiveChat> = {}): LiveChat => ({ chat, bot, busy: state, title: '', held: false, ...more })
const SEEN = () => false
const UNSEEN = () => true

describe('timed', () => {
  it('times a chat from when it was seen to turn busy, and leaves one first seen busy untimed', () => {
    expect(timed([], [live(ONE, ADA, 'waiting')], 5_000, SEEN)).toEqual([{ ...live(ONE, ADA, 'waiting'), since: 5_000 }])
    expect(timed([], [live(ONE, ADA, 'waiting')], 5_000, UNSEEN)).toEqual([{ ...live(ONE, ADA, 'waiting'), since: null }])
  })

  it('keeps the time of a chat still in the same state, and times again one that went from working to waiting', () => {
    const before = timed([], [live(ONE, ADA, 'working'), live(TWO, SAM, 'waiting')], 1_000, SEEN)
    const after = timed(before, [live(ONE, ADA, 'waiting'), live(TWO, SAM, 'waiting', { title: 'Renamed' })], 9_000, UNSEEN)
    expect(after.map(({ chat, since, title }) => [chat, since, title])).toEqual([[ONE, 9_000, ''], [TWO, 1_000, 'Renamed']])
  })

  it('lists the newest first, and a chat of unknown age last', () => {
    const old = timed([], [live(TWO, SAM, 'waiting')], 1_000, SEEN)
    const unknown = timed(old, [live(TWO, SAM, 'waiting'), live(ONE, ADA, 'waiting')], 2_000, UNSEEN)
    const all = timed(unknown, [live(TWO, SAM, 'waiting'), live(ONE, ADA, 'waiting'), live(THREE, null, 'working')], 3_000, SEEN)
    expect(all.map(row => row.chat)).toEqual([THREE, TWO, ONE])
  })
})

describe('waitingIn and sameAttention', () => {
  const rows: readonly ChatAttention[] = [{ ...live(ONE, ADA, 'working'), since: 2 }, { ...live(TWO, SAM, 'waiting'), since: 1 }]

  it('counts only the chats that wait on the user', () => {
    expect(waitingIn({ chats: rows, everyChat: true }).map(row => row.chat)).toEqual([TWO])
  })

  it('tells a list from one with a row, a title, a time or its reach changed', () => {
    const one = { chats: rows, everyChat: true }
    expect(sameAttention(one, { chats: rows.map(row => ({ ...row })), everyChat: true })).toBe(true)
    expect(sameAttention(one, { chats: rows, everyChat: false })).toBe(false)
    expect(sameAttention(one, { chats: rows.slice(1), everyChat: true })).toBe(false)
    expect(sameAttention(one, { chats: [rows[0]!, { ...rows[1]!, title: 'Renamed' }], everyChat: true })).toBe(false)
    expect(sameAttention(one, { chats: [rows[0]!, { ...rows[1]!, since: null }], everyChat: true })).toBe(false)
    expect(sameAttention(one, { chats: [rows[0]!, { ...rows[1]!, held: true }], everyChat: true })).toBe(false)
  })
})

describe('activityDesk', () => {
  const row = (id: SessionId, status: string, count: number, title = '') => ({
    current: false, id, session_key: id, last_active: 0, started_at: 0, message_count: count, model: '', preview: '', title, status
  })
  type Reply = readonly ReturnType<typeof row>[] | Error
  const desk = (replies: Reply[], shown: ReadonlySet<SessionId> = NOTHING_SHOWN, attached: ReadonlyMap<SessionId, Attached> = new Map(), from: { readonly unread: Unread; readonly muted: readonly BotId[] } = { unread: NOTHING_UNREAD, muted: [] }, reach: 'host' | 'profile' = 'host') => {
    const kept: (readonly UnreadChat[])[] = []
    const keptUnread: Unread[] = []
    const keptMuted: (readonly BotId[])[] = []
    let changes = 0
    const time = { now: 1_000 }
    const call = async () => {
      const reply = replies.shift() ?? []
      if (reply instanceof Error) throw reply
      return { sessions: reply }
    }
    const conn = { reach, as: () => ({ call }) } as unknown as Parameters<typeof activityDesk>[0]
    const made = activityDesk(conn, {
      unread: from.unread, keep: unread => (keptUnread.push(unread), kept.push(unread.chats)), muted: from.muted, keepMuted: bots => void keptMuted.push(bots),
      local: () => ({ attached, shown }), now: () => time.now, changed: () => void changes++
    })
    return { made, kept, keptUnread, keptMuted, time, changes: () => changes }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  const listed = (made: { readonly attention: { readonly chats: readonly ChatAttention[] } }) => made.attention.chats.map(({ chat, bot, busy: state, title, since, held }) => [chat, bot, state, title, since, held])

  it('lists every busy chat of every bot with its title, and times one it saw begin', async () => {
    const { made, time } = desk([[row(ONE, 'waiting', 2, 'Deploy')], [row(TWO, 'idle', 2, 'Notes')], [row(ONE, 'waiting', 2, 'Deploy')], [row(TWO, 'working', 3, 'Notes')]])
    made.roster([ADA, SAM])
    await settle()
    expect(listed(made), 'already waiting at the first look, so of unknown age').toEqual([[ONE, ADA, 'waiting', 'Deploy', null, false]])
    expect(made.attention.everyChat).toBe(true)
    time.now = 7_000
    made.poll()
    await settle()
    expect(listed(made)).toEqual([[TWO, SAM, 'working', 'Notes', 7_000, false], [ONE, ADA, 'waiting', 'Deploy', null, false]])
  })

  it('lists an attached chat as held, by what its session says and under its own title', async () => {
    const attached = new Map<SessionId, Attached>([[ONE, { bot: ADA, busy: null, title: 'Mine' }]])
    const { made, time } = desk([[row(ONE, 'working', 2, 'Stale')], [row(ONE, 'working', 2, 'Stale')]], NOTHING_SHOWN, attached)
    made.roster([ADA])
    await settle()
    expect(listed(made), 'idle to its session, whatever the list said').toEqual([])
    attached.set(ONE, { bot: ADA, busy: 'waiting', title: 'Mine' })
    time.now = 4_000
    made.update()
    expect(listed(made)).toEqual([[ONE, ADA, 'waiting', 'Mine', 4_000, true]])
    attached.set(ONE, { bot: ADA, busy: 'waiting', title: '' })
    made.poll()
    await settle()
    expect(listed(made), 'a session with no title yet takes the listed one').toEqual([[ONE, ADA, 'waiting', 'Stale', 4_000, true]])
  })

  it('lists an attached busy chat no bot owns, and lets an attached chat say it is idle or name itself', async () => {
    const attached = new Map<SessionId, Attached>([
      [ONE, { bot: undefined, busy: 'waiting', title: 'Own profile' }],
      [TWO, { bot: ADA, busy: null, title: '' }],
      [THREE, { bot: ADA, busy: 'waiting', title: 'Renamed' }]
    ])
    const { made } = desk([[row(TWO, 'waiting', 2, 'Stale'), row(THREE, 'waiting', 2, 'Old')]], NOTHING_SHOWN, attached)
    made.roster([ADA])
    await settle()
    expect(listed(made)).toEqual([[ONE, null, 'waiting', 'Own profile', null, true], [THREE, ADA, 'waiting', 'Renamed', null, true]])
    expect(made.statuses).toEqual({ ada: { busy: 'waiting', unread: false, muted: false } })
  })

  it('says a Hermes that lists no live chats shows only the attached ones, with no bot when no roster names one', async () => {
    const unknownMethod = new RpcRefusal(METHOD_NOT_FOUND, null, 'Method not found')
    const attached = new Map<SessionId, Attached>([[ONE, { bot: undefined, busy: 'waiting', title: 'Old' }]])
    const { made, changes } = desk([unknownMethod], NOTHING_SHOWN, attached)
    made.update()
    expect(listed(made), 'attached while already waiting').toEqual([[ONE, null, 'waiting', 'Old', null, true]])
    expect(made.statuses, 'no bot to mark').toEqual({})
    made.roster([ADA])
    await settle()
    expect(made.attention.everyChat).toBe(false)
    expect(changes()).toBe(2)
  })

  it('says a socket bound to one profile shows only the attached chats', () => {
    const { made } = desk([], NOTHING_SHOWN, new Map(), { unread: NOTHING_UNREAD, muted: [] }, 'profile')
    made.update()
    expect(made.attention).toEqual({ chats: [], everyChat: false })
  })

  it('tells nobody when a sweep finds the same chats', async () => {
    const { made, changes } = desk([[row(ONE, 'waiting', 2, 'Deploy')], [row(ONE, 'waiting', 2, 'Deploy')]])
    made.roster([ADA])
    await settle()
    const before = made.attention
    made.poll()
    await settle()
    expect(made.attention).toBe(before)
    expect(changes()).toBe(1)
  })

  it('marks a chat unread when a turn started and ended between two sweeps', async () => {
    const { made, kept } = desk([[row(ONE, 'idle', 2)], [row(ONE, 'idle', 4)]])
    made.roster([ADA])
    await settle()
    expect(facesOf(made.statuses)).toEqual({})
    made.poll()
    await settle()
    expect(facesOf(made.statuses)).toEqual({ ada: 'unread' })
    expect(kept.at(-1)).toEqual([{ chat: ONE, bot: ADA }])
  })

  it('marks nothing for such a turn in a chat a window shows, or for a chat first seen idle', async () => {
    const shown = desk([[row(ONE, 'idle', 2)], [row(ONE, 'idle', 4)]], new Set([ONE]))
    shown.made.roster([ADA])
    await settle()
    shown.made.poll()
    await settle()
    expect(facesOf(shown.made.statuses)).toEqual({})
    const fresh = desk([[row(ONE, 'idle', 4)]])
    fresh.made.roster([ADA])
    await settle()
    expect(facesOf(fresh.made.statuses)).toEqual({})
    expect(fresh.kept).toEqual([])
  })

  it('marks nothing when a late sweep counts a turn an attached chat already showed', async () => {
    const { made, kept } = desk([[row(ONE, 'idle', 2)], [row(ONE, 'idle', 4)]], NOTHING_SHOWN, new Map([[ONE, { bot: ADA, busy: null, title: '' }]]))
    made.roster([ADA])
    await settle()
    made.poll()
    await settle()
    expect(facesOf(made.statuses)).toEqual({})
    expect(kept).toEqual([])
  })

  it('keeps a bot marked unread by hand unread while a window shows its chat, and reads it once the user opens the bot', () => {
    const { made, keptUnread } = desk([], new Set([ONE]), new Map([[ONE, { bot: ADA, busy: null, title: '' }]]))
    made.markUnread(ADA, true)
    made.update()
    expect(statusIn(made.statuses, ADA).unread).toBe(true)
    expect(keptUnread.at(-1)).toEqual({ chats: [], marked: [ADA] })
    made.opened(ADA)
    expect(made.statuses).toEqual({})
    expect(keptUnread.at(-1)).toEqual(NOTHING_UNREAD)
  })

  it('leaves the unread chats of a bot the user opens to the windows that show them', () => {
    const { made } = desk([], NOTHING_SHOWN, new Map(), { unread: unreadIn([ONE, ADA]), muted: [] })
    made.opened(ADA)
    expect(facesOf(made.statuses)).toEqual({ ada: 'unread' })
  })

  it('forgets the mark and every unread chat of a bot marked read', () => {
    const { made, keptUnread } = desk([], NOTHING_SHOWN, new Map(), { unread: { chats: [{ chat: ONE, bot: ADA }, { chat: TWO, bot: SAM }], marked: [ADA] }, muted: [] })
    made.markUnread(ADA, false)
    expect(facesOf(made.statuses)).toEqual({ sam: 'unread' })
    expect(keptUnread).toEqual([{ chats: [{ chat: TWO, bot: SAM }], marked: [] }])
  })

  it('changes nothing when told what already holds', () => {
    const { made, keptUnread, keptMuted, changes } = desk([])
    made.mute(ADA, true)
    made.mute(ADA, true)
    made.markUnread(SAM, true)
    made.markUnread(SAM, true)
    made.markUnread(ADA, false)
    made.mute(SAM, false)
    made.opened(ADA)
    expect(keptMuted).toEqual([[ADA]])
    expect(keptUnread).toEqual([{ chats: [], marked: [SAM] }])
    expect(changes()).toBe(2)
  })

  it('shows a muted bot waiting and unread, with the mute kept apart', async () => {
    const { made, keptMuted } = desk([[row(ONE, 'waiting', 2)]], NOTHING_SHOWN, new Map(), { unread: unreadIn([TWO, ADA]), muted: [] })
    made.mute(ADA, true)
    made.roster([ADA])
    await settle()
    expect(made.statuses).toEqual({ ada: { busy: 'waiting', unread: true, muted: true } })
    expect(keptMuted).toEqual([[ADA]])
    made.mute(ADA, false)
    expect(made.statuses).toEqual({ ada: { busy: 'waiting', unread: true, muted: false } })
  })

  it('drops the unread chats, the mark and the mute of a bot that left', async () => {
    const { made, keptUnread, keptMuted } = desk([], NOTHING_SHOWN, new Map(), { unread: { chats: [{ chat: ONE, bot: SAM }], marked: [SAM, ADA] }, muted: [SAM, ADA] })
    made.roster([ADA])
    await settle()
    expect(made.statuses).toEqual({ ada: { busy: null, unread: true, muted: true } })
    expect(keptUnread).toEqual([{ chats: [], marked: [ADA] }])
    expect(keptMuted).toEqual([[ADA]])
  })
})
