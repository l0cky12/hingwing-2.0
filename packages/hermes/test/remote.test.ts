import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import type { FarFile } from '../src/domain/library'
import type { Link, SessionId } from '../src/domain/session'
import { DialError, openHermes, remoteRoute, type Hermes, type Route } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { FAKE_HOST, type FakeHost, type ScenarioName } from '../src/testing/fake-host'
import { noCall, playToEnd } from '../src/testing/fixture'
import type { Drive } from '../src/testing/files'
import type { Loopback } from '../src/testing/loopback'
import { DOWNLOAD_FIRST_BYTE_MS } from '../src/wire/download'
import { readFarImage } from '../src/wire/far-image'
import { savedShots } from '../src/wire/saved-shots'
import { UPGRADE_MS } from '../src/wire/ssh'
import { ERRAND } from './support/errand'
import { closing, drivenGateway, errandGateway, host, LAUNCH_HOME, listen, PATIENT_TEST_MS, picturedGateway, storedGateway, until } from './support/host'
import { errand, fold, ignoringStartTimes } from './support/story'

const PROBE = 'gateway tickets --probe --json'
const ATTACH = 'gateway attach --json --timeout 20'
const ATTACH_START = 'gateway attach --json --start --timeout 75'
const SERVE = 'gateway tickets --serve --json'
/** An upgrade on a ticket that gateway minted. Attach and `--serve` each mint one, side by side, so which came first varies. */
const ACCEPTED = { origin: null, ticket: expect.any(Number), refused: null }
const notServe = (calls: readonly string[]) => calls.filter(call => call !== SERVE)
const serves = (calls: readonly string[]) => calls.filter(call => call === SERVE).length

const routeTo = (held: FakeHost, options: Parameters<typeof remoteRoute>[1] = {}): Route =>
  closing(remoteRoute(FAKE_HOST, { sshBin: held.ssh, ...options }), route => route.dispose())

const open = (route: Route): Hermes =>
  closing(openHermes({ call: noCall, dial: route.dial, client: { name: 'highwing-test', version: '0' } }), hermes => hermes.close())

const linkIs = (hermes: Hermes, state: Link['state']) => until(`the link to be ${state}`, () => hermes.link.get().state === state)

const failureOf = (dial: Promise<unknown>) => dial.then(
  () => { throw new Error('the dial went through') },
  (error: unknown) => (error instanceof DialError ? { kind: error.kind, message: error.message } : { threw: String(error) })
)

