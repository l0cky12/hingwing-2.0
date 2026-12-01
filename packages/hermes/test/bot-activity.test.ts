import { describe, expect, it } from 'vitest'
import { faceOf, statusIn, type BotStatuses, type Unread } from '../src/domain/activity'
import type { BotId } from '../src/domain/bots'
import type { PromptId, SessionId } from '../src/domain/session'
import { openHermes } from '../src/hub'
import { STATUS_BUSY } from '../src/activity'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Fixture } from '../src/testing/fixture'
import { BOUND, callsIn, paramsOf, REMINDER, SESSION, WITH_CHATS } from './support/errand'

const EGGBOT = 'dr-eggbot' as BotId
/** The Bot Chat `chats.json` names for dr eggbot. */
const EGGBOT_CHAT = 'local-0000' as SessionId
const TURN_MS = 6_000
const SLOW: Fixture = { ...WITH_CHATS, header: { ...WITH_CHATS.header, turnMs: { [EGGBOT]: TURN_MS } } }
const OLD: Fixture = { ...SLOW, header: { ...SLOW.header, activeList: false } }

const HOME = 'default' as BotId

const facesOf = (statuses: BotStatuses) => Object.fromEntries(Object.keys(statuses).map(bot => [bot, faceOf(statusIn(statuses, bot as BotId))]))

interface Kept { readonly unread?: Unread; readonly muted?: readonly BotId[]; readonly lastBot?: BotId }

function open(fixture: Fixture, from: Kept = {}) {
  const clock = manualClock()
  const script = scriptedDialer(fixture, { clock })
  const unreads: Unread[] = []
  const mutes: (readonly BotId[])[] = []
  const hermes = openHermes({
    call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0' },
    unread: { kept: from.unread ?? { chats: [], marked: [] }, keep: unread => void unreads.push(unread) },
    muted: { bots: from.muted ?? [], keep: bots => void mutes.push(bots) },
    lastBot: { bot: from.lastBot ?? null, keep: () => {} }
  })
  const asked = () => callsIn(script.received).filter(call => call.method === 'session.active_list')
  return { clock, hermes, unreads, mutes, asked, writes: () => unreads.map(unread => unread.chats), faces: () => facesOf(hermes.activity.get()), status: (bot: BotId) => statusIn(hermes.activity.get(), bot) }
}

/** Opens dr eggbot, sends in its Bot Chat, and moves the window to the default bot's chat while the turn runs. */
async function leaveTurnRunning(opened: ReturnType<typeof open>) {
  await opened.clock.advance(0)
  await opened.hermes.run({ do: 'open', ref: { kind: 'bot', bot: EGGBOT } })
  const stop = opened.hermes.watch(EGGBOT_CHAT, () => {})
  await opened.clock.advance(0)
  expect(await opened.hermes.run({ do: 'send', sessionId: EGGBOT_CHAT, text: 'hello' })).toEqual({ ok: true, value: null })
  await opened.clock.advance(0)
  stop()
  await opened.hermes.run({ do: 'open', ref: { kind: 'bot', bot: 'default' as BotId } })
  opened.hermes.watch(SESSION, () => {})
  await opened.clock.advance(0)
}

