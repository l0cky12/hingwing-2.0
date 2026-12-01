import { describe, expect, it } from 'vitest'
import { fileBot, markBot } from '../src/bot-admin'
import { botsIn, type BotId, type BotMark, type BotOrder, type Bots } from '../src/domain/bots'
import { openHermes } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Fixture } from '../src/testing/fixture'
import { METHOD_NOT_FOUND, Offline, RpcRefusal, type Connection } from '../src/wire/link'
import { BOUND, callsIn, ERRAND, WITH_BOTS } from './support/errand'

const RESEARCH = 'research' as BotId

function answering(replies: { readonly [method: string]: readonly unknown[] }) {
  const sent: { method: string; params: unknown }[] = []
  const used: Record<string, number> = {}
  const conn = {
    call: async (method: string, params: unknown) => {
      sent.push({ method, params })
      const list = replies[method] ?? []
      const at = Math.min(used[method] ?? 0, list.length - 1)
      used[method] = (used[method] ?? 0) + 1
      const reply = list[at]
      if (reply instanceof Error) throw reply
      return reply
    },
    as: () => { throw new Error('not routed') }
  } as unknown as Pick<Connection, 'call' | 'as'>
  const configured = () => sent.filter(call => call.method === 'profiles.configure').map(call => call.params)
  return { conn, sent, configured }
}

const listing = (meta: object, revision: number | null = 4) => ({
  profiles: [{ name: 'research', path: '/h/profiles/research', ...(revision === null ? {} : { ui_meta_revisions: { 'hermes-bots': revision } }), ui_meta: { 'hermes-bots': { title: 'Researcher', ...meta } } }]
})
const SAVED = { ok: true, applied: { ui_meta: true } }
const CLASHED = { ok: false, applied: { ui_meta: false, ui_meta_conflicts: { 'hermes-bots': { expected: 4, actual: 5 } } } }

