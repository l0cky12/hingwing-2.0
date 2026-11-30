import { describe, expect, it } from 'vitest'
import { deleteBot, deleteBotsOffered } from '../src/bot-admin'
import type { UnreadChat } from '../src/domain/activity'
import { botsIn, parseBotDeleted, type BotId } from '../src/domain/bots'
import type { SessionId } from '../src/domain/session'
import { openHermes, TicketRefused, type CallHermes, type HermesAsk, type HttpAnswer } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { fixtureCall, scriptedDialer, type Fixture } from '../src/testing/fixture'
import { SESSION, WITH_CHATS } from './support/errand'

const [HOME, EGGBOT, RESEARCH] = ['default', 'dr-eggbot', 'research'] as BotId[] as [BotId, BotId, BotId]
/** The Bot Chat `chats.json` names for dr eggbot. */
const EGGBOT_CHAT = 'local-0000' as SessionId
const UNREAD: readonly UnreadChat[] = [{ chat: 'local-0900' as SessionId, bot: EGGBOT }, { chat: 'local-0901' as SessionId, bot: RESEARCH }]
const CANT_DELETE = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't delete bots from Highwing." } }

async function launched(deleteBots?: 'settled' | 'pending') {
  const clock = manualClock()
  const fixture: Fixture = { ...WITH_CHATS, header: { ...WITH_CHATS.header, ...(deleteBots === undefined ? {} : { deleteBots }) } }
  const script = scriptedDialer(fixture, { clock })
  const sent: string[] = []
  const kept: (readonly UnreadChat[])[] = []
  const call = fixtureCall({ ...fixture.header, registry: script.registry }, null, frame => sent.push((frame as { readonly method: string }).method))
  const hermes = openHermes({ call, dial: script, clock, client: { name: 'highwing-test', version: '0' }, unread: { kept: { chats: UNREAD, marked: [] }, keep: unread => kept.push(unread.chats) } })
  await clock.advance(0)
  const run: typeof hermes.run = async command => {
    const reply = hermes.run(command)
    await clock.advance(0)
    return reply
  }
  const listed = () => {
    const bots = hermes.bots.get()
    return bots.state === 'listed' ? botsIn(bots.roster).map(bot => bot.id) : bots.state
  }
  return { hermes, run, listed, kept, deletes: () => sent.filter(method => method.startsWith('DELETE ')) }
}

describe('deleting a bot, against the fixture’s Hermes', () => {
  it('sends one DELETE for the bot, which then leaves the roster with its unread marks, and moves the window to the default bot', async () => {
    const { hermes, run, listed, kept, deletes } = await launched('settled')
    expect(await run({ do: 'canDeleteBots' })).toEqual({ ok: true, value: true })
    await run({ do: 'open', ref: { kind: 'bot', bot: EGGBOT } })
    expect(hermes.open.get().shown).toEqual({ kind: 'bot', bot: EGGBOT, sessionId: EGGBOT_CHAT })
    expect(hermes.activity.get()).toMatchObject({ [EGGBOT]: { unread: true } })

    expect(await run({ do: 'deleteBot', bot: EGGBOT })).toEqual({ ok: true, value: { bot: EGGBOT, retry: null } })
    expect(deletes()).toEqual(['DELETE /api/profiles/dr-eggbot'])
    expect(listed()).toEqual(['default', 'research', 'timothy', 'hermes-dev', 'highwing'])
    expect(hermes.open.get().shown).toEqual({ kind: 'bot', bot: HOME, sessionId: SESSION })
    expect(hermes.activity.get()).not.toHaveProperty(EGGBOT)
    expect(kept.at(-1), 'the kept unread marks lose the bot').toEqual([UNREAD[1]])
    await run({ do: 'refreshBots' })
    expect(listed(), 'Hermes no longer lists it either').not.toContain(EGGBOT)
  })

  it('never asks Hermes to delete the default bot', async () => {
    const { run, listed, deletes } = await launched('settled')
    expect(await run({ do: 'deleteBot', bot: HOME })).toEqual({ ok: false, refusal: { kind: 'rejected', message: "The default bot can't be deleted." } })
    expect(deletes()).toEqual([])
    expect(listed()).toContain(HOME)
  })

  it('says the bot is deleted, and what is left to run, when Hermes could not finish clearing its identity', async () => {
    const { run, listed } = await launched('pending')
    expect(await run({ do: 'deleteBot', bot: EGGBOT })).toEqual({ ok: true, value: { bot: EGGBOT, retry: 'hermes profile purge-identity dr-eggbot' } })
    expect(listed()).not.toContain(EGGBOT)
  })

  it('offers no delete on a Hermes without the routes, and a delete sent anyway changes nothing', async () => {
    const { run, listed, deletes } = await launched()
    expect(await run({ do: 'canDeleteBots' })).toEqual({ ok: true, value: false })
    expect(await run({ do: 'deleteBot', bot: EGGBOT })).toEqual(CANT_DELETE)
    expect(deletes()).toEqual(['DELETE /api/profiles/dr-eggbot'])
    expect(listed()).toContain(EGGBOT)
  })
})

const answering = (answer: HttpAnswer | Error) => {
  const asked: HermesAsk[] = []
  const call: CallHermes = async ask => {
    asked.push(ask)
    if (answer instanceof Error) throw answer
    return answer
  }
  return { call, asked }
}