describe('remoteRoute, against the fake host and the loopback gateway', { timeout: PATIENT_TEST_MS }, () => {
  it('plays the errand to the session the direct fold gives, through one probe, one attach, one ticket and one relay', async () => {
    const want = { ...fold(errand()).content, sync: { state: 'live' } }
    let far: FakeHost | undefined
    let gateway: Loopback | undefined
    const last = await playToEnd(ERRAND, {
      ended: session => isDeepStrictEqual(ignoringStartTimes(session), want),
      transport: async listening => {
        gateway = listening
        far = await host('ok', listening)
        return routeTo(far).dial
      }
    })
    expect(ignoringStartTimes(last)).toEqual(want)
    expect(gateway?.upgrades, 'one upgrade, with no Origin, on a ticket this gateway minted').toEqual([ACCEPTED])
    expect(notServe(far?.calls ?? [])).toEqual([PROBE, ATTACH_START, 'relay 1'])
    expect(serves(far?.calls ?? [])).toBe(1)
  })

  it('reaches every profile through the ticket of --serve, and one profile on a Hermes that mints none', async () => {
    const listening = await listen(errandGateway())
    const current = await routeTo(await host('ok', listening)).dial({ start: false })
    expect(current.reach).toBe('host')
    current.close()

    const older = await host('ok-bound', listening)
    const bound = await routeTo(older).dial({ start: false })
    expect(bound.reach).toBe('profile')
    expect(older.calls, 'no --serve on a Hermes whose probe lists no interactive ticket').toEqual([PROBE, ATTACH, 'relay 1'])
    bound.close()
  })

  it('follows a gateway that restarted on another port, with a new ticket and no start', async () => {
    const gateway = errandGateway()
    const [first, second] = [await listen(gateway), await listen(gateway)]
    const far = await host('ok', first)
    const hermes = open(routeTo(far))
    await linkIs(hermes, 'online')

    far.moveTo(second)
    await first.close()
    await linkIs(hermes, 'waiting')
    await linkIs(hermes, 'online')

    expect(notServe(far.calls)).toEqual([PROBE, ATTACH_START, 'relay 1', ATTACH, 'relay 2'])
    expect(serves(far.calls)).toBe(2)
    expect(first.upgrades).toEqual([ACCEPTED])
    expect(second.upgrades).toEqual([ACCEPTED])
  })

  it('asks Hermes to start its gateway on the launch dial and on Start, and never on a retry', async () => {
    const far = await host('ok', null)
    const hermes = open(routeTo(far))
    await until('the first retry to fail', () => {
      const link = hermes.link.get()
      return link.state === 'waiting' && link.attempt === 2
    })
    expect(hermes.link.get()).toMatchObject({ why: 'not-running', message: "Hermes isn't running." })
    expect(notServe(far.calls)).toEqual([PROBE, ATTACH_START, ATTACH])

    far.moveTo(await listen(errandGateway()))
    await hermes.run({ do: 'reconnect', start: true })
    await linkIs(hermes, 'online')
    expect(notServe(far.calls), 'Start finds the gateway running now, so its attach starts nothing').toEqual([PROBE, ATTACH_START, ATTACH, ATTACH, 'relay 1'])
  })

  it('fails a dial whose attach named a port the tunnel does not reach as dropped', async () => {
    const far = await host('ok', await listen(errandGateway()))
    const route = routeTo(far)
    const socket = await route.dial({ start: false })
    socket.close()
    far.moveTo({ instanceId: 'elsewhere', mint: reach => ({ url: 'ws://127.0.0.1:1/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.forged'], reach }) })
    expect(await failureOf(route.dial({ start: false }))).toMatchObject({ kind: 'dropped' })
  })
})

describe('what a dial says when it cannot reach Hermes', { timeout: PATIENT_TEST_MS }, () => {
  it.each<[ScenarioName, object]>([
    ['unreachable', { kind: 'unreachable', message: "Highwing can't reach hermes-host over SSH." }],
    ['ssh-missing', { kind: 'ssh-missing', message: 'This computer has no ssh command.' }],
    ['ssh-denied', { kind: 'ssh-denied', message: "The machine hermes-host refused this computer's SSH login." }],
    ['host-changed', { kind: 'host-changed', message: 'The SSH key of hermes-host has changed since you last connected.' }],
    ['hermes-not-found', { kind: 'hermes-missing', message: "Hermes isn't installed on hermes-host." }],
    ['hermes-too-old', { kind: 'incompatible', message: 'The Hermes on hermes-host is too old for Highwing.' }],
    ['ok', { kind: 'not-running', message: "Hermes isn't running." }]
  ])('reads the %s scenario with no gateway as %j', async (name, failure) => {
    expect(await failureOf(routeTo(await host(name)).dial({ start: false }))).toEqual(failure)
  })

  it('asks a machine that was unreachable again, and one that answered only once', async () => {
    const far = await host('ok', null, 'ssh')
    const life = routeTo(far)
    const cut = life.dial({ start: false })
    await until('the probe to wait', () => far.calls.length === 1)
    life.dispose()
    await failureOf(cut)

    far.release()
    const route = routeTo(far)
    await failureOf(route.dial({ start: false }))
    await failureOf(route.dial({ start: false }))
    expect(notServe(far.calls)).toEqual([PROBE, PROBE, ATTACH, ATTACH])
  })
})

