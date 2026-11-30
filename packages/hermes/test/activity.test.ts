import { describe, expect, it } from 'vitest'
import { activityDesk, type Attached } from '../src/activity'
import { faceOf, NOTHING_UNREAD, statusesOf, statusIn, unreadAfter, type BotStatuses, type Busy, type ChatBusy, type Unread, type UnreadChat } from '../src/domain/activity'
import type { BotId } from '../src/domain/bots'
import type { SessionId } from '../src/domain/session'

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

describe('activityDesk', () => {
  const row = (id: SessionId, status: string, count: number, title = '', lastActive = 0) => ({
    current: false, id, session_key: id, last_active: lastActive, started_at: 0, message_count: count, model: '', preview: '', title, status
  })
  const desk = (replies: (readonly ReturnType<typeof row>[])[], shown: ReadonlySet<SessionId> = NOTHING_SHOWN, attached: ReadonlyMap<SessionId, Attached> = new Map(), from: { readonly unread: Unread; readonly muted: readonly BotId[] } = { unread: NOTHING_UNREAD, muted: [] }) => {
    const kept: (readonly UnreadChat[])[] = []
    const keptUnread: Unread[] = []
    const keptMuted: (readonly BotId[])[] = []
    let changes = 0
    const conn = { reach: 'host', as: () => ({ call: async () => ({ sessions: replies.shift() ?? [] }) }) } as unknown as Parameters<typeof activityDesk>[0]
    const made = activityDesk(conn, {
      unread: from.unread, keep: unread => (keptUnread.push(unread), kept.push(unread.chats)), muted: from.muted, keepMuted: bots => void keptMuted.push(bots),
      local: () => ({ attached, shown }), changed: () => void changes++
    })
    return { made, kept, keptUnread, keptMuted, changes: () => changes }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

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

  it('lists every busy chat of every bot newest first, with the title and time of Hermes\'s live list', async () => {
    const { made } = desk([[row(ONE, 'waiting', 2, 'Deploy', 1_800_000_000.5), row(TWO, 'idle', 3, 'Done')], [row(THREE, 'working', 1, 'Draft', 1_800_000_100)]])
    made.roster([ADA, SAM])
    await settle()
    await settle()
    expect(made.attention).toEqual([
      { chat: THREE, bot: SAM, busy: 'working', title: 'Draft', since: 1_800_000_100_000 },
      { chat: ONE, bot: ADA, busy: 'waiting', title: 'Deploy', since: 1_800_000_000_500 }
    ])
  })

  it('lists an attached busy chat no bot owns, and lets an attached chat say it is idle or name itself', async () => {
    const attached = new Map<SessionId, Attached>([
      [ONE, { bot: undefined, busy: 'waiting', title: 'Own profile' }],
      [TWO, { bot: ADA, busy: null, title: '' }],
      [THREE, { bot: ADA, busy: 'waiting', title: 'Renamed' }]
    ])
    const { made } = desk([[row(TWO, 'waiting', 2, 'Stale'), row(THREE, 'waiting', 2, 'Old', 5)]], NOTHING_SHOWN, attached)
    made.roster([ADA])
    await settle()
    expect(made.attention).toEqual([
      { chat: THREE, bot: ADA, busy: 'waiting', title: 'Renamed', since: 5_000 },
      { chat: ONE, bot: null, busy: 'waiting', title: 'Own profile', since: null }
    ])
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
