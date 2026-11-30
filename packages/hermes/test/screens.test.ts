import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import { controlOf, newerLease, type Lease } from '../src/domain/screen'
import { openHermes } from '../src/hub'
import { screenDesk, THUMBNAIL_MS } from '../src/screens'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Display, type Fixture } from '../src/testing/fixture'
import type { RequestId } from '../src/domain/session'
import { parseEvent, parseObserved, parseScreenFacts, parseServerRequest, parseThumbnail } from '../src/wire/parse'
import { BOUND, callsIn, WITH_BOTS } from './support/errand'

const FRAME = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]).toString('base64')}`
const DEFAULT = 'default' as BotId
const RESEARCH = 'research' as BotId
const agent = (epoch: number): Lease => ({ holder: 'agent', viewerHash: null, epoch })
const human = (epoch: number, viewerHash: string): Lease => ({ holder: 'human', viewerHash, epoch })
const OFF = { state: 'off', setup: { needs: 'start' }, failed: null, log: [] }

describe('the lease', () => {
  it('keeps the lease with the higher epoch, so a reply an event overtook changes nothing', () => {
    expect(newerLease(null, agent(3))).toEqual(agent(3))
    expect(newerLease(human(4, 'abc'), agent(3)), 'an older reply').toEqual(human(4, 'abc'))
    expect(newerLease(human(4, 'abc'), agent(5)), 'a newer event').toEqual(agent(5))
    expect(newerLease(agent(4), human(4, 'abc')), 'the same epoch takes the newest word').toEqual(human(4, 'abc'))
  })

  it('names the agent, this Highwing by the hash of any viewer id it was minted, or someone else', () => {
    const mine = new Set(['abc', 'old'])
    expect(controlOf(agent(1), mine)).toBe('agent')
    expect(controlOf(human(2, 'abc'), mine)).toBe('you')
    expect(controlOf(human(2, 'old'), mine), 'a lease taken on a connection since dropped').toBe('you')
    expect(controlOf(human(2, 'def'), mine)).toBe('someone')
    expect(controlOf(human(2, 'abc'), new Set()), 'before Hermes minted this Highwing a viewer id, no person is this Highwing').toBe('someone')
  })
})

describe('the screen events', () => {
  const lease = { holder: 'human', viewer_id: null, viewer_hash: 'abc', since: 1, epoch: 7 }
  it("reads a lease move and a start or stop for every client, by the profile's home", () => {
    expect(parseEvent({ type: 'display.lease', payload: { profile_key: '/home/u/.hermes', lease } }))
      .toEqual({ scope: 'display', key: '/home/u/.hermes', running: null, setup: null, lease: human(7, 'abc') })
    expect(parseEvent({ type: 'display.status', payload: { profile: 'default', supported: true, installed: true, missing: [], running: false, geometry: '1x1', lease, profile_key: '/k' } }))
      .toEqual({ scope: 'display', key: '/k', running: false, setup: { needs: 'start' }, lease: human(7, 'abc') })
  })

  it('counts a frame it cannot use as unrouted', () => {
    expect(parseEvent({ type: 'display.lease', payload: { profile_key: '/k', lease: { holder: 'robot', epoch: 1 } } }).scope).toBe('unrouted')
    expect(parseEvent({ type: 'display.status', payload: { profile_key: '/k' } }).scope).toBe('unrouted')
  })

  it('reads what a stopped screen needs: a start, an install, or something Highwing cannot give it', () => {
    const status = (more: object) => parseScreenFacts({ profile: 'default', supported: true, installed: true, missing: [], running: false, geometry: '1x1', lease, profile_key: '/k', ...more })?.setup
    expect(status({ install_command: null, blocker: null }), 'as the real Hermes answers with its screen off').toEqual({ needs: 'start' })
    expect(status({ installed: false, missing: ['Xvnc'], install_command: 'sudo apt-get install -y tigervnc-standalone-server' })).toEqual({ needs: 'install', command: 'sudo apt-get install -y tigervnc-standalone-server' })
    expect(status({ installed: false, missing: ['Xvnc'], install_command: null }), 'no package manager').toEqual({ needs: 'packages' })
    expect(status({ supported: false, installed: false, missing: ['Xvnc'] })).toEqual({ needs: 'host' })
    expect(status({ blocker: 'Only 512 MB of memory is free.' })).toEqual({ needs: 'blocked', why: 'Only 512 MB of memory is free.' })
  })

  it("reads an install's lines and its end, and the sudo request that names no session", () => {
    expect(parseEvent({ type: 'display.install.log', payload: { profile_key: '/k', line: '\u001b[1mSetting up xfwm4\u001b[0m' } })).toEqual({ scope: 'install', key: '/k', step: { line: 'Setting up xfwm4' } })
    const status = { profile: 'default', supported: true, installed: true, missing: [], running: false, geometry: '1x1', lease, profile_key: '/k' }
    expect(parseEvent({ type: 'display.install.done', payload: { profile_key: '/k', code: 0, status } }))
      .toEqual({ scope: 'install', key: '/k', step: { code: 0, facts: { key: '/k', running: false, setup: { needs: 'start' }, lease: human(7, 'abc') } } })
    expect(parseEvent({ type: 'display.install.done', payload: { profile_key: '/k', code: 0 } }).scope).toBe('unrouted')
    expect(parseServerRequest({ id: 'srq-1', method: 'display.install.sudo', params: { session_id: '', profile_key: '/k' } })).toEqual({ kind: 'screen', requestId: 'srq-1', key: '/k' })
    expect(parseServerRequest({ id: 'srq-1', method: 'display.install.sudo', params: { session_id: '' } }).kind).toBe('unusable')
  })

  it('takes an image frame and nothing else', () => {
    expect(parseThumbnail({ data_url: FRAME })).toBe(FRAME)
    expect(parseThumbnail({ data_url: null, suppressed: 'human_has_control' })).toBeNull()
    expect(parseThumbnail({ data_url: 'data:text/html;base64,PGI+' })).toBeNull()
    expect(parseThumbnail({ data_url: 'https://example.com/a.jpg' })).toBeNull()
  })
})

async function launched(display: Display | undefined, fixture: Fixture = WITH_BOTS) {
  const clock = manualClock()
  const script = scriptedDialer({ ...fixture, header: { ...fixture.header, ...(display === undefined ? {} : { display }) } }, { clock })
  const hermes = openHermes({ call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const run: typeof hermes.run = async command => {
    const answer = hermes.run(command)
    await clock.advance(0)
    return answer
  }
  return { hermes, clock, run, received: () => script.received, calls: (method: string) => callsIn(script.received).filter(call => call.method === method) }
}

describe("the open chat's screen", () => {
  it('says this Hermes cannot show its screen when it has no display methods, or reaches them through no socket of Highwing', async () => {
    expect((await launched(undefined)).hermes.screen.get()).toEqual({ bot: 'default', screen: { state: 'unavailable' } })
    expect((await launched({ default: { running: true, thumbnail: FRAME } }, BOUND)).hermes.screen.get()?.screen).toEqual({ state: 'unavailable' })
  })

  it('is off while the agent uses no screen, and asks for no frame', async () => {
    const { hermes, clock, calls } = await launched({})
    await clock.advance(THUMBNAIL_MS * 3)
    expect(hermes.screen.get()).toEqual({ bot: 'default', screen: OFF })
    expect(calls('display.thumbnail')).toEqual([])
  })

  it("shows the agent's screen with its latest frame, asked for again every 2 s", async () => {
    const { hermes, clock, calls } = await launched({ default: { running: true, thumbnail: FRAME } })
    expect(hermes.screen.get()).toEqual({ bot: 'default', screen: { state: 'on', control: 'agent', thumbnail: FRAME } })
    const asked = calls('display.thumbnail').length
    await clock.advance(THUMBNAIL_MS)
    expect(calls('display.thumbnail').length).toBe(asked + 1)
  })

  it('takes control and hands it back, each a visible change, with the viewer id Hermes minted for this connection', async () => {
    const { hermes, run, calls } = await launched({ default: { running: true, thumbnail: FRAME } })
    expect(await run({ do: 'takeControl', bot: DEFAULT })).toEqual({ ok: true, value: undefined })
    expect(hermes.screen.get()?.screen, 'no frame while a person has control').toEqual({ state: 'on', control: 'you', thumbnail: null })
    const [minted] = calls('display.observe')
    expect(minted?.params).toEqual({ profile: 'default' })
    expect(calls('display.lease.acquire').map(call => call.params)).toEqual([{ profile: 'default', viewer_id: 'viewer-1', reason: 'Highwing' }])

    expect(await run({ do: 'handBack', bot: DEFAULT })).toEqual({ ok: true, value: undefined })
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'on', control: 'agent' })
    expect(calls('display.lease.release').map(call => call.params)).toEqual([{ profile: 'default', viewer_id: 'viewer-1', force: true }])
  })

  it('refuses to hand back control it never took', async () => {
    const { run, calls } = await launched({ default: { running: true } })
    expect(await run({ do: 'handBack', bot: DEFAULT })).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Highwing doesn't have control of this screen." } })
    expect(calls('display.lease.release')).toEqual([])
  })

  it('follows the open chat to another bot, whose screen is asked for once', async () => {
    const { hermes, run, calls } = await launched({ research: { running: true, thumbnail: FRAME } })
    expect(hermes.screen.get()?.screen).toEqual(OFF)
    await run({ do: 'open', ref: { kind: 'bot', bot: RESEARCH } })
    expect(hermes.screen.get()).toEqual({ bot: 'research', screen: { state: 'on', control: 'agent', thumbnail: FRAME } })
    await run({ do: 'open', ref: { kind: 'bot', bot: DEFAULT } })
    await run({ do: 'open', ref: { kind: 'bot', bot: RESEARCH } })
    expect(calls('display.status').map(call => call.params)).toEqual([{ profile: 'default' }, { profile: 'research' }])
  })

  it('starts a screen that is off, and shows it once Hermes says it runs', async () => {
    const { hermes, run, calls } = await launched({ default: { running: false, thumbnail: FRAME } })
    expect(hermes.screen.get()?.screen).toEqual(OFF)
    expect(await run({ do: 'startScreen', bot: DEFAULT })).toEqual({ ok: true, value: undefined })
    expect(calls('display.start').map(call => call.params)).toEqual([{ profile: 'default' }])
    expect(hermes.screen.get()?.screen).toEqual({ state: 'on', control: 'agent', thumbnail: FRAME })
  })

  it("says in Hermes's words why a screen did not start, and leaves it off", async () => {
    const { hermes, run } = await launched({ default: { running: false, blocker: 'Only 512 MB of memory is free.' } })
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'off', setup: { needs: 'blocked', why: 'Only 512 MB of memory is free.' } })
    expect(await run({ do: 'startScreen', bot: DEFAULT })).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes couldn't start the screen: Only 512 MB of memory is free." } })
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'off' })
  })

  const BARE = { running: false, missing: ['Xvnc', 'xfwm4'] }

  it("installs the screen's programs, answers the sudo request of no chat, and can then start it", async () => {
    const { hermes, run, received } = await launched({ default: { ...BARE, install: { sudo: true, lines: ['Setting up xfwm4'] } } })
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'off', setup: { needs: 'install', command: expect.stringMatching(/^sudo apt-get install /) } })
    expect(hermes.screenAsk.get()).toBeNull()
    expect(await run({ do: 'installScreen', bot: DEFAULT })).toEqual({ ok: true, value: undefined })
    expect(hermes.screen.get()?.screen).toEqual({ state: 'installing', log: [] })
    const ask = hermes.screenAsk.get()
    expect(ask).toEqual({ requestId: 'srq-display-1', command: expect.stringMatching(/^sudo apt-get install /) })

    expect(await run({ do: 'answerScreenAsk', requestId: ask!.requestId, password: 'hunter2' })).toEqual({ ok: true, value: undefined })
    expect(received().at(-1)).toEqual({ jsonrpc: '2.0', id: 'srq-display-1', result: { value: 'hunter2' } })
    expect(hermes.screenAsk.get()).toBeNull()
    expect(hermes.screen.get()?.screen, 'the programs are there, so only the start is left').toEqual(OFF)
    expect(await run({ do: 'startScreen', bot: DEFAULT })).toEqual({ ok: true, value: undefined })
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'on' })
  })

  it("shows an install's lines while it runs, and its last ones with how it failed", async () => {
    const { hermes, clock, run } = await launched({ default: { ...BARE, install: { lines: ['Reading package lists...', 'E: Unable to locate package xfwm4'], code: 100, ms: 50 } } })
    await run({ do: 'installScreen', bot: DEFAULT })
    await clock.advance(100)
    expect(hermes.screen.get()?.screen).toEqual({ state: 'installing', log: [expect.stringMatching(/^\$ sudo apt-get install /), 'Reading package lists...'] })
    await clock.advance(100)
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'off', setup: { needs: 'install' }, failed: { why: 'error', code: 100 }, log: [expect.anything(), 'Reading package lists...', 'E: Unable to locate package xfwm4'] })
  })

  it('ends the install when no password is given, as Hermes cancels it', async () => {
    const { hermes, run } = await launched({ default: { ...BARE, install: { sudo: true } } })
    await run({ do: 'installScreen', bot: DEFAULT })
    expect(await run({ do: 'answerScreenAsk', requestId: hermes.screenAsk.get()!.requestId, password: null })).toEqual({ ok: true, value: undefined })
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'off', failed: { why: 'no-password' }, log: ['install cancelled: no sudo password provided'] })
    expect(await run({ do: 'answerScreenAsk', requestId: 'srq-display-1' as RequestId, password: 'late' })).toMatchObject({ ok: false })
  })

  it('gives each sudo request of the fake gateway its own id, so an answer reaches the install that asked', async () => {
    const { hermes, run } = await launched({ default: { ...BARE, install: { sudo: true, code: 100 } }, research: { ...BARE, install: { sudo: true } } })
    await run({ do: 'installScreen', bot: DEFAULT })
    const first = hermes.screenAsk.get()!.requestId
    await run({ do: 'open', ref: { kind: 'bot', bot: RESEARCH } })
    await run({ do: 'installScreen', bot: RESEARCH })
    await run({ do: 'answerScreenAsk', requestId: first, password: 'hunter2' })
    const research = hermes.screenAsk.get()!.requestId
    await run({ do: 'installScreen', bot: DEFAULT })
    expect(hermes.screenAsk.get()?.requestId, "the oldest ask is still research's").toBe(research)
    await run({ do: 'answerScreenAsk', requestId: research, password: 'hunter2' })
    expect(hermes.screen.get(), "research's install ran, not the second of default").toEqual({ bot: 'research', screen: OFF })
  })

  it('cancels an install whose sudo request got no answer in 300 s, as Hermes gives up on it, and can install again', async () => {
    const { hermes, clock, run } = await launched({ default: { ...BARE, install: { sudo: true } } })
    await run({ do: 'installScreen', bot: DEFAULT })
    expect(hermes.screenAsk.get()).not.toBeNull()
    await clock.advance(300_000)
    expect(hermes.screenAsk.get()).toBeNull()
    expect(hermes.screen.get()?.screen).toMatchObject({ state: 'off', failed: { why: 'no-password' } })
    expect(await run({ do: 'installScreen', bot: DEFAULT })).toEqual({ ok: true, value: undefined })
    expect(hermes.screenAsk.get()).not.toBeNull()
  })

  it('refuses an install where Hermes names nothing to install', async () => {
    const { run, calls } = await launched({})
    expect(await run({ do: 'installScreen', bot: DEFAULT })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes has nothing to install for this screen.' } })
    expect(calls('display.install')).toEqual([])
  })

  it('has no live view to dial in a fixture, whose socket has no address', async () => {
    expect(await (await launched({ default: { running: true } })).hermes.screenSocket()).toBeNull()
  })
})

describe('the screen desk, against replies held open', () => {
  type Sent = { readonly method: string; readonly params: Record<string, unknown> }
  const hash = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 12)
  const status = (lease: object, running = true) => ({ profile: 'default', supported: true, installed: true, missing: [], running, geometry: '1x1', lease, profile_key: '/k' })
  const wire = (holder: 'agent' | 'human', epoch: number, id?: string) => ({ holder, viewer_id: null, viewer_hash: id === undefined ? null : hash(id), since: 0, epoch })

  function desk() {
    const sent: Sent[] = []
    const waiting: { readonly method: string; readonly answer: (reply: unknown) => void }[] = []
    const call = (method: string, params: Record<string, unknown>) => new Promise(answer => {
      sent.push({ method, params })
      waiting.push({ method, answer })
    })
    const conn = { call, as: (bot: string) => ({ call: (method: string, params: Record<string, unknown>) => call(method, { ...params, profile: bot }) }), sibling: async (path: string) => `ws://127.0.0.1:9${path}` }
    const screens = screenDesk(conn as unknown as Parameters<typeof screenDesk>[0], manualClock(), () => {})
    const settle = async () => {
      for (let turn = 0; turn < 5; turn++) await Promise.resolve()
    }
    const answer = async (method: string, reply: unknown) => {
      await settle()
      const at = waiting.findIndex(held => held.method === method)
      expect(at, `a ${method} waits for its answer`).toBeGreaterThanOrEqual(0)
      waiting.splice(at, 1)[0]!.answer(reply)
      await settle()
    }
    return { screens, sent, answer }
  }

  it('asks Hermes for one viewer id when the live view and Take control both need one at once', async () => {
    const { screens, sent, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', status(wire('agent', 1)))
    const socket = screens.socket()
    const taken = screens.control(DEFAULT, true)
    await answer('display.observe', { ...status(wire('agent', 1)), ticket: 't', path: '/api/display/ws', viewer_id: 'v1' })
    await answer('display.lease.acquire', { lease: wire('human', 2, 'v1') })
    expect(await taken).toEqual({ ok: true, value: undefined })
    expect(await socket).toBe('ws://127.0.0.1:9/api/display/ws?display_ticket=t')
    expect(sent.filter(call => call.method === 'display.observe' || call.method === 'display.lease.acquire').map(call => call.params)).toEqual([
      { profile: 'default' }, { profile: 'default', viewer_id: 'v1', reason: 'Highwing' }
    ])
    expect(screens.view?.screen).toEqual({ state: 'on', control: 'you', thumbnail: null })
  })

  it('asks again what a stopped screen needs when told to, since a blocker can clear with no event', async () => {
    const { screens, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', { ...status(wire('agent', 1), false), blocker: 'Only 512 MB of memory is free.' })
    expect(screens.view?.screen).toMatchObject({ state: 'off', setup: { needs: 'blocked' } })
    const checked = screens.check(DEFAULT)
    await answer('display.status', status(wire('agent', 1), false))
    expect(await checked).toEqual({ ok: true, value: undefined })
    expect(screens.view?.screen).toEqual(OFF)
  })

  it('asks again when the screen stopped while its start was answered, since a start carries no epoch', async () => {
    const { screens, sent, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', status(wire('agent', 1), false))
    const started = screens.start(DEFAULT)
    screens.moved({ key: '/k', running: false, setup: null, lease: agent(1) })
    await answer('display.start', status(wire('agent', 1)))
    await answer('display.status', status(wire('agent', 1), false))
    expect(await started).toEqual({ ok: true, value: undefined })
    expect(sent.filter(call => call.method === 'display.status')).toHaveLength(2)
    expect(screens.view?.screen).toEqual(OFF)
  })

  it('keeps a lease event that came before the first status reply', async () => {
    const { screens, answer } = desk()
    screens.follow(DEFAULT)
    screens.moved({ key: '/k', running: null, setup: null, lease: human(5, 'someone-else') })
    await answer('display.status', status(wire('agent', 4)))
    expect(screens.view?.screen).toMatchObject({ state: 'on', control: 'someone' })
  })

  it('asks again when the screen started while its status was asked, since a start carries no epoch', async () => {
    const { screens, sent, answer } = desk()
    screens.follow(DEFAULT)
    screens.moved({ key: '/k', running: true, setup: null, lease: agent(1) })
    await answer('display.status', status(wire('agent', 1), false))
    expect(sent.filter(call => call.method === 'display.status')).toHaveLength(2)
    await answer('display.status', status(wire('agent', 1), true))
    expect(screens.view?.screen).toMatchObject({ state: 'on', control: 'agent' })
  })

  it("still shows the user's control after the link dropped, and hands it back with the id it was taken with", async () => {
    const { screens, sent, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', status(wire('agent', 1)))
    const taken = screens.control(DEFAULT, true)
    await answer('display.observe', { ...status(wire('agent', 1)), ticket: 't', path: '/p', viewer_id: 'v1' })
    await answer('display.lease.acquire', { lease: wire('human', 2, 'v1') })
    await taken
    screens.offline()
    screens.online()
    await answer('display.status', status(wire('human', 2, 'v1')))
    expect(screens.view?.screen).toMatchObject({ control: 'you' })
    const handed = screens.control(DEFAULT, false)
    await answer('display.lease.release', { lease: wire('agent', 3) })
    expect(await handed).toEqual({ ok: true, value: undefined })
    expect(sent.at(-1)).toEqual({ method: 'display.lease.release', params: { profile: 'default', viewer_id: 'v1', force: true } })
    expect(screens.view?.screen).toMatchObject({ control: 'agent' })
  })

  it('moves a lease from before a dropped link to the id the live view watches with', async () => {
    const { screens, sent, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', status(wire('agent', 1)))
    const taken = screens.control(DEFAULT, true)
    await answer('display.observe', { ...status(wire('agent', 1)), ticket: 't', path: '/p', viewer_id: 'v1' })
    await answer('display.lease.acquire', { lease: wire('human', 2, 'v1') })
    await taken
    screens.offline()
    screens.online()
    await answer('display.status', status(wire('human', 2, 'v1')))
    const socket = screens.socket()
    await answer('display.observe', { ...status(wire('human', 2, 'v1')), ticket: 't2', path: '/p', viewer_id: 'v2' })
    await answer('display.lease.acquire', { lease: wire('human', 3, 'v2') })
    expect(await socket).toBe('ws://127.0.0.1:9/p?display_ticket=t2')
    expect(sent.filter(call => call.method === 'display.observe').at(-1)?.params, 'the old id is not this connection\'s to ask with').toEqual({ profile: 'default' })
    expect(sent.at(-1)).toEqual({ method: 'display.lease.acquire', params: { profile: 'default', viewer_id: 'v2', reason: 'Highwing' } })
  })

  it('hands back after a lease move in flight has landed, so the move cannot take control again', async () => {
    const { screens, sent, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', status(wire('agent', 1)))
    const taken = screens.control(DEFAULT, true)
    await answer('display.observe', { ...status(wire('agent', 1)), ticket: 't', path: '/p', viewer_id: 'v1' })
    await answer('display.lease.acquire', { lease: wire('human', 2, 'v1') })
    await taken
    screens.offline()
    screens.online()
    await answer('display.status', status(wire('human', 2, 'v1')))
    const socket = screens.socket()
    const handed = screens.control(DEFAULT, false)
    await answer('display.observe', { ...status(wire('human', 2, 'v1')), ticket: 't2', path: '/p', viewer_id: 'v2' })
    await answer('display.lease.acquire', { lease: wire('human', 3, 'v2') })
    await answer('display.lease.release', { lease: wire('agent', 4) })
    expect(await handed).toEqual({ ok: true, value: undefined })
    await socket
    expect(sent.slice(-3).map(call => [call.method, call.params.viewer_id])).toEqual([['display.observe', undefined], ['display.lease.acquire', 'v2'], ['display.lease.release', 'v2']])
    expect(screens.view?.screen).toMatchObject({ control: 'agent' })
  })

  it('gives no live view of a bot the open chat moved away from while it was asked for', async () => {
    const { screens, answer } = desk()
    screens.follow(DEFAULT)
    await answer('display.status', status(wire('agent', 1)))
    const socket = screens.socket()
    screens.follow(RESEARCH)
    await answer('display.observe', { ...status(wire('agent', 1)), ticket: 't', path: '/p', viewer_id: 'v1' })
    expect(await socket).toBeNull()
  })

  it('takes only a plain path on the gateway for the live view', () => {
    const observed = (path: string) => parseObserved({ ...status(wire('agent', 1)), ticket: 't', path, viewer_id: 'v' } as never)
    expect(observed('/api/display/ws')).toEqual({ ticket: 't', path: '/api/display/ws', viewerId: 'v' })
    for (const path of ['//evil.example/x', 'https://evil.example/x', 'api/display/ws', '/a\\b']) expect(observed(path), path).toBeNull()
  })
})