describe('bot activity', () => {
  it("shows a chat Hermes lists as waiting in a bot no window shows, with nothing attached", async () => {
    const opened = open(WITH_CHATS)
    expect(opened.faces()).toEqual({})
    await opened.clock.advance(0)
    expect(opened.faces()).toEqual({ research: 'waiting' })
    expect(opened.asked().map(call => call.params?.profile), 'each bot through its own profile').toEqual(['default', 'dr-eggbot', 'research', 'timothy', 'hermes-dev', 'highwing'])
  })

  it('shows a bot working while its turn runs off screen, then unread once it ends, until its chat is shown again', async () => {
    const opened = open(SLOW)
    await leaveTurnRunning(opened)
    expect(opened.faces()).toEqual({ [EGGBOT]: 'working', research: 'waiting' })
    expect(opened.writes()).toEqual([])

    await opened.clock.advance(TURN_MS)
    expect(opened.faces()).toEqual({ [EGGBOT]: 'unread', research: 'waiting' })
    expect(opened.writes(), 'kept once').toEqual([[{ chat: EGGBOT_CHAT, bot: EGGBOT }]])

    opened.hermes.watch(EGGBOT_CHAT, () => {})
    expect(opened.faces()).toEqual({ research: 'waiting' })
    expect(opened.writes().at(-1)).toEqual([])
  })

  it('marks nothing unread for a turn that ends while a window shows it', async () => {
    const opened = open(SLOW)
    await opened.clock.advance(0)
    await opened.hermes.run({ do: 'open', ref: { kind: 'bot', bot: EGGBOT } })
    opened.hermes.watch(EGGBOT_CHAT, () => {})
    await opened.clock.advance(0)
    await opened.hermes.run({ do: 'send', sessionId: EGGBOT_CHAT, text: 'hello' })
    await opened.clock.advance(0)
    expect(opened.faces()[EGGBOT]).toBe('working')
    await opened.clock.advance(TURN_MS)
    expect(opened.faces()[EGGBOT]).toBeUndefined()
    expect(opened.writes()).toEqual([])
  })

  it('shows the unread chats kept from the last run at once', () => {
    const opened = open(WITH_CHATS, { unread: { chats: [{ chat: EGGBOT_CHAT, bot: EGGBOT }], marked: [] } })
    expect(opened.faces()).toEqual({ [EGGBOT]: 'unread' })
  })

  it('drops a kept chat whose bot is no longer listed', async () => {
    const opened = open(WITH_CHATS, { unread: { chats: [{ chat: 'local-9999' as SessionId, bot: 'gone' as BotId }], marked: [] } })
    await opened.clock.advance(0)
    expect(opened.faces()).toEqual({ research: 'waiting' })
    expect(opened.writes()).toEqual([[]])
  })

  it('shows what attached chats say on a Hermes without the call, which is asked once', async () => {
    const opened = open(OLD)
    await leaveTurnRunning(opened)
    expect(opened.faces(), 'the waiting chat is attached by nothing').toEqual({ [EGGBOT]: 'working' })
    await opened.clock.advance(TURN_MS)
    expect(opened.faces()).toEqual({ [EGGBOT]: 'unread' })
    expect(opened.asked()).toHaveLength(1)
  })

  it('asks nothing on a Hermes whose socket reaches one profile', async () => {
    const opened = open(BOUND)
    await opened.clock.advance(1_000)
    expect(opened.asked()).toEqual([])
  })
})

describe('chats that need attention', () => {
  const TEXT = String(paramsOf('prompt.submit').text)
  const PROMPT = paramsOf('approval.respond').prompt_id as PromptId
  const RESEARCH = 'research' as BotId
  const reminder = { chat: REMINDER, bot: RESEARCH, busy: 'waiting', title: 'Send invoice reminder', since: null, held: false }

  it('lists a chat waiting in a bot no window shows, then the open chat once it asks, newest first and held', async () => {
    const opened = open(WITH_CHATS)
    expect(opened.hermes.attention.get()).toEqual({ chats: [], everyChat: true })
    await opened.hermes.run({ do: 'setBotMuted', bot: RESEARCH, muted: true })
    await opened.clock.advance(0)
    expect(opened.hermes.attention.get(), 'a muted bot still waits').toEqual({ chats: [reminder], everyChat: true })

    opened.hermes.watch(SESSION, () => {})
    await opened.clock.advance(0)
    const sentAt = opened.clock.now()
    expect(await opened.hermes.run({ do: 'send', sessionId: SESSION, text: TEXT })).toEqual({ ok: true, value: null })
    await opened.clock.advance(0)
    const [story, other] = opened.hermes.attention.get().chats
    expect(story).toMatchObject({ chat: SESSION, bot: HOME, busy: 'waiting', held: true })
    expect(story?.since, 'timed from when the approval came').toBeGreaterThanOrEqual(sentAt)
    expect(other).toEqual(reminder)

    expect(await opened.hermes.run({ do: 'answer', sessionId: SESSION, promptId: PROMPT, reply: { kind: 'choice', value: 'once' } })).toMatchObject({ ok: true })
    await opened.clock.advance(1_000)
    expect(opened.hermes.attention.get().chats, 'an answered chat leaves the list').toEqual([reminder])
  })

  it('lists only the attached chats on a Hermes without the call, and says so', async () => {
    const opened = open(OLD)
    await leaveTurnRunning(opened)
    expect(opened.hermes.attention.get()).toMatchObject({ chats: [{ chat: EGGBOT_CHAT, bot: EGGBOT, busy: 'working', held: true }], everyChat: false })
  })

  it('says a socket that reaches one profile sees only the attached chats', async () => {
    const opened = open(BOUND)
    await opened.clock.advance(1_000)
    expect(opened.hermes.attention.get()).toEqual({ chats: [], everyChat: false })
  })
})