describe('deleteBot', () => {
  it("names the bot in the path and as the ticket's profile, and waits a minute for Hermes to stop it", async () => {
    const { call, asked } = answering({ status: 200, body: { ok: true, path: '/h/profiles/a b' } })
    expect(await deleteBot(call, 'a b' as BotId)).toEqual({ ok: true, value: { bot: 'a b', retry: null } })
    expect(asked).toEqual([{ method: 'DELETE', path: '/api/profiles/a%20b', profile: 'a b', ms: 60_000 }])
  })

  it.each<[string, HttpAnswer | Error, { readonly kind: string; readonly message: string }]>([
    ['a Hermes that mints no registry ticket', new TicketRefused('unsupported_purpose'), CANT_DELETE.refusal],
    ["a gateway that doesn't serve the bot's profile", new TicketRefused('profile_not_served'), CANT_DELETE.refusal],
    ['a route nobody serves (404)', { status: 404, body: { detail: 'Not Found' } }, CANT_DELETE.refusal],
    ['a route that takes no DELETE (405)', { status: 405, body: { detail: 'Method Not Allowed' } }, CANT_DELETE.refusal],
    ['a 404 that is not JSON', { status: 404, body: null }, CANT_DELETE.refusal],
    ['a ticket Hermes will not delete with (403)', { status: 403, body: { detail: 'profile_scope_mismatch' } }, CANT_DELETE.refusal],
    ['a sign-in Hermes will not delete with (401)', { status: 401, body: null }, CANT_DELETE.refusal],
    ['a bot Hermes no longer has (404)', { status: 404, body: { detail: "No profile named 'editor'. See your profiles with: hermes profile list" } }, { kind: 'stale', message: 'Hermes no longer has this bot.' }],
    ['a bot --serve no longer knows', new TicketRefused('unknown_profile'), { kind: 'stale', message: 'Hermes no longer has this bot.' }],
    ['the default profile (400)', { status: 400, body: { detail: 'Cannot delete the default profile (~/.hermes).\nTo remove everything, use: hermes uninstall' } }, { kind: 'rejected', message: 'Cannot delete the default profile (~/.hermes).' }],
    ['a 400 with no reason', { status: 400, body: null }, { kind: 'rejected', message: "Hermes wouldn't delete editor." }],
    ['a delete Hermes failed part way (500)', { status: 500, body: { detail: 'a running gateway still owns this profile' } }, { kind: 'offline', message: "Hermes didn't finish deleting editor. It may be partly deleted." }],
    ['a 200 Highwing cannot read', { status: 200, body: { ok: false } }, { kind: 'offline', message: "Hermes didn't finish deleting editor. It may be partly deleted." }],
    ['no answer', new Error('The operation was aborted due to timeout'), { kind: 'offline', message: "Highwing couldn't reach Hermes, so it can't tell whether editor was deleted." }],
    ['no gateway to mint a ticket', new TicketRefused(null), { kind: 'offline', message: "Highwing couldn't reach Hermes, so it can't tell whether editor was deleted." }]
  ])('answers %s in plain words', async (_what, answer, refusal) => {
    expect(await deleteBot(answering(answer).call, 'editor' as BotId)).toEqual({ ok: false, refusal })
  })
})

describe('deleteBotsOffered', () => {
  it('asks for the profile list with the credential of the launch profile', async () => {
    const { call, asked } = answering({ status: 200, body: { profiles: [] } })
    expect(await deleteBotsOffered(call)).toBe(true)
    expect(asked).toEqual([{ method: 'GET', path: '/api/profiles', profile: null }])
  })

  it.each<[string, HttpAnswer | Error]>([
    ["the catch-all's 404", { status: 404, body: { detail: 'No such API endpoint' } }],
    ['a page that is no list', { status: 200, body: null }],
    ['a body with no profiles', { status: 200, body: { ok: true } }],
    ['a sign-in that has ended', { status: 401, body: null }],
    ['no answer', new Error('connect ECONNREFUSED')],
    ['no ticket', new TicketRefused('unsupported_purpose')]
  ])('is false for %s', async (_what, answer) => {
    expect(await deleteBotsOffered(answering(answer).call)).toBe(false)
  })
})

describe('parseBotDeleted', () => {
  const EDITOR = 'editor' as BotId
  it('reads a settled delete, and the retry command of one whose settlement is pending', () => {
    expect(parseBotDeleted({ ok: true, path: '/h/profiles/editor' }, EDITOR)).toEqual({ bot: EDITOR, retry: null })
    expect(parseBotDeleted({ ok: true, path: '/h/profiles/editor', identity_settled: false, settlement_pending: true, retry_command: 'hermes profile purge-identity editor' }, EDITOR))
      .toEqual({ bot: EDITOR, retry: 'hermes profile purge-identity editor' })
    expect(parseBotDeleted({ ok: true, retry_command: 'hermes profile purge-identity editor' }, EDITOR), 'a command with nothing pending').toEqual({ bot: EDITOR, retry: null })
    expect(parseBotDeleted({ ok: true, settlement_pending: true, retry_command: 7 }, EDITOR)).toEqual({ bot: EDITOR, retry: null })
  })

  it.each([null, [], 'ok', {}, { ok: false }, { ok: 'true' }])('reads %j as no delete', raw => {
    expect(parseBotDeleted(raw, EDITOR)).toBeNull()
  })
})