describe('marking a bot', () => {
  it.each<[BotMark, object]>([
    ['pin', { pinned: true }],
    ['unpin', { pinned: false }],
    ['hide', { hidden: true }],
    ['show', { hidden: false }]
  ])('%s writes its one flag onto the record as Hermes holds it, at the revision it was read at', async (mark, flag) => {
    const { conn, configured } = answering({ 'profiles.list': [listing({ sectionName: 'Work', pinned: true, hidden: true })], 'profiles.configure': [SAVED] })
    expect(await markBot(conn, RESEARCH, mark)).toEqual({ ok: true, value: undefined })
    expect(configured()).toEqual([{
      name: 'research',
      ui_meta: { 'hermes-bots': { title: 'Researcher', sectionName: 'Work', pinned: true, hidden: true, ...flag } },
      ui_meta_expected_revisions: { 'hermes-bots': 4 }
    }])
  })

  it('writes the value even when Hermes already holds it, so a double click lands in the same place', async () => {
    const { conn, configured } = answering({ 'profiles.list': [listing({ pinned: true })], 'profiles.configure': [SAVED] })
    expect(await markBot(conn, RESEARCH, 'pin')).toEqual({ ok: true, value: undefined })
    expect(configured()).toMatchObject([{ ui_meta: { 'hermes-bots': { pinned: true } } }])
  })

  it('leaves out the chat pointer Hermes drops, and sends no revision to a Hermes that keeps none', async () => {
    const { conn, configured } = answering({ 'profiles.list': [listing({ chat: 'stale-pointer' }, null)], 'profiles.configure': [SAVED] })
    await markBot(conn, RESEARCH, 'hide')
    expect(configured()).toEqual([{ name: 'research', ui_meta: { 'hermes-bots': { title: 'Researcher', hidden: true } } }])
  })

  it('reads again after a clash and writes onto the fresh record, keeping what the other client wrote', async () => {
    const { conn, configured } = answering({
      'profiles.list': [listing({ sectionName: 'Work' }, 4), listing({ sectionName: 'Elsewhere' }, 5)],
      'profiles.configure': [CLASHED, SAVED]
    })
    expect(await markBot(conn, RESEARCH, 'pin')).toEqual({ ok: true, value: undefined })
    expect(configured()).toEqual([
      { name: 'research', ui_meta: { 'hermes-bots': { title: 'Researcher', sectionName: 'Work', pinned: true } }, ui_meta_expected_revisions: { 'hermes-bots': 4 } },
      { name: 'research', ui_meta: { 'hermes-bots': { title: 'Researcher', sectionName: 'Elsewhere', pinned: true } }, ui_meta_expected_revisions: { 'hermes-bots': 5 } }
    ])
  })

  it('gives up after three clashes in a row, naming the action and the bot as Hermes last named it', async () => {
    const { conn, configured } = answering({
      'profiles.list': [listing({}), listing({}), listing({ title: 'Robin' })],
      'profiles.configure': [CLASHED]
    })
    expect(await markBot(conn, RESEARCH, 'pin')).toEqual({ ok: false, refusal: { kind: 'conflict', message: "Hermes didn't pin Robin. Try again." } })
    expect(configured()).toHaveLength(3)
  })

  it.each<[BotMark, string]>([
    ['pin', "Hermes didn't pin Researcher. Try again."],
    ['unpin', "Hermes didn't unpin Researcher. Try again."],
    ['hide', "Hermes didn't hide Researcher. Try again."],
    ['show', "Hermes didn't show Researcher. Try again."]
  ])('refuses %s when Hermes could not write the record', async (mark, message) => {
    const { conn } = answering({ 'profiles.list': [listing({})], 'profiles.configure': [{ ok: false, applied: { ui_meta: false } }] })
    expect(await markBot(conn, RESEARCH, mark)).toEqual({ ok: false, refusal: { kind: 'rejected', message } })
  })

  it('says this Hermes cannot change bots when it reports nothing it applied, or has no profiles.configure', async () => {
    const CANT = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't change bots from Highwing." } }
    const silent = answering({ 'profiles.list': [listing({})], 'profiles.configure': [{ ok: true }] })
    expect(await markBot(silent.conn, RESEARCH, 'hide')).toEqual(CANT)
    expect(silent.configured(), 'an old Hermes is not asked again').toHaveLength(1)
    const missing = answering({ 'profiles.list': [listing({})], 'profiles.configure': [new RpcRefusal(METHOD_NOT_FOUND, null, 'Method not found')] })
    expect(await markBot(missing.conn, RESEARCH, 'hide')).toEqual(CANT)
  })

  it('says Hermes no longer has the bot when the read misses it, sending no write', async () => {
    const GONE = { ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer has this bot.' } }
    const missed = answering({ 'profiles.list': [{ profiles: [] }] })
    expect(await markBot(missed.conn, RESEARCH, 'pin')).toEqual(GONE)
    expect(missed.configured()).toEqual([])
  })

  it('says Hermes no longer has the bot when a 4064 write is followed by a read that misses it', async () => {
    const { conn } = answering({ 'profiles.list': [listing({}), { profiles: [] }], 'profiles.configure': [new RpcRefusal(4064, null, "profile 'research' not found")] })
    expect(await markBot(conn, RESEARCH, 'pin')).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer has this bot.' } })
  })

  it("gives Hermes's own words for a 4064 while the bot is still listed, as when its config is unavailable", async () => {
    const { conn } = answering({ 'profiles.list': [listing({}), listing({})], 'profiles.configure': [new RpcRefusal(4064, null, 'config backend unavailable')] })
    expect(await markBot(conn, RESEARCH, 'pin')).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes refused: config backend unavailable' } })
  })

  it("says Highwing isn't connected when the link is down", async () => {
    const { conn } = answering({ 'profiles.list': [new Offline('down')] })
    expect(await markBot(conn, RESEARCH, 'pin')).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing isn't connected to Hermes right now." } })
  })
})

describe('filing a bot', () => {
  it("writes the section's id and name together onto the record as Hermes holds it", async () => {
    const { conn, configured } = answering({ 'profiles.list': [listing({ pinned: true, sectionId: 'sec-old', sectionName: 'Old' })], 'profiles.configure': [SAVED] })
    expect(await fileBot(conn, RESEARCH, { id: 'sec-w', name: 'Work' })).toEqual({ ok: true, value: undefined })
    expect(configured()).toEqual([{
      name: 'research', ui_meta: { 'hermes-bots': { title: 'Researcher', pinned: true, sectionId: 'sec-w', sectionName: 'Work' } }, ui_meta_expected_revisions: { 'hermes-bots': 4 }
    }])
  })

  it('writes two nulls for no section, as Hermes desktop does', async () => {
    const { conn, configured } = answering({ 'profiles.list': [listing({ sectionId: 'sec-w', sectionName: 'Work' })], 'profiles.configure': [SAVED] })
    await fileBot(conn, RESEARCH, null)
    expect(configured()).toMatchObject([{ ui_meta: { 'hermes-bots': { title: 'Researcher', sectionId: null, sectionName: null } } }])
  })

  it('reads again after a clash and files onto the fresh record, as a pin does', async () => {
    const { conn, configured } = answering({ 'profiles.list': [listing({}, 4), listing({ title: 'Robin' }, 5)], 'profiles.configure': [CLASHED, SAVED] })
    expect(await fileBot(conn, RESEARCH, { id: 'sec-w', name: 'Work' })).toEqual({ ok: true, value: undefined })
    expect(configured()[1]).toEqual({ name: 'research', ui_meta: { 'hermes-bots': { title: 'Robin', sectionId: 'sec-w', sectionName: 'Work' } }, ui_meta_expected_revisions: { 'hermes-bots': 5 } })
  })

  it("names the bot when Hermes could not write the record, and gives Hermes's own words for a refusal", async () => {
    const unsaved = answering({ 'profiles.list': [listing({})], 'profiles.configure': [{ ok: false, applied: { ui_meta: false } }] })
    expect(await fileBot(unsaved.conn, RESEARCH, null)).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes didn't file Researcher. Try again." } })
    const refusing = answering({ 'profiles.list': [listing({})], 'profiles.configure': [new RpcRefusal(5064, null, 'profile.yaml is read-only')] })
    expect(await fileBot(refusing.conn, RESEARCH, null)).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes refused: profile.yaml is read-only' } })
  })
})

describe('markBot through the hub', () => {
  async function launched(fixture: Fixture) {
    const clock = manualClock()
    const script = scriptedDialer(fixture, { clock })
    const hermes = openHermes({ call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' } })
    await clock.advance(0)
    const calls = (method: string) => callsIn(script.received).filter(call => call.method === method)
    return { clock, hermes, calls }
  }
  const flagsOf = (bots: Bots, bot: BotId) => {
    const held = bots.state === 'listed' ? botsIn(bots.roster).find(each => each.id === bot) : undefined
    return held && { pinned: held.pinned, hidden: held.hidden }
  }
  const editionOf = (bots: Bots) => (bots.state === 'listed' ? bots.edition : -1)

  it('answers an edition the roster already holds the flag in, and Hermes keeps it on the next read', async () => {
    const { clock, hermes, calls } = await launched(WITH_BOTS)
    const rosterReads = () => calls('profiles.list').filter(call => (call.params as { include_sessions?: boolean }).include_sessions === true).length
    const reads = rosterReads()
    const pinned = await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'pin' })
    if (!pinned.ok) throw new Error(pinned.refusal.message)
    expect(editionOf(hermes.bots.get())).toBeGreaterThanOrEqual(pinned.value.edition)
    expect(flagsOf(hermes.bots.get(), RESEARCH)).toEqual({ pinned: true, hidden: false })
    await clock.advance(0)
    expect(rosterReads(), 'the roster is read again').toBe(reads + 1)
    expect(flagsOf(hermes.bots.get(), RESEARCH)).toEqual({ pinned: true, hidden: false })
  })

  it('hides and shows a bot again, leaving its pin as it was', async () => {
    const { clock, hermes } = await launched(WITH_BOTS)
    await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'pin' })
    await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'hide' })
    await clock.advance(0)
    expect(flagsOf(hermes.bots.get(), RESEARCH)).toEqual({ pinned: true, hidden: true })
    await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'show' })
    await clock.advance(0)
    expect(flagsOf(hermes.bots.get(), RESEARCH)).toEqual({ pinned: true, hidden: false })
  })

  it('refuses after another client wins three writes in a row, and reads the roster again', async () => {
    const { clock, hermes, calls } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, configureClash: { title: 'Robin', times: 3 } } })
    expect(await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'pin' })).toEqual({ ok: false, refusal: { kind: 'conflict', message: "Hermes didn't pin Robin. Try again." } })
    expect(calls('profiles.configure')).toHaveLength(3)
    await clock.advance(0)
    expect(flagsOf(hermes.bots.get(), RESEARCH)).toEqual({ pinned: false, hidden: false })
    expect(botsIn((hermes.bots.get() as Extract<Bots, { state: 'listed' }>).roster).find(bot => bot.id === RESEARCH)?.name).toBe('Robin')
  })

  it('saves on the second try when another client won the first', async () => {
    const { hermes, calls } = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, configureClash: 'Robin' } })
    expect(await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'hide' })).toMatchObject({ ok: true })
    expect(calls('profiles.configure')).toHaveLength(2)
    expect(flagsOf(hermes.bots.get(), RESEARCH)).toEqual({ pinned: false, hidden: true })
  })

  it('says this Hermes cannot change bots when it has no profiles, or the socket reaches one profile', async () => {
    for (const fixture of [ERRAND, BOUND]) {
      const { hermes } = await launched(fixture)
      expect(await hermes.run({ do: 'markBot', bot: RESEARCH, mark: 'pin' })).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't change bots from Highwing." } })
    }
  })

  it('reads the roster again when asked to refresh', async () => {
    const { clock, hermes, calls } = await launched(WITH_BOTS)
    const reads = calls('profiles.list').length
    expect(await hermes.run({ do: 'refreshBots' })).toEqual({ ok: true, value: undefined })
    await clock.advance(0)
    expect(calls('profiles.list')).toHaveLength(reads + 1)
  })
})