describe('the processes of a route', { timeout: PATIENT_TEST_MS }, () => {
  const none = (far: FakeHost) => until('every ssh of the route to end', () => far.running().length === 0)

  it('leaves no ssh alive after close and dispose, and refuses a later dial as dropped', async () => {
    const far = await host('ok', await listen(errandGateway()))
    const route = routeTo(far)
    const hermes = open(route)
    await linkIs(hermes, 'online')
    expect(far.running(), 'the relay of the open socket').toHaveLength(1)

    await hermes.close()
    route.dispose()
    await none(far)
    expect(await failureOf(route.dial({ start: true }))).toMatchObject({ kind: 'dropped' })
    expect(notServe(far.calls)).toEqual([PROBE, ATTACH_START, 'relay 1'])
    expect(serves(far.calls)).toBe(1)
  })

  it('ends the relay with its socket, with no dispose', async () => {
    const far = await host('ok', await listen(errandGateway()))
    const socket = await routeTo(far).dial({ start: false })
    expect(far.running()).toHaveLength(1)
    socket.close()
    await none(far)
  })

  it('kills an attach that is still pending when the route is closed and disposed', async () => {
    const far = await host('ok', await listen(errandGateway()), 'attach')
    const route = routeTo(far)
    const hermes = open(route)
    await until('the attach to wait, and the --serve beside it to end', () => far.calls.includes(ATTACH_START) && far.calls.includes(SERVE) && far.running().length === 1)

    await hermes.close()
    route.dispose()
    await none(far)
  })

  it('kills the ssh of an upgrade that stalls when the route is closed and disposed', async () => {
    const far = await host('ok', await listen(errandGateway()), 'relay')
    const route = routeTo(far)
    const hermes = open(route)
    await until('the relay to wait', () => far.calls.includes('relay 1'))
    expect(far.running()).toHaveLength(1)

    await hermes.close()
    route.dispose()
    await none(far)
  })

  it(`gives an upgrade ${UPGRADE_MS} ms to answer, then kills its ssh and fails the dial as dropped`, async () => {
    const clock = manualClock()
    const far = await host('ok', await listen(errandGateway()), 'relay')
    const dial = failureOf(routeTo(far, { clock }).dial({ start: false }))
    await until('the relay to wait', () => far.calls.includes('relay 1'))

    await clock.advance(UPGRADE_MS - 1)
    expect(far.running()).toHaveLength(1)
    await clock.advance(1)
    expect(await dial).toMatchObject({ kind: 'dropped' })
    await none(far)
  })
})

describe("a file from the far machine, through the gateway's download route", { timeout: PATIENT_TEST_MS }, () => {
  const FILE = { bot: 'rae', sessionId: 'local-0301', path: '/home/rae/notes.md' } as FarFile
  const DRIVE: Drive = { files: { '/home/rae/notes.md': '# Notes from Hermes\n' }, chats: { rae: [{ id: 'local-0301', title: 'Notes', last_active: 1, rows: [] }] } }

  const serving = async (holdAt?: 'relay') => host('ok', await listen(drivenGateway(DRIVE)), holdAt)

  it("gets the file on a ticket minted for the file's bot, through a relay of its own", async () => {
    const far = await serving()
    expect(await routeTo(far).download(FILE)).toEqual({ ok: true, value: new TextEncoder().encode('# Notes from Hermes\n') })
    expect(far.calls).toEqual([SERVE, 'relay 50001'])
  })

  it(`gives Hermes ${DOWNLOAD_FIRST_BYTE_MS} ms to start sending, then ends the relay`, async () => {
    const clock = manualClock()
    const far = await serving('relay')
    const download = routeTo(far, { clock }).download(FILE)
    await until('the relay to wait', () => far.calls.includes('relay 50001'))
    await clock.advance(DOWNLOAD_FIRST_BYTE_MS - 1)
    expect(far.running()).toHaveLength(1)
    await clock.advance(1)
    expect(await download).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes.md." } })
  })
})