describe('marks and mutes', () => {
  it('keeps a bot marked unread while a window shows its chat, and reads it when the user opens the bot', async () => {
    const opened = open(WITH_CHATS)
    await opened.clock.advance(0)
    await opened.hermes.run({ do: 'open', ref: { kind: 'bot', bot: EGGBOT } })
    opened.hermes.watch(EGGBOT_CHAT, () => {})
    await opened.clock.advance(0)
    expect(await opened.hermes.run({ do: 'setBotUnread', bot: EGGBOT, unread: true })).toEqual({ ok: true, value: undefined })
    await opened.clock.advance(1_000)
    expect(opened.faces()[EGGBOT]).toBe('unread')
    await opened.hermes.run({ do: 'open', ref: { kind: 'bot', bot: EGGBOT } })
    expect(opened.faces()[EGGBOT]).toBeUndefined()
    expect(opened.unreads.at(-1)).toEqual({ chats: [], marked: [] })
  })

  it('keeps the mark on the bot on screen when a link names a chat Hermes no longer has', async () => {
    const opened = open(WITH_CHATS)
    await opened.clock.advance(0)
    await opened.hermes.run({ do: 'open', ref: { kind: 'bot', bot: EGGBOT } })
    await opened.hermes.run({ do: 'setBotUnread', bot: EGGBOT, unread: true })
    expect(await opened.hermes.run({ do: 'open', ref: { kind: 'link', sessionId: 'gone-chat' as SessionId } })).toEqual({ ok: true, value: null })
    expect(opened.hermes.open.get().shown).toMatchObject({ bot: EGGBOT })
    expect(opened.status(EGGBOT).unread).toBe(true)
  })

  it('reads the mark on the default bot when the user opens a chat of the socket’s own profile', async () => {
    const opened = open(WITH_CHATS, { unread: { chats: [], marked: [HOME] } })
    await opened.clock.advance(0)
    expect(opened.status(HOME).unread).toBe(true)
    await opened.hermes.run({ do: 'open', ref: { kind: 'chat', sessionId: SESSION } })
    expect(opened.status(HOME).unread).toBe(false)
  })

  it('keeps the mark on the bot launch reopens', async () => {
    const opened = open(WITH_CHATS, { unread: { chats: [], marked: [EGGBOT] }, lastBot: EGGBOT })
    await opened.clock.advance(0)
    expect(opened.hermes.open.get().shown).toMatchObject({ bot: EGGBOT })
    expect(opened.faces()[EGGBOT]).toBe('unread')
  })

  it('forgets the mark and the unread chats of a bot marked read', async () => {
    const opened = open(WITH_CHATS, { unread: { chats: [{ chat: EGGBOT_CHAT, bot: EGGBOT }], marked: [EGGBOT] } })
    await opened.hermes.run({ do: 'setBotUnread', bot: EGGBOT, unread: false })
    expect(opened.status(EGGBOT).unread).toBe(false)
    expect(opened.unreads).toEqual([{ chats: [], marked: [] }])
  })

  it('shows a muted bot still waiting, and keeps each change of the mutes', async () => {
    const opened = open(WITH_CHATS)
    expect(await opened.hermes.run({ do: 'setBotMuted', bot: 'research' as BotId, muted: true })).toEqual({ ok: true, value: undefined })
    await opened.clock.advance(0)
    expect(opened.status('research' as BotId)).toEqual({ busy: 'waiting', unread: false, muted: true })
    await opened.hermes.run({ do: 'setBotMuted', bot: 'research' as BotId, muted: true })
    await opened.hermes.run({ do: 'setBotMuted', bot: 'research' as BotId, muted: false })
    expect(opened.mutes).toEqual([['research'], []])
  })

  it('brings back the mutes and marks it kept, after a restart', async () => {
    const first = open(WITH_CHATS)
    await first.clock.advance(0)
    await first.hermes.run({ do: 'setBotMuted', bot: EGGBOT, muted: true })
    await first.hermes.run({ do: 'setBotUnread', bot: 'timothy' as BotId, unread: true })
    await first.hermes.close()
    const again = open(WITH_CHATS, { unread: first.unreads.at(-1)!, muted: first.mutes.at(-1)! })
    expect(again.status(EGGBOT)).toEqual({ busy: null, unread: false, muted: true })
    expect(again.status('timothy' as BotId)).toEqual({ busy: null, unread: true, muted: false })
  })
})

describe('the status of a live chat', () => {
  it("is working for a turn under way, waiting for one an approval or a question holds, and nothing for an open chat with no turn", () => {
    expect(STATUS_BUSY).toEqual({ idle: null, starting: 'working', working: 'working', streaming: 'working', resuming: 'working', waiting: 'waiting' })
  })
})