describe('sections and order through the hub', () => {
  const [EGGBOT, TIMOTHY, HIGHWING] = ['dr-eggbot', 'timothy', 'highwing'] as [BotId, BotId, BotId]
  const SECTION = { sectionId: 'sec-mh2k9x1a-4f8qz', sectionName: 'New section' }
  async function launched(fixture: Fixture, kept?: BotOrder) {
    const clock = manualClock()
    const script = scriptedDialer(fixture, { clock })
    const orders: BotOrder[] = []
    const hermes = openHermes({
      call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' },
      ...(kept === undefined ? {} : { order: { kept, keep: (order: BotOrder) => { orders.push(order) } } })
    })
    await clock.advance(0)
    const written = () => callsIn(script.received).filter(call => call.method === 'profiles.configure')
      .map(call => call.params as { name: string; ui_meta: { 'hermes-bots': { sectionId?: string | null; sectionName?: string | null } } })
      .map(params => [params.name, params.ui_meta['hermes-bots'].sectionId, params.ui_meta['hermes-bots'].sectionName])
    const drawn = () => {
      const bots = hermes.bots.get()
      return bots.state === 'listed' ? bots.roster.sections.map(section => [section.name, section.bots.map(bot => bot.id)]) : null
    }
    const landed = async (command: Parameters<typeof hermes.run>[0]) => {
      const outcome = await hermes.run(command)
      if (!outcome.ok) throw new Error(outcome.refusal.message)
      const bots = hermes.bots.get()
      expect(bots.state === 'listed' && bots.edition, 'the roster already holds the change').toBeGreaterThanOrEqual((outcome.value as { edition: number }).edition)
      const now = drawn()
      await clock.advance(0)
      expect(drawn(), "Hermes's next read agrees").toEqual(now)
    }
    return { clock, hermes, orders, written, drawn, landed }
  }

  it("files a bot under a section another client made with that section's own id", async () => {
    const { landed, written, drawn } = await launched(WITH_BOTS)
    await landed({ do: 'fileBot', bot: RESEARCH, section: 'New section' })
    expect(written()).toEqual([['research', SECTION.sectionId, SECTION.sectionName]])
    expect(drawn()).toEqual([['New section', [EGGBOT, RESEARCH]], [null, [TIMOTHY, 'hermes-dev', HIGHWING]]])
  })

  it('mints an id for a section no bot is in yet, and reuses it for the next bot filed there', async () => {
    const { landed, written, drawn } = await launched(WITH_BOTS)
    await landed({ do: 'fileBot', bot: HIGHWING, section: 'Work' })
    await landed({ do: 'fileBot', bot: TIMOTHY, section: 'Work' })
    const [[, minted], [, reused]] = written() as [[string, string], [string, string]]
    expect(minted).toMatch(/^sec-[a-z0-9]+-[a-z0-9]+$/)
    expect(minted).not.toBe(SECTION.sectionId)
    expect(reused).toBe(minted)
    expect(drawn()).toEqual([['New section', [EGGBOT]], ['Work', [TIMOTHY, HIGHWING]], [null, [RESEARCH, 'hermes-dev']]])
  })

  it('takes a bot out of its section, and the section goes with its last bot', async () => {
    const { landed, written, drawn } = await launched(WITH_BOTS)
    await landed({ do: 'fileBot', bot: EGGBOT, section: null })
    expect(written()).toEqual([['dr-eggbot', null, null]])
    expect(drawn()).toEqual([[null, [EGGBOT, RESEARCH, TIMOTHY, 'hermes-dev', HIGHWING]]])
  })

  it('renames a section by refiling every bot in it under its id, and keeps its place in the order', async () => {
    const { landed, written, drawn, orders } = await launched(WITH_BOTS, { sections: ['Work', 'New section'], bots: [] })
    await landed({ do: 'fileBot', bot: RESEARCH, section: 'New section' })
    await landed({ do: 'fileBot', bot: HIGHWING, section: 'Work' })
    await landed({ do: 'refileSection', section: 'New section', name: 'Home' })
    expect(written().slice(2)).toEqual([['dr-eggbot', SECTION.sectionId, 'Home'], ['research', SECTION.sectionId, 'Home']])
    expect(drawn()).toEqual([['Work', [HIGHWING]], ['Home', [EGGBOT, RESEARCH]], [null, [TIMOTHY, 'hermes-dev']]])
    expect(orders).toEqual([{ sections: ['Work', 'Home'], bots: [] }])
  })

  it('renames a section onto another by filing its bots under that section, which keeps its id and its place', async () => {
    const { landed, written, drawn, orders } = await launched(WITH_BOTS, { sections: ['Work', 'New section'], bots: [] })
    await landed({ do: 'fileBot', bot: HIGHWING, section: 'Work' })
    await landed({ do: 'fileBot', bot: TIMOTHY, section: 'Work' })
    await landed({ do: 'refileSection', section: 'Work', name: 'New section' })
    expect(written().slice(2)).toEqual([['timothy', SECTION.sectionId, 'New section'], ['highwing', SECTION.sectionId, 'New section']])
    expect(drawn()).toEqual([['New section', [EGGBOT, TIMOTHY, HIGHWING]], [null, [RESEARCH, 'hermes-dev']]])
    expect(orders).toEqual([{ sections: ['New section'], bots: [] }])
  })

  it('deletes a section by filing its bots under none, forgets its place, and refuses a section no bot is in', async () => {
    const { hermes, landed, written, drawn, orders } = await launched(WITH_BOTS, { sections: ['New section'], bots: [] })
    await landed({ do: 'fileBot', bot: RESEARCH, section: 'New section' })
    await landed({ do: 'refileSection', section: 'New section', name: null })
    expect(written().slice(1)).toEqual([['dr-eggbot', null, null], ['research', null, null]])
    expect(drawn()).toEqual([[null, [EGGBOT, RESEARCH, TIMOTHY, 'hermes-dev', HIGHWING]]])
    expect(orders).toEqual([{ sections: [], bots: [] }])
    expect(await hermes.run({ do: 'refileSection', section: 'New section', name: 'Home' })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'No bot is in that section now.' } })
  })

  it('files on the second try when another client wrote first, and refuses in words that name the bot after three', async () => {
    const once = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, configureClash: 'Robin' } })
    await once.landed({ do: 'fileBot', bot: RESEARCH, section: 'New section' })
    expect(once.written()).toHaveLength(2)
    const thrice = await launched({ ...WITH_BOTS, header: { ...WITH_BOTS.header, configureClash: { title: 'Robin', times: 3 } } })
    expect(await thrice.hermes.run({ do: 'fileBot', bot: RESEARCH, section: 'New section' })).toEqual({ ok: false, refusal: { kind: 'conflict', message: "Hermes didn't file Robin. Try again." } })
    await thrice.clock.advance(0)
    expect(thrice.drawn()?.[0]).toEqual(['New section', [EGGBOT]])
  })

  it('draws the order it was launched with, and keeps each move without asking Hermes', async () => {
    const { hermes, landed, drawn, orders, written } = await launched(WITH_BOTS, { sections: [], bots: [HIGHWING] })
    expect(drawn()).toEqual([['New section', [EGGBOT]], [null, [HIGHWING, RESEARCH, TIMOTHY, 'hermes-dev']]])
    await landed({ do: 'placeBot', bot: TIMOTHY, beside: HIGHWING, side: 'before' })
    expect(drawn()?.[1]).toEqual([null, [TIMOTHY, HIGHWING, RESEARCH, 'hermes-dev']])
    expect(orders).toEqual([{ sections: [], bots: [EGGBOT, TIMOTHY, HIGHWING, RESEARCH, 'hermes-dev'] }])
    await landed({ do: 'fileBot', bot: HIGHWING, section: 'Work' })
    await landed({ do: 'placeSection', section: 'Work', beside: 'New section', side: 'before' })
    expect(drawn()?.map(([name]) => name)).toEqual(['Work', 'New section', null])
    expect(orders.at(-1)?.sections).toEqual(['Work', 'New section'])
    expect(written(), 'only the filing wrote to Hermes').toHaveLength(1)
    expect(await hermes.run({ do: 'placeBot', bot: TIMOTHY, beside: 'gone' as BotId, side: 'after' })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer lists that bot or section.' } })
  })

})
