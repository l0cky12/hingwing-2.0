import { describe, expect, it } from 'vitest'
import three from '../../../fixtures/models/three.json' with { type: 'json' }
import { botModels, createBot } from '../src/bot-admin'
import { copyIdOf, FRESH_START, type BotDraft, type BotId } from '../src/domain/bots'
import type { ModelOption } from '../src/domain/session'
import { openHermes } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Fixture } from '../src/testing/fixture'
import { Offline, RpcRefusal, type Connection } from '../src/wire/link'
import { parseCreated } from '../src/wire/parse'
import { BOUND, callsIn, ERRAND, WITH_BOTS } from './support/errand'

const CAREFUL: ModelOption = { id: 'careful-large' as ModelOption['id'], provider: 'acme', providerName: 'Acme' }
const RAE: BotDraft = { name: 'Rae', description: 'Writes the weekly report', model: CAREFUL, persona: 'You write short, plain reports for the team.' }
const WITH_MODELS: Fixture = { ...WITH_BOTS, header: { ...WITH_BOTS.header, models: three } }
const PICTURE = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7, 7]).toString('base64')}`

async function launched(fixture: Fixture) {
  const clock = manualClock()
  const script = scriptedDialer(fixture, { clock })
  const hermes = openHermes({ call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const calls = (method: string) => callsIn(script.received).filter(call => call.method === method)
  const names = () => {
    const bots = hermes.bots.get()
    return bots.state === 'listed' ? [bots.roster.featured, ...bots.roster.sections.flatMap(section => section.bots)].flatMap(bot => bot?.id ?? []) : bots.state
  }
  return { clock, hermes, calls, names, script }
}

describe('createBot through the hub', () => {
  it('sends the typed name, description, persona and model, then lists the new bot and opens it', async () => {
    const { clock, hermes, calls, names } = await launched(WITH_BOTS)
    const reads = calls('profiles.list').length
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toEqual({ ok: true, value: { bot: 'rae', warnings: [], unready: null } })
    expect(calls('profiles.create')).toEqual([{
      method: 'profiles.create',
      params: {
        name: 'Rae', description: 'Writes the weekly report', soul: 'You write short, plain reports for the team.', model: 'careful-large', provider: 'acme', share_auth: true, mirror_credentials: true
      }
    }])
    await clock.advance(0)
    expect(calls('profiles.list').length, 'the roster is asked for again').toBe(reads + 1)
    expect(names()).toContain('rae')
    expect(hermes.open.get()).toEqual({ shown: { kind: 'bot', bot: 'rae', sessionId: null }, opening: null, missing: null })
    expect(calls('session.list').filter(call => call.params?.profile === 'rae').map(call => call.params?.title), "the new bot's chat is looked up in its own profile").toContain('Bot Chat')
  })

  it('leaves out what was not typed', async () => {
    const { calls, hermes } = await launched(WITH_BOTS)
    await hermes.run({ do: 'createBot', draft: { name: ' rae ', description: '  ', model: null, persona: ' \n ' }, picture: null, start: FRESH_START })
    expect(calls('profiles.create')).toEqual([{ method: 'profiles.create', params: { name: 'rae', share_auth: true, mirror_credentials: true } }])
  })

  it("passes the persona as typed, not trimmed, because it is the bot's SOUL.md", async () => {
    const { calls, hermes } = await launched(WITH_BOTS)
    await hermes.run({ do: 'createBot', draft: { ...RAE, persona: '  Plain.\n' }, picture: null, start: FRESH_START })
    expect(calls('profiles.create')[0]?.params?.soul).toBe('  Plain.\n')
  })

  it("returns Hermes's warnings, and the bot is listed and open all the same", async () => {
    const warning = 'subscription logins not carried over (acme): the profile uses the default profile\'s.'
    const { clock, hermes, names } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, createWarnings: [warning] } })
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toEqual({ ok: true, value: { bot: 'rae', warnings: [warning], unready: null } })
    await clock.advance(0)
    expect(names()).toContain('rae')
    expect(hermes.open.get().shown).toMatchObject({ bot: 'rae' })
  })

  it('stores the picture for the new bot once Hermes made it, and lists the bot with a picture', async () => {
    const { clock, hermes, calls, script } = await launched(WITH_BOTS)
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: PICTURE, start: FRESH_START })).toEqual({ ok: true, value: { bot: 'rae', warnings: [], unready: null } })
    expect(callsIn(script.received).map(call => call.method).filter(method => method.startsWith('profiles.') && method !== 'profiles.list')).toEqual(['profiles.create', 'profiles.set_asset'])
    expect(calls('profiles.set_asset')).toEqual([{ method: 'profiles.set_asset', params: { name: 'rae', asset: 'avatar', data: PICTURE } }])
    await clock.advance(0)
    const bots = hermes.bots.get()
    expect(bots.state === 'listed' && bots.roster.sections.flatMap(section => section.bots).find(bot => bot.id === 'rae')?.picture).toBe(true)
  })

  it('makes the bot all the same when Hermes does not keep its picture, and says so in a warning', async () => {
    const { clock, hermes, names } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, assetFails: '[Errno 28] No space left on device' } })
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: PICTURE, start: FRESH_START }))
      .toEqual({ ok: true, value: { bot: 'rae', warnings: ["its picture wasn't saved. Hermes refused: [Errno 28] No space left on device"], unready: null } })
    await clock.advance(0)
    expect(names()).toContain('rae')
    expect(hermes.open.get().shown).toMatchObject({ bot: 'rae' })
  })

  it("adds the picture's warning after Hermes's own", async () => {
    const warning = 'subscription logins not carried over (acme)'
    const { hermes } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, createWarnings: [warning], assetFails: 'disk full' } })
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: PICTURE, start: FRESH_START }))
      .toEqual({ ok: true, value: { bot: 'rae', warnings: [warning, "its picture wasn't saved. Hermes refused: disk full"], unready: null } })
  })

  it('sends no picture for a bot Hermes refused to make', async () => {
    const { hermes, calls } = await launched(WITH_BOTS)
    expect(await hermes.run({ do: 'createBot', draft: { ...RAE, name: 'Research' }, picture: PICTURE, start: FRESH_START })).toMatchObject({ ok: false })
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it("refuses with Hermes's reason for the name, and opens nothing", async () => {
    const { clock, hermes, calls, names } = await launched(WITH_BOTS)
    const shown = hermes.open.get()
    const taken = await hermes.run({ do: 'createBot', draft: { ...RAE, name: 'Research' }, picture: null, start: FRESH_START })
    expect(taken).toEqual({
      ok: false,
      refusal: {
        kind: 'rejected', field: 'name',
        message: "A profile named 'research' already exists. Switch to it with `hermes profile use research`, see all profiles with `hermes profile list`, or choose a different name."
      }
    })
    await clock.advance(0)
    expect(hermes.open.get()).toEqual(shown)
    expect(names()).toHaveLength(6)
    expect(calls('profiles.create')).toHaveLength(1)
  })

  it('is unsupported on a Hermes with no profiles, and on a socket with no interactive grant', async () => {
    const refusal = { kind: 'unsupported', message: "This Hermes can't create bots from Highwing." }
    expect(await (await launched(ERRAND)).hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toEqual({ ok: false, refusal })
    expect(await (await launched(BOUND)).hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toEqual({ ok: false, refusal })
  })

  it('is offline, with nothing sent, while the link is down', async () => {
    const clock = manualClock()
    const hermes = openHermes({ call: noCall, dial: () => Promise.reject(new Error('down')), clock, client: { name: 'highwing-test', version: '0.0.0' } })
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing isn't connected to Hermes right now." } })
  })
})

describe('where a new bot starts', () => {
  const RESEARCH = 'research' as BotId

  it("copies another bot's setup with clone_from, sending only what was typed over it", async () => {
    const { hermes, calls } = await launched(WITH_BOTS)
    await hermes.run({ do: 'createBot', draft: { name: 'Rae', description: '', model: null, persona: '' }, picture: null, start: { from: 'bot', bot: RESEARCH, shareKeys: true } })
    expect(calls('profiles.create')[0]?.params).toEqual({ name: 'Rae', clone_from: 'research', share_auth: true, mirror_credentials: true })
  })

  it("keeps the main keys and logins out of the new bot when sharing is off", async () => {
    const { hermes, calls } = await launched(WITH_BOTS)
    await hermes.run({ do: 'createBot', draft: RAE, picture: null, start: { from: 'bot', bot: RESEARCH, shareKeys: false } })
    expect(calls('profiles.create')[0]?.params).toMatchObject({ clone_from: 'research', share_auth: false, mirror_credentials: false })
  })

  it('skips the bundled skills of a fresh bot only when asked', async () => {
    const { hermes, calls } = await launched(WITH_BOTS)
    await hermes.run({ do: 'createBot', draft: RAE, picture: null, start: { from: 'fresh', skills: false, shareKeys: true } })
    await hermes.run({ do: 'createBot', draft: { ...RAE, name: 'Sam' }, picture: null, start: FRESH_START })
    expect(calls('profiles.create').map(call => call.params?.no_skills)).toEqual([true, undefined])
  })
})

describe('the model check after a create', () => {
  const NO_KEY = { ok: false, provider: 'acme', model: 'careful-large', error: 'No usable credentials found for acme.' }

  it("asks Hermes about the new bot's own profile, and passes on its words when no model is ready", async () => {
    const { hermes, calls } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, runtimeCheck: NO_KEY } })
    expect(await hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START }))
      .toEqual({ ok: true, value: { bot: 'rae', warnings: [], unready: 'No usable credentials found for acme.' } })
    expect(calls('setup.runtime_check')).toEqual([{ method: 'setup.runtime_check', params: { profile: 'rae' } }])
  })

  it('says nothing for a bot with a model, or on a Hermes without the call', async () => {
    const ready = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, runtimeCheck: { ok: true } } })
    expect(await ready.hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toMatchObject({ ok: true, value: { unready: null } })
    const older = await launched(WITH_BOTS)
    expect(await older.hermes.run({ do: 'createBot', draft: RAE, picture: null, start: FRESH_START })).toMatchObject({ ok: true, value: { unready: null } })
  })
})

describe('duplicateBot through the hub', () => {
  const RESEARCH = 'research' as BotId
  const PICTURED: Fixture = { ...WITH_BOTS, header: { ...WITH_BOTS.header, pictures: { research: PICTURE } } }
  const rowOf = (hermes: Awaited<ReturnType<typeof launched>>['hermes'], id: string) => {
    const bots = hermes.bots.get()
    return bots.state === 'listed' ? bots.roster.sections.flatMap(section => section.bots).find(bot => bot.id === id) : undefined
  }

  it('copies the bot under the first free id with its setup, picture and look, then lists and opens the copy', async () => {
    const { clock, hermes, calls, script } = await launched(PICTURED)
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH })).toEqual({ ok: true, value: { bot: 'research-2', warnings: [], unready: null } })
    expect(calls('profiles.create')).toEqual([{ method: 'profiles.create', params: { name: 'research-2', clone_from: 'research' } }])
    expect(calls('profiles.set_asset')).toEqual([{ method: 'profiles.set_asset', params: { name: 'research-2', asset: 'avatar', data: PICTURE } }])
    const look = calls('profiles.configure').find(call => call.params?.name === 'research-2')?.params?.ui_meta
    expect(look).toEqual({ 'hermes-bots': { title: 'Research (copy)', color: '#ef4444', shape: 'blobatar::cloud' } })
    await clock.advance(0)
    expect(rowOf(hermes, 'research-2')).toMatchObject({ name: 'Research (copy)', picture: true, pinned: false, hidden: false })
    expect(hermes.open.get().shown).toMatchObject({ bot: 'research-2' })
    expect(callsIn(script.received).filter(call => call.method === 'profiles.set_asset' && call.params?.name === 'research')).toEqual([])
  })

  it("leaves out the source's pin and hidden state", async () => {
    const { clock, hermes } = await launched(PICTURED)
    await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'pin' })
    await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'hide' })
    await hermes.run({ do: 'duplicateBot', bot: RESEARCH })
    await clock.advance(0)
    expect(rowOf(hermes, 'research-2')).toMatchObject({ pinned: false, hidden: false })
  })

  it('counts a copy Hermes made since the roster was last read', async () => {
    const { hermes } = await launched(WITH_BOTS)
    await hermes.run({ do: 'duplicateBot', bot: RESEARCH })
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH }), 'the hub has not read its roster again yet').toMatchObject({ ok: true, value: { bot: 'research-3' } })
  })

  it("says the picture wasn't copied when Hermes lists one it then doesn't send", async () => {
    const profiles = WITH_BOTS.header.profiles as { profiles: { name: string }[] }
    const advertised = { ...profiles, profiles: profiles.profiles.map(row => (row.name === 'research' ? { ...row, has_avatar: true } : row)) }
    const { hermes, calls } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, profiles: advertised } })
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH }))
      .toEqual({ ok: true, value: { bot: 'research-2', warnings: ["its picture wasn't copied. Hermes sent no picture for it."], unready: null } })
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it('takes the next free id once the first is taken', async () => {
    const { clock, hermes } = await launched(WITH_BOTS)
    await hermes.run({ do: 'duplicateBot', bot: RESEARCH })
    await clock.advance(0)
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH })).toMatchObject({ ok: true, value: { bot: 'research-3' } })
  })

  it("makes the copy all the same when Hermes doesn't keep its picture, and says so", async () => {
    const { hermes } = await launched({ ...PICTURED, header: { ...PICTURED.header, assetFails: 'disk full' } })
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH }))
      .toEqual({ ok: true, value: { bot: 'research-2', warnings: ["its picture wasn't copied. Hermes refused: disk full"], unready: null } })
  })

  it('sends no picture for a bot that has none', async () => {
    const { hermes, calls } = await launched(WITH_BOTS)
    await hermes.run({ do: 'duplicateBot', bot: RESEARCH })
    expect(calls('profiles.get_asset')).toEqual([])
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it("checks the copy's model too", async () => {
    const { hermes } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, runtimeCheck: { ok: false, error: 'No usable credentials found for acme.' } } })
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH })).toMatchObject({ ok: true, value: { unready: 'No usable credentials found for acme.' } })
  })

  it("passes on Hermes's refusal of the copy, and makes nothing", async () => {
    const { hermes, calls } = await launched(BOUND)
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH })).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't create bots from Highwing." } })
    expect(calls('profiles.configure')).toEqual([])
  })

  it('refuses a bot Hermes no longer lists, with nothing sent', async () => {
    const { hermes, calls } = await launched(WITH_BOTS)
    expect(await hermes.run({ do: 'duplicateBot', bot: 'gone' as BotId })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer has this bot.' } })
    expect(calls('profiles.create')).toEqual([])
  })

  it('is offline while the link is down', async () => {
    const clock = manualClock()
    const hermes = openHermes({ call: noCall, dial: () => Promise.reject(new Error('down')), clock, client: { name: 'highwing-test', version: '0.0.0' } })
    expect(await hermes.run({ do: 'duplicateBot', bot: RESEARCH })).toMatchObject({ ok: false })
  })
})

describe('copyIdOf', () => {
  it('takes the first free number', () => {
    expect(copyIdOf('ada' as BotId, new Set(['ada']))).toBe('ada-2')
    expect(copyIdOf('ada' as BotId, new Set(['ada', 'ada-2', 'ada-4']))).toBe('ada-3')
  })

  it('cuts a long id, never the number, so the copy stays within 64 characters', () => {
    const long = 'a'.repeat(64) as BotId
    expect(copyIdOf(long, new Set([long]))).toBe(`${'a'.repeat(62)}-2`)
  })
})

describe('botModels through the hub', () => {
  it("lists the socket's own profile's models with no session, and a bot's with its profile", async () => {
    const { hermes, calls } = await launched(WITH_MODELS)
    const own = await hermes.run({ do: 'botModels', bot: null })
    expect(own.ok && own.value.options.map(option => `${option.providerName} ${option.id}`)).toEqual(['Acme fast-small', 'Acme careful-large', 'Local local-7b'])
    await hermes.run({ do: 'botModels', bot: 'research' as BotId })
    expect(calls('model.options')).toEqual([
      { method: 'model.options', params: { explicit_only: true } },
      { method: 'model.options', params: { explicit_only: true, profile: 'research' } }
    ])
  })

  it('is refused as unsupported by a Hermes that does not list models', async () => {
    const { hermes } = await launched(WITH_BOTS)
    expect(await hermes.run({ do: 'botModels', bot: null })).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes doesn't support that." } })
  })
})

describe('createBot refusals', () => {
  const failing = (error: Error) => ({ call: () => Promise.reject(error), as: () => { throw new Error('not routed') } }) as unknown as Pick<Connection, 'call' | 'as'>
  const refusing = (code: number, message: string) => failing(new RpcRefusal(code, null, message))

  it.each([
    [4061, 'name required', { kind: 'rejected', message: 'name required', field: 'name' }],
    [4062, 'Some reason.', { kind: 'rejected', message: 'Some reason.', field: 'name' }],
    [5062, 'disk full', { kind: 'rejected', message: 'Hermes may not have finished making the bot: disk full' }],
    [-32601, 'unknown method: profiles.create', { kind: 'unsupported', message: "This Hermes can't create bots from Highwing." }],
    [4001, 'invalid_params', { kind: 'rejected', message: 'Hermes refused: invalid_params' }]
  ])('maps code %i', async (code, message, refusal) => {
    expect(await createBot(refusing(code, message), RAE, null)).toEqual({ ok: false, refusal })
  })

  it('maps a dropped socket to the offline refusal', async () => {
    expect(await createBot(failing(new Offline('gone')), RAE, null)).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
    expect(await botModels(failing(new Offline('gone')), null)).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
  })
})

describe('parseCreated', () => {
  const reply = (more: object) => ({ ok: true, name: 'Rae', path: '/h/profiles/rae', mirrored: {}, ...more })

  it('names the bot by the last segment of the path, whichever way it is split', () => {
    expect(parseCreated(reply({ path: '/h/profiles/rae/' })).bot).toBe('rae')
    expect(parseCreated(reply({ path: 'C:\\Users\\me\\.hermes\\profiles\\rae' })).bot).toBe('rae')
  })

  it('falls back to the canonical form of the name when the path says nothing', () => {
    expect(parseCreated(reply({ path: '' })).bot).toBe('rae')
    expect(parseCreated(reply({ path: undefined, name: ' RAE ' })).bot).toBe('rae')
  })

  it('keeps only the warnings that hold words', () => {
    expect(parseCreated(reply({ warnings: ['A.', '', '  ', 7, null, ' B. '] })).warnings).toEqual(['A.', 'B.'])
    expect(parseCreated(reply({ warnings: undefined })).warnings).toEqual([])
  })
})