describe("an image from the far machine, through the gateway's data URL routes", { timeout: PATIENT_TEST_MS }, () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])
  const SHOT = `${LAUNCH_HOME}/profiles/rae/cache/images/computer_use_0a1b.png`
  const OWN_SHOT = `${LAUNCH_HOME}/cache/images/computer_use_2c3d.png`
  const ANALYZED = '/tmp/analyzed.jpg'
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
  const BIG = `${LAUNCH_HOME}/cache/images/big.png`
  const MEDIA = { [SHOT]: base64(PNG), [OWN_SHOT]: base64(PNG), [ANALYZED]: base64(JPEG), [BIG]: base64(Uint8Array.from({ length: 4096 }, (_, at) => PNG[at] ?? 0)) }
  const ASK = [SERVE, 'relay 50001']
  const TWO_ASKS = [...ASK, SERVE, 'relay 50002']

  const serving = async () => host('ok', await listen(picturedGateway(MEDIA)))
  const read = async (far: FakeHost, path: string, bot: string | null) => {
    const bytes = await readFarImage(routeTo(far).call, { path, bot: bot as BotId | null }, 1024)
    return typeof bytes === 'string' ? bytes : Uint8Array.from(bytes)
  }

  it("reads a bot's screenshot from the media route, on one ticket minted for that bot", async () => {
    const far = await serving()
    expect(await read(far, SHOT, 'rae')).toEqual(PNG)
    expect(far.calls).toEqual(ASK)
  })

  it("reads the launch profile's screenshot on a ticket that names no bot", async () => {
    const far = await serving()
    expect(await read(far, OWN_SHOT, null)).toEqual(PNG)
    expect(far.calls).toEqual(ASK)
  })

  it('reads a file outside the media folders from the data URL route, on a second ticket', async () => {
    const far = await serving()
    expect(await read(far, ANALYZED, 'rae')).toEqual(JPEG)
    expect(far.calls).toEqual(TWO_ASKS)
  })

  it("reads another bot's screenshot from the data URL route, since the media route serves only the ticket's own home", async () => {
    const far = await serving()
    expect(await read(far, SHOT, null)).toEqual(PNG)
    expect(far.calls).toEqual(TWO_ASKS)
  })

  it('is missing for a file the machine does not have, after one ask', async () => {
    const far = await serving()
    expect(await read(far, `${LAUNCH_HOME}/cache/images/gone.png`, null)).toBe('missing')
    expect(far.calls).toEqual(ASK)
  })

  it('stops reading an answer once it passes what the cap can hold', async () => {
    const far = await serving()
    await expect(read(far, BIG, null)).rejects.toThrow('Hermes answered more than')
  })
})

describe("the screenshots a chat's steps saved, through the gateway's stored-messages route", { timeout: PATIENT_TEST_MS }, () => {
  const SHOT = `${LAUNCH_HOME}/cache/images/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png`
  const CHAT = ERRAND.header.sessionId as SessionId
  const capture = ['capture mode=vision 640x400 app=screen', '0 interactable element(s):', `  (shareable screenshot saved to ${SHOT})`, '[screenshot]'].join('\n')
  const MESSAGES = { [CHAT]: [{ role: 'user', content: 'show me your screen' }, { role: 'tool', tool_name: 'computer_use', content: capture }] }

  it('reads the path a stored computer_use step saved, on one ticket', async () => {
    const far = await host('ok', await listen(storedGateway(MESSAGES)))
    expect(await savedShots(routeTo(far).call, { sessionId: CHAT, bot: null })).toEqual(new Set([SHOT]))
    expect(far.calls).toEqual([SERVE, 'relay 50001'])
  })

  it('rejects for a chat the machine does not hold', async () => {
    const far = await host('ok', await listen(storedGateway(MESSAGES)))
    await expect(savedShots(routeTo(far).call, { sessionId: 'local-other' as SessionId, bot: null })).rejects.toThrow('404')
  })
})
