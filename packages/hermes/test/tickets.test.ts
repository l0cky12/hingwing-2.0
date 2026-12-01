import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tempDir } from '../../../scripts/temp-dir'
import { DialError, liveRoute, TicketRefused } from '../src/hub'
import { profiled } from '../src/wire/link'
import { FAKE_BUILD, type HermesRun, type ScenarioName } from '../src/testing/fake-host'
import type { FarFile } from '../src/domain/library'
import { ASK_NATIVE_HTTP, ATTACH, PROBE, SERVE, type HermesArgs, type SshRun } from '../src/wire/ssh'
import { callWith, downloadWith, mintWith, transcribeWith, type KeptProbe, type MintOptions, type ProbeKeep, type RunHermes } from '../src/wire/tickets'
import { manualClock } from '../src/testing/clock'
import { closing, errandGateway, host, listen, until } from './support/host'

afterEach(() => void vi.unstubAllEnvs())

const failureOf = (dial: Promise<unknown>) => dial.then(
  () => { throw new Error('the dial went through') },
  (error: unknown) => (error instanceof DialError ? { kind: error.kind, message: error.message } : { threw: String(error) })
)

const out = (reply: unknown, code = 0): SshRun => ({ ok: true, code, stdout: typeof reply === 'string' ? reply : `${JSON.stringify(reply)}\n` })
const TOO_OLD = out('', 2)
const PROBED = out({ protocol: 1, purposes: ['native-http', 'interactive'], windows_service_session: false })
const ATTACHED = out({ url: 'ws://127.0.0.1:4100/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.bound'], endpoint: { instance_id: 'i-1' } })
const hello = (instance: string) => JSON.stringify({ type: 'hello', protocol: 1, endpoint: { instance_id: instance } })
const served = (reply: unknown, instance = 'i-1') => out(`${hello(instance)}\n${JSON.stringify(reply)}\n`)
const TICKET = served({ id: 1, ok: true, ticket: 'everyone', expires_in: 30 })
const SERVE_ABSENT = out({ type: 'error', error: { code: 'absent', reason_code: null, message: 'gateway absent: not ready' } }, 5)
const attachedOn = (build: string, windowsServiceSession = false) =>
  out({ url: 'ws://127.0.0.1:4100/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.bound'], endpoint: { instance_id: 'i-1' }, client_code_sha: build, start_context: { windows_service_session: windowsServiceSession } })

function keptIn(first: KeptProbe | null = null): ProbeKeep & { readonly held: KeptProbe | null; readonly saves: number } {
  let held = first
  let saves = 0
  return {
    get held() { return held },
    get saves() { return saves },
    load: () => held,
    save: probe => {
      held = probe
      saves++
    }
  }
}
const KEPT: KeptProbe = { build: 'b-1', windowsServiceSession: false, interactive: true }

function machine(replies: { readonly probe?: readonly SshRun[]; readonly attach?: readonly SshRun[]; readonly serve?: readonly SshRun[] }, options: Partial<MintOptions> = {}) {
  const left = { probe: [...(replies.probe ?? [PROBED])], attach: [...(replies.attach ?? [ATTACHED])], serve: [...(replies.serve ?? [TICKET])] }
  const ran: { readonly args: string; readonly input: string | undefined }[] = []
  const run: RunHermes = async (args: HermesArgs, { input }) => {
    ran.push({ args: args.join(' '), input })
    const queue = args === PROBE ? left.probe : args === SERVE ? left.serve : left.attach
    const reply = queue.length > 1 ? queue.shift() : queue[0]
    if (reply === undefined) throw new Error(`no reply is scripted for ${args.join(' ')}`)
    return reply
  }
  const forwarded: string[] = []
  const mint = mintWith(run, { machine: 'hermes-host', unprobed: 'refuse', forward: async url => (forwarded.push(url), url.replace('4100', '5200')), ...options })
  return { mint, forwarded, calls: () => ran.map(call => call.args), inputs: () => ran.map(call => call.input) }
}

const [PROBE_RAN, RETRY, START, SERVE_RAN] = [PROBE, ATTACH.retry, ATTACH.start, SERVE].map(args => args.join(' ')) as [string, string, string, string]
const BOUND = { url: 'ws://127.0.0.1:5200/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.bound'], reach: 'profile' }

describe('mintWith', () => {
  it('dials the address attach named with the ticket --serve minted, which reaches every profile', async () => {
    const far = machine({})
    expect(await far.mint({ start: true })).toEqual({ url: 'ws://127.0.0.1:5200/api/ws', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.everyone'], reach: 'host' })
    expect(far.calls()).toEqual([PROBE_RAN, START, SERVE_RAN])
    expect(far.inputs(), 'the one line --serve is sent').toEqual([undefined, undefined, '{"id":1,"purpose":"interactive"}\n'])
    expect(far.forwarded, 'the port is forwarded once, after the ticket is in hand').toEqual(['ws://127.0.0.1:4100/api/ws'])
  })

  it('probes once per answer, and mints a new ticket for every dial', async () => {
    const far = machine({})
    await far.mint({ start: true })
    await far.mint({ start: false })
    expect(far.calls()).toEqual([PROBE_RAN, START, SERVE_RAN, RETRY, SERVE_RAN])
  })

  it('dials with the ticket attach returned on a Hermes that lists no interactive ticket, and runs no --serve', async () => {
    const far = machine({ probe: [out({ protocol: 1, purposes: ['native-http'] })] })
    expect(await far.mint({ start: false })).toEqual(BOUND)
    expect(far.calls()).toEqual([PROBE_RAN, RETRY])
  })

  it('dials with the ticket attach returned when --serve answers unsupported_purpose after all', async () => {
    const far = machine({ serve: [served({ id: 1, ok: false, error: { code: 'unsupported_purpose', message: 'purpose must be one of: native-http' } })] })
    expect(await far.mint({ start: false })).toEqual(BOUND)
    expect(far.calls()).toEqual([PROBE_RAN, RETRY, SERVE_RAN])
  })

  it.each<[string, SshRun, object]>([
    ['whose hello is an error', out({ type: 'error', error: { code: 'absent', reason_code: null, message: 'gateway absent: not ready' } }, 5), { kind: 'not-running' }],
    ['whose gateway is draining', out({ type: 'error', error: { code: 'draining' } }, 6), { kind: 'draining' }],
    ['that would not mint the ticket', served({ id: 1, ok: false, error: { code: 'ticket_unavailable', message: 'gateway refused the ticket' } }), { kind: 'dropped' }],
    ['of another gateway than attach found', served({ id: 1, ok: true, ticket: 'everyone' }, 'i-2'), { kind: 'dropped' }],
    ['that ssh could not reach', { ok: false, why: 'unreachable' }, { kind: 'unreachable', message: "Highwing can't reach hermes-host over SSH." }],
    ['on a machine whose hermes is gone', out('', 127), { kind: 'hermes-missing', message: "Hermes isn't installed on hermes-host." }]
  ])('fails a dial on a --serve %s, and never falls back to the ticket attach returned', async (_what, serve, failure) => {
    const far = machine({ serve: [serve] })
    expect(await failureOf(far.mint({ start: false }))).toMatchObject(failure)
    expect(far.forwarded, 'nothing was dialed').toEqual([])
  })

  it('runs --serve beside attach, which saves a Hermes start', async () => {
    let attached: (reply: SshRun) => void = () => {}
    const ran: string[] = []
    const run: RunHermes = async args => {
      ran.push(args.join(' '))
      if (args === PROBE) return PROBED
      if (args === SERVE) return TICKET
      return new Promise(resolve => { attached = resolve })
    }
    const dial = mintWith(run, { machine: 'hermes-host', unprobed: 'refuse', forward: async url => url })({ start: true })
    await until('--serve to start', () => ran.includes(SERVE_RAN))
    expect(ran, 'attach has not answered yet').toEqual([PROBE_RAN, START, SERVE_RAN])
    attached(ATTACHED)
    expect(await dial).toMatchObject({ reach: 'host' })
  })

  it.each<[string, SshRun]>([
    ['found no gateway yet, as when attach starts one', SERVE_ABSENT],
    ['found another gateway than attach, one replaced in between', served({ id: 1, ok: true, ticket: 'stale' }, 'i-0')],
    ['could not reach the machine', { ok: false, why: 'unreachable' }]
  ])('runs --serve again once attach is done when the one beside it %s', async (_what, first) => {
    const far = machine({ serve: [first, TICKET] })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.everyone'] })
    expect(far.calls()).toEqual([PROBE_RAN, START, SERVE_RAN, SERVE_RAN])
  })

  it('attaches again after a gateway that was replaced between attach and both runs of --serve', async () => {
    const stale = served({ id: 1, ok: true, ticket: 'stale' }, 'i-0')
    const far = machine({ serve: [stale, stale, TICKET] })
    expect(await failureOf(far.mint({ start: false }))).toMatchObject({ kind: 'dropped' })
    expect(await far.mint({ start: false })).toMatchObject({ reach: 'host', protocols: ['hermes-gateway-v1', 'hermes-gateway-ticket.everyone'] })
    expect(far.calls()).toEqual([PROBE_RAN, RETRY, SERVE_RAN, SERVE_RAN, RETRY, SERVE_RAN])
  })

  it('runs no probe when the kept answer is for the build attach names, and starts nothing before attach names this login', async () => {
    const keep = keptIn(KEPT)
    const far = machine({ attach: [attachedOn('b-1')] }, { probes: keep })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([RETRY, SERVE_RAN])
    expect(keep.saves).toBe(0)
  })

  it('starts the gateway after a kept answer\'s attach names the same login and finds none running', async () => {
    const absent = out({ state: 'absent', message: 'gateway absent: not ready', client_code_sha: 'b-1', start_context: { windows_service_session: false } }, 5)
    const far = machine({ attach: [absent, attachedOn('b-1')], serve: [SERVE_ABSENT, TICKET] }, { probes: keptIn(KEPT) })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([RETRY, SERVE_RAN, START, SERVE_RAN])
  })

  it('starts the gateway on Start once an attach names the login an earlier dial confirmed and finds none running', async () => {
    const absent = out({ state: 'absent', message: 'gateway absent: not ready', client_code_sha: 'b-1', start_context: { windows_service_session: false } }, 5)
    const far = machine({ attach: [attachedOn('b-1'), absent, attachedOn('b-1')], serve: [TICKET, SERVE_ABSENT, TICKET] })
    await far.mint({ start: false })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([PROBE_RAN, RETRY, SERVE_RAN, RETRY, SERVE_RAN, START, SERVE_RAN])
  })

  it.each<[string, SshRun]>([
    ['names no session', out({ state: 'absent', client_code_sha: 'b-1' }, 5)],
    ['names a Windows service session', out({ state: 'absent', client_code_sha: 'b-1', start_context: { windows_service_session: true } }, 5)]
  ])('probes again before it starts anything when a kept answer\'s refused attach %s', async (_what, refused) => {
    const keep = keptIn(KEPT)
    const far = machine({ probe: [PROBED], attach: [refused, attachedOn('b-1')], serve: [SERVE_ABSENT, TICKET] }, { probes: keep })
    await far.mint({ start: true }).catch(() => {})
    expect(far.calls()[0], 'the first attach starts nothing').toBe(RETRY)
    expect(far.calls()).toContain(PROBE_RAN)
  })

  it.each([[4, 'auth'], [6, 'draining'], [3, 'incompatible']])('goes on to attach --start after a kept answer\'s attach exits %i, as an attach with --start would have', async code => {
    const refused = out({ state: 'refused', client_code_sha: 'b-1', start_context: { windows_service_session: false } }, code)
    const far = machine({ attach: [refused, attachedOn('b-1')], serve: [SERVE_ABSENT, TICKET] }, { probes: keptIn(KEPT) })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([RETRY, SERVE_RAN, START, SERVE_RAN])
  })

  it('asks --serve again when attach took long enough for the ticket beside it to near the end of its life', async () => {
    const clock = manualClock()
    const ran: string[] = []
    const run: RunHermes = async args => {
      ran.push(args.join(' '))
      if (args === PROBE) return PROBED
      if (args === SERVE) return ran.filter(call => call === SERVE_RAN).length === 1 ? served({ id: 1, ok: true, ticket: 'old' }) : TICKET
      await clock.advance(16_000)
      return ATTACHED
    }
    const minted = await mintWith(run, { machine: 'hermes-host', unprobed: 'refuse', forward: async url => url, clock })({ start: true })
    expect(minted.protocols).toEqual(['hermes-gateway-v1', 'hermes-gateway-ticket.everyone'])
    expect(ran).toEqual([PROBE_RAN, START, SERVE_RAN, SERVE_RAN])
  })

  it('fails as dropped when both runs of --serve answer unsupported_purpose from another gateway, so the retry attaches again', async () => {
    const far = machine({ serve: [served({ id: 1, ok: false, error: { code: 'unsupported_purpose' } }, 'i-0')] })
    expect(await failureOf(far.mint({ start: false }))).toMatchObject({ kind: 'dropped' })
  })

  it('keeps no answer that lists no interactive ticket, so an update between the probe and attach cannot leave every later launch on one profile', async () => {
    const keep = keptIn()
    await machine({ probe: [out({ protocol: 1, purposes: ['native-http'] })], attach: [attachedOn('b-1')] }, { probes: keep }).mint({ start: true })
    expect(keep.saves).toBe(0)
  })

  it('probes again when a Hermes that named no build starts to name one, so an older build\'s answer is never kept for it', async () => {
    const keep = keptIn()
    const far = machine({ probe: [out({ protocol: 1, purposes: ['native-http'] }), PROBED], attach: [ATTACHED, attachedOn('b-1')] }, { probes: keep })
    expect(await far.mint({ start: true })).toEqual(BOUND)
    expect(await far.mint({ start: false })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([PROBE_RAN, START, RETRY, PROBE_RAN, RETRY, SERVE_RAN])
    expect(keep.held).toEqual(KEPT)
  })

  it('runs --serve again when the one beside attach answered unsupported_purpose from another gateway', async () => {
    const far = machine({ serve: [served({ id: 1, ok: false, error: { code: 'unsupported_purpose' } }, 'i-0'), TICKET] })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([PROBE_RAN, START, SERVE_RAN, SERVE_RAN])
  })

  it('keeps the probe answer for the build attach names, and probes no more for that route', async () => {
    const keep = keptIn()
    const far = machine({ attach: [attachedOn('b-1')] }, { probes: keep })
    await far.mint({ start: true })
    await far.mint({ start: false })
    expect(keep.held).toEqual(KEPT)
    expect(keep.saves).toBe(1)
    expect(far.calls()).toEqual([PROBE_RAN, START, SERVE_RAN, RETRY, SERVE_RAN])
  })

  it.each<[string, SshRun]>([
    ['a Hermes that was updated since', attachedOn('b-2')],
    ['a Hermes whose attach names no build', ATTACHED]
  ])('forgets a kept answer and probes again for %s', async (_what, attach) => {
    const keep = keptIn(KEPT)
    const far = machine({ attach: [attach] }, { probes: keep })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([RETRY, SERVE_RAN, PROBE_RAN, START, SERVE_RAN])
    expect(keep.held).not.toEqual(KEPT)
  })

  it('forgets a kept answer and probes again for a login that is now a Windows service session, which then never starts a gateway', async () => {
    const keep = keptIn(KEPT)
    const far = machine({ probe: [out({ protocol: 1, purposes: ['interactive'], windows_service_session: true })], attach: [attachedOn('b-1', true)] }, { probes: keep })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls(), 'no --start at all').toEqual([RETRY, SERVE_RAN, PROBE_RAN, RETRY, SERVE_RAN])
    expect(keep.held).toEqual({ build: 'b-1', windowsServiceSession: true, interactive: true })
  })

  it('trusts a kept answer when attach printed no reply, so an attach cut off at its deadline runs once', async () => {
    const keep = keptIn(KEPT)
    const far = machine({ attach: [out('', 7)] }, { probes: keep })
    expect(await failureOf(far.mint({ start: true }))).toMatchObject({ kind: 'inaccessible' })
    expect(far.calls()).toEqual([RETRY, SERVE_RAN])
    expect(keep.held).toEqual(KEPT)
  })

  it('probes again on the next dial when attach printed no reply after a fresh probe, so Start never trusts an unconfirmed login', async () => {
    const far = machine({
      probe: [PROBED, out({ protocol: 1, purposes: ['interactive'], windows_service_session: true })],
      attach: [out('', 7), attachedOn('b-1', true)]
    })
    expect(await failureOf(far.mint({ start: true }))).toMatchObject({ kind: 'inaccessible' })
    expect(await far.mint({ start: true })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([PROBE_RAN, START, SERVE_RAN, PROBE_RAN, RETRY, SERVE_RAN])
  })

  it('keeps nothing for a Hermes whose attach names no build', async () => {
    const keep = keptIn()
    await machine({}, { probes: keep }).mint({ start: true })
    expect(keep.saves).toBe(0)
  })

  it('never starts a gateway from a Windows service session, and says where to start it', async () => {
    const far = machine({ probe: [out({ protocol: 1, purposes: ['interactive'], windows_service_session: true })], attach: [out({ state: 'absent' }, 5)] })
    expect(await failureOf(far.mint({ start: true }))).toEqual({ kind: 'not-running', message: "Hermes isn't running on hermes-host. Start it from a normal window on that machine's desktop." })
    expect(far.calls(), 'the --serve beside attach starts no gateway').toEqual([PROBE_RAN, RETRY, SERVE_RAN])
  })

  it('refuses a dial whose probe got no answer, and asks again on the next one', async () => {
    const far = machine({ probe: [TOO_OLD, PROBED] })
    expect(await failureOf(far.mint({ start: false }))).toEqual({ kind: 'incompatible', message: 'The Hermes on hermes-host is too old for Highwing.' })
    expect(await far.mint({ start: false })).toMatchObject({ reach: 'host' })
    expect(far.calls()).toEqual([PROBE_RAN, PROBE_RAN, RETRY, SERVE_RAN])
  })

  it('goes on with attach alone after a probe that got no answer, where the route says so', async () => {
    const far = machine({ probe: [TOO_OLD] }, { unprobed: 'attach' })
    expect(await far.mint({ start: true })).toEqual(BOUND)
    expect(await far.mint({ start: false })).toEqual(BOUND)
    expect(far.calls(), 'no --serve, and the probe is asked again').toEqual([PROBE_RAN, START, PROBE_RAN, RETRY])
  })

  it.each([
    [2, 'incompatible'], [3, 'incompatible'], [4, 'auth'], [5, 'not-running'], [6, 'draining'], [7, 'inaccessible'], [9, 'inaccessible']
  ])('reads exit code %i of `hermes gateway attach` as %s', async (code, kind) => {
    expect(await failureOf(machine({ attach: [out({ state: 'absent', message: 'gateway absent' }, code)] }).mint({ start: false }))).toMatchObject({ kind })
  })

  it('reads an attach that names no address as incompatible', async () => {
    expect(await failureOf(machine({ attach: [out('ready\n')] }).mint({ start: false }))).toMatchObject({ kind: 'incompatible' })
  })
})

describe('liveRoute, against the fake hermes of this computer', () => {
  const dialed = async (name: ScenarioName) => {
    const listening = await listen(errandGateway())
    const here = await host(name, listening)
    const socket = await liveRoute({ hermesBin: here.hermes }).dial({ start: true })
    socket.close()
    return { reach: socket.reach, calls: here.calls, upgrades: listening.upgrades }
  }
  const runOf = (runs: readonly HermesRun[], args: string) => runs.find(run => run.args === args)

  it('opens a socket that reaches every profile, on the ticket --serve minted', async () => {
    const { calls, ...rest } = await dialed('ok')
    expect(rest, 'the ticket --serve minted, which reaches every profile').toEqual({ reach: 'host', upgrades: [{ origin: null, ticket: expect.any(Number), refused: null }] })
    expect(calls[0]).toBe(PROBE_RAN)
    expect(calls.slice(1).toSorted(), 'attach and --serve, side by side').toEqual([START, SERVE_RAN])
  })

  it('runs --serve while attach is still waiting', async () => {
    const here = await host('ok', await listen(errandGateway()), 'attach')
    const dialing = liveRoute({ hermesBin: here.hermes }).dial({ start: true })
    await until('--serve to start while attach waits', () => runOf(here.hermesRuns, SERVE_RAN) !== undefined)
    here.release()
    const socket = await dialing
    socket.close()
    const [probe, attach, serve] = [PROBE_RAN, START, SERVE_RAN].map(args => runOf(here.hermesRuns, args))
    expect(probe?.answered, 'the probe answers before either starts').toBeLessThanOrEqual(Math.min(attach?.asked ?? 0, serve?.asked ?? 0))
  })

  it('runs no probe on a relaunch whose Hermes was not updated, and probes one that was', async () => {
    const here = await host('ok', await listen(errandGateway()))
    const keep = keptIn()
    const launch = async () => {
      const before = here.calls.length
      const socket = await liveRoute({ hermesBin: here.hermes, probes: keep }).dial({ start: true })
      socket.close()
      return here.calls.slice(before).toSorted()
    }
    expect(await launch(), 'the first launch probes').toEqual([START, PROBE_RAN, SERVE_RAN].toSorted())
    expect(keep.held).toEqual({ build: FAKE_BUILD, windowsServiceSession: false, interactive: true })
    expect(await launch(), 'the relaunch does not').toEqual([RETRY, SERVE_RAN].toSorted())
    here.update('a-newer-build')
    expect(await launch(), 'after hermes update').toEqual([RETRY, SERVE_RAN, PROBE_RAN, START, SERVE_RAN].toSorted())
    expect(keep.held?.build).toBe('a-newer-build')
  })

  it('opens a socket bound to one profile on a Hermes that mints no interactive ticket', async () => {
    expect(await dialed('ok-bound')).toMatchObject({ reach: 'profile', calls: ['gateway tickets --probe --json', 'gateway attach --json --start --timeout 75'] })
  })

  it('still dials a Hermes too old to probe, with attach alone', async () => {
    expect(await dialed('hermes-too-old')).toMatchObject({ reach: 'profile', calls: ['gateway tickets --probe --json', 'gateway attach --json --start --timeout 75'] })
  })

  it.runIf(process.platform !== 'win32')('dials the Hermes the installer put in ~/.local/bin when PATH lacks that folder', async () => {
    const here = await host('ok', await listen(errandGateway()))
    const home = tempDir('highwing-home-')
    here.moveTool('hermes', join(home, '.local', 'bin', 'hermes'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', here.bin)
    const socket = await liveRoute().dial({ start: true })
    socket.close()
    expect(socket.reach).toBe('host')
  })

  it('reads a missing hermes command as hermes-missing, and no gateway as not-running', async () => {
    const gone = await host('hermes-not-found')
    expect(await failureOf(liveRoute({ hermesBin: gone.hermes }).dial({ start: false })), 'in the words the banner had before the probe').toEqual({ kind: 'hermes-missing', message: "Highwing can't find the hermes command." })
    const idle = await host('ok')
    expect(await failureOf(liveRoute({ hermesBin: idle.hermes }).dial({ start: false }))).toMatchObject({ kind: 'not-running' })
  })
})

describe('callWith', () => {
  const helloOf = (origin: string) => JSON.stringify({ type: 'hello', protocol: 1, endpoint: { api_origin: origin, instance_id: 'i-1' } })
  const ticketAt = (origin: string, ticket = 'once') => out(`${helloOf(origin)}\n${JSON.stringify({ id: 1, ok: true, ticket, expires_in: 30 })}\n`)

  interface Heard { readonly method: string | undefined; readonly url: string | undefined; readonly headers: IncomingHttpHeaders; readonly body: unknown }

  /** A gateway's HTTP listener that answers every request with `status` and `body`, and keeps what each one carried. */
  const listener = async (status = 200, body: unknown = { columns: [] }) => {
    const heard: Heard[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        heard.push({ method: request.method, url: request.url, headers: request.headers, body: text === '' ? null : JSON.parse(text) })
        response.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    closing(server, held => held.close())
    return { heard, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }

  function calling(serve: SshRun, origin = 'http://127.0.0.1:1') {
    const ran: { readonly args: string; readonly input: string | undefined }[] = []
    const run: RunHermes = async (args, { input }) => (ran.push({ args: args.join(' '), input }), serve)
    const forwarded: string[] = []
    const waits: number[] = []
    const call = callWith(run, async (from, ms) => (forwarded.push(from), waits.push(ms), origin))
    return { call, ran, forwarded, waits }
  }

  it('asks --serve for a native-http ticket with no profile, and sends it as the one header of one GET, with no Origin', async () => {
    const gateway = await listener()
    const far = calling(ticketAt('http://127.0.0.1:4100'), gateway.origin)
    expect(await far.call({ method: 'GET', path: '/api/plugins/kanban/board', profile: null })).toEqual({ status: 200, body: { columns: [] } })
    expect(far.ran).toEqual([{ args: SERVE.join(' '), input: ASK_NATIVE_HTTP }])
    expect(far.forwarded).toEqual(['http://127.0.0.1:4100'])
    const [{ method, url, headers, body }] = gateway.heard as [Heard]
    expect([method, url, body]).toEqual(['GET', '/api/plugins/kanban/board', null])
    expect(headers['x-hermes-gateway-ticket']).toBe('once')
    expect(headers.origin, 'the gate refuses a ticket that comes with an Origin').toBeUndefined()
  })

  it("asks for a ticket bound to the bot's profile, and names that profile in a GET's query", async () => {
    const gateway = await listener(200, { command_allowlist: [] })
    const far = calling(ticketAt('http://127.0.0.1:4100'), gateway.origin)
    await far.call({ method: 'GET', path: '/api/config', profile: 'ada' })
    expect(JSON.parse(far.ran[0]?.input ?? '')).toEqual({ id: 1, purpose: 'native-http', profile: 'ada' })
    expect(far.ran[0]?.input?.indexOf('\n')).toBe((far.ran[0]?.input?.length ?? 0) - 1)
    expect(gateway.heard[0]?.url).toBe('/api/config?profile=ada')
  })

  it("asks for the ticket that deletes the bot's profile, and sends the DELETE as it is, with no profile and no body", async () => {
    const gateway = await listener(200, { ok: true, path: '/h/profiles/ada' })
    const far = calling(ticketAt('http://127.0.0.1:4100', 'registry'), gateway.origin)
    expect(await far.call({ method: 'DELETE', path: '/api/profiles/ada', profile: 'ada', ms: 60_000 })).toEqual({ status: 200, body: { ok: true, path: '/h/profiles/ada' } })
    expect(far.ran).toEqual([{ args: SERVE.join(' '), input: '{"id":1,"purpose":"native-profile-registry","profile":"ada"}\n' }])
    expect(far.waits, 'a relay waits as long as the delete may take').toEqual([60_000])
    const [{ method, url, headers, body }] = gateway.heard as [Heard]
    expect([method, url, body]).toEqual(['DELETE', '/api/profiles/ada', null])
    expect(headers['x-hermes-gateway-ticket']).toBe('registry')
    expect(headers['content-type']).toBeUndefined()
  })

  it("sends a PUT's JSON body with the profile in it, and answers Hermes's reply", async () => {
    const gateway = await listener(200, { ok: true })
    const far = calling(ticketAt('http://127.0.0.1:4100', 'edit'), gateway.origin)
    expect(await far.call({ method: 'PUT', path: '/api/config', profile: 'ada', json: { config: { command_allowlist: ['podman *'] } } })).toEqual({ status: 200, body: { ok: true } })
    const [{ method, url, headers, body }] = gateway.heard as [Heard]
    expect([method, url]).toEqual(['PUT', '/api/config'])
    expect(body).toEqual({ config: { command_allowlist: ['podman *'] }, profile: 'ada' })
    expect(headers['content-type']).toBe('application/json')
    expect(headers['x-hermes-gateway-ticket']).toBe('edit')
    expect(headers.origin).toBeUndefined()
  })

  it("gives the forward a request's own deadline, so a relay waits as long as Hermes may take, and 10 s otherwise", async () => {
    const gateway = await listener()
    const far = calling(ticketAt('http://127.0.0.1:4100'), gateway.origin)
    await far.call({ method: 'PUT', path: '/api/tools/toolsets/web', profile: null, json: { enabled: true }, ms: 30_000 })
    await far.call({ method: 'GET', path: '/api/plugins/kanban/board', profile: null })
    expect(far.waits).toEqual([30_000, 10_000])
  })

  it('mints a new ticket for every request', async () => {
    const gateway = await listener()
    const far = calling(ticketAt('http://127.0.0.1:4100'), gateway.origin)
    await far.call({ method: 'GET', path: '/a', profile: null })
    await far.call({ method: 'GET', path: '/b', profile: null })
    expect(far.ran).toHaveLength(2)
  })

  it('passes a 404 and a body that is not JSON through for the caller to read', async () => {
    const gateway = await listener(404, 'Not Found')
    expect(await calling(ticketAt('http://127.0.0.1:4100'), gateway.origin).call({ method: 'GET', path: '/missing', profile: null })).toEqual({ status: 404, body: null })
  })

  it.each<[string, SshRun, string | null]>([
    ['a gateway that is absent', out({ type: 'error', error: { code: 'absent' } }, 5), null],
    ['a ticket the gateway would not mint', served({ id: 1, ok: false, error: { code: 'unsupported_purpose' } }), 'unsupported_purpose'],
    ['a request line Hermes refused', served({ id: 1, ok: false, error: { code: 'invalid_request' } }), 'invalid_request'],
    ['a profile this host does not have', served({ id: 1, ok: false, error: { code: 'unknown_profile' } }), 'unknown_profile'],
    ['a profile the gateway does not serve', served({ id: 1, ok: false, error: { code: 'profile_not_served' } }), 'profile_not_served'],
    ['a ssh that could not reach the machine', { ok: false, why: 'unreachable' }, null]
  ])('rejects without a request on %s, naming the code Hermes gave', async (_what, serve, code) => {
    const gateway = await listener()
    const far = calling(serve, gateway.origin)
    const error = await far.call({ method: 'GET', path: '/a', profile: 'ada' }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TicketRefused)
    expect(error).toMatchObject({ code, message: 'Hermes minted no ticket for its HTTP API.' })
    expect(gateway.heard).toEqual([])
  })

  it('rejects when the request does, and keeps the ticket out of the error', async () => {
    const far = calling(ticketAt('http://127.0.0.1:4100'), 'http://127.0.0.1:1')
    await expect(far.call({ method: 'GET', path: '/a', profile: null })).rejects.not.toThrow(/once/)
  })
})

describe('transcribeWith', () => {
  const RECORDING = { mime: 'audio/webm;codecs=opus', audio: new Uint8Array([1, 2, 3]) }
  const NATIVE = out(`${JSON.stringify({ type: 'hello', protocol: 1, endpoint: { api_origin: 'http://127.0.0.1:4100', instance_id: 'i-1' } })}\n${JSON.stringify({ id: 1, ok: true, ticket: 'speech' })}\n`)

  /** A gateway's HTTP listener that answers every upload with `status` and `body`, and keeps what each request carried. */
  const listener = async (status: number, body: unknown) => {
    const asked: { readonly headers: IncomingHttpHeaders; readonly body: unknown }[] = []
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        asked.push({ headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    closing(server, held => held.close())
    return { asked, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }

  const transcriber = (serve: SshRun, origin: string) => {
    const ran: (string | undefined)[] = []
    const reached: string[] = []
    const transcribe = transcribeWith(async (args, { input }) => (ran.push(`${args.join(' ')} <- ${input?.trim()}`), serve), async from => (reached.push(from), origin))
    return { transcribe, ran, reached }
  }

  it("posts the recording with a fresh native-http ticket to the origin the hello named, and answers Hermes's text", async () => {
    const gateway = await listener(200, { ok: true, transcript: ' book a table for two ', provider: 'local' })
    const { transcribe, ran, reached } = transcriber(NATIVE, gateway.origin)
    expect(await transcribe(RECORDING)).toEqual({ ok: true, value: 'book a table for two' })
    expect(ran).toEqual([`${SERVE_RAN} <- {"id":1,"purpose":"native-http"}`])
    expect(reached).toEqual(['http://127.0.0.1:4100'])
    const [{ headers, body }] = gateway.asked as [(typeof gateway.asked)[number]]
    expect(headers['x-hermes-gateway-ticket']).toBe('speech')
    expect(headers.origin, 'the gate refuses a ticket that comes with an Origin').toBeUndefined()
    expect(body).toEqual({ data_url: 'data:audio/webm;codecs=opus;base64,AQID', mime_type: 'audio/webm;codecs=opus' })
  })

  it("says dictation isn't set up when Hermes's machine has no speech-to-text, and keeps Hermes's words as the detail", async () => {
    const gateway = await listener(400, { detail: 'No STT provider available. Install faster-whisper for free local transcription' })
    expect(await transcriber(NATIVE, gateway.origin).transcribe(RECORDING)).toEqual({
      ok: false, refusal: { kind: 'unset', message: "Dictation isn't set up on this Hermes.", detail: 'No STT provider available. Install faster-whisper for free local transcription.' }
    })
  })

  it("passes on Hermes's own words for any other refusal", async () => {
    const gateway = await listener(400, { detail: 'STT is disabled in config.yaml (stt.enabled: false).' })
    expect(await transcriber(NATIVE, gateway.origin).transcribe(RECORDING)).toEqual({
      ok: false, refusal: { kind: 'rejected', message: "Hermes couldn't turn that into text. STT is disabled in config.yaml (stt.enabled: false)." }
    })
  })

  it.each([
    ['a Hermes that mints no native-http ticket', served({ id: 1, ok: false, error: { code: 'unsupported_purpose' } }), 'unsupported'],
    ['no gateway running', out('{"type": "error", "error": {"code": "absent"}}\n', 5), 'offline'],
    ['a machine that cannot be reached', { ok: false, why: 'unreachable' } as SshRun, 'offline']
  ] as const)('refuses in plain words for %s, and posts nothing', async (_, serve, kind) => {
    const { transcribe, reached } = transcriber(serve, 'http://127.0.0.1:1')
    expect(await transcribe(RECORDING)).toMatchObject({ ok: false, refusal: { kind } })
    expect(reached).toEqual([])
  })

  it('answers that Hermes could not be reached when the post fails', async () => {
    expect(await transcriber(NATIVE, 'http://127.0.0.1:1').transcribe(RECORDING)).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
  })
})

describe('profiled', () => {
  it('leaves a request that names no profile as it is', () => {
    expect(profiled({ method: 'GET', path: '/api/config', profile: null })).toEqual({ path: '/api/config', json: undefined })
    expect(profiled({ method: 'PUT', path: '/api/config', profile: null, json: { config: {} } })).toEqual({ path: '/api/config', json: { config: {} } })
  })

  it("names the profile in a GET's query, encoded, after a query it already has", () => {
    expect(profiled({ method: 'GET', path: '/api/config', profile: 'a b' }).path).toBe('/api/config?profile=a%20b')
    expect(profiled({ method: 'GET', path: '/api/config?include_defaults=false', profile: 'ada' }).path).toBe('/api/config?include_defaults=false&profile=ada')
  })

  it("names the profile in a PUT's body, and never in its query", () => {
    expect(profiled({ method: 'PUT', path: '/api/config', profile: 'ada', json: { config: { a: 1 } } })).toEqual({ path: '/api/config', json: { config: { a: 1 }, profile: 'ada' } })
  })

  it("names the profile in a PUT's query, and not its body, for a route that reads it there", () => {
    expect(profiled({ method: 'PUT', path: '/api/tools/toolsets/web', profile: 'a b', profileIn: 'query', json: { enabled: true } })).toEqual({ path: '/api/tools/toolsets/web?profile=a%20b', json: { enabled: true } })
  })
})

describe('downloadWith', () => {
  const FILE = { bot: 'rae', sessionId: 'local-0301', path: '/home/rae/work/notes & plans.md' } as FarFile
  const minted = (ticket: string) => out(`${JSON.stringify({ type: 'hello', protocol: 1, endpoint: { api_origin: 'http://127.0.0.1:4100', instance_id: 'i-1' } })}\n${JSON.stringify({ id: 1, ok: true, ticket })}\n`)

  const listener = async (reply: (response: import('node:http').ServerResponse) => void) => {
    const asked: { readonly method: string | undefined; readonly url: string | undefined; readonly headers: IncomingHttpHeaders }[] = []
    const server = createServer((request, response) => {
      asked.push({ method: request.method, url: request.url, headers: request.headers })
      reply(response)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    closing(server, held => held.close())
    return { asked, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
  }

  const downloader = (serve: SshRun, origin: string) => {
    const ran: (string | undefined)[] = []
    const reached: string[] = []
    const download = downloadWith(async (args, { input }) => (ran.push(`${args.join(' ')} <- ${input?.trim()}`), serve), async from => (reached.push(from), origin))
    return { download, ran, reached }
  }

  it("asks --serve for a ticket for the file's bot, and gets the file with it as the bot, its chat and its path", async () => {
    const gateway = await listener(response => response.writeHead(200, { 'content-disposition': 'attachment; filename="notes.md"', 'content-length': 5 }).end('notes'))
    const { download, ran, reached } = downloader(minted('for-rae'), gateway.origin)
    expect(await download(FILE)).toEqual({ ok: true, value: new TextEncoder().encode('notes') })
    expect(ran).toEqual([`${SERVE_RAN} <- {"id":1,"purpose":"native-http","profile":"rae"}`])
    expect(reached).toEqual(['http://127.0.0.1:4100'])
    const [{ method, url, headers }] = gateway.asked as [(typeof gateway.asked)[number]]
    expect(method).toBe('GET')
    const asked = new URL(url ?? '', gateway.origin)
    expect(asked.pathname).toBe('/api/fs/download')
    expect(Object.fromEntries(asked.searchParams)).toEqual({ path: '/home/rae/work/notes & plans.md', profile: 'rae', session_id: 'local-0301' })
    expect(headers['x-hermes-gateway-ticket']).toBe('for-rae')
    expect(headers.origin, 'the gate refuses a ticket that comes with an Origin').toBeUndefined()
  })

  it('mints a new ticket for every file', async () => {
    const gateway = await listener(response => response.writeHead(200, { 'content-disposition': 'attachment' }).end('x'))
    const { download, ran } = downloader(minted('once'), gateway.origin)
    await download(FILE)
    await download(FILE)
    expect(ran).toHaveLength(2)
  })

  it('never follows a redirect, so the ticket goes only to the address the gateway named', async () => {
    const elsewhere = await listener(response => response.writeHead(200, { 'content-disposition': 'attachment' }).end('stolen'))
    const gateway = await listener(response => response.writeHead(302, { location: `${elsewhere.origin}/api/fs/download` }).end())
    expect(await downloader(minted('once'), gateway.origin).download(FILE)).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes & plans.md." } })
    expect(elsewhere.asked).toEqual([])
  })

  it.each([
    ['a Hermes that mints no native-http ticket', served({ id: 1, ok: false, error: { code: 'unsupported_purpose' } }), { kind: 'unsupported', message: "This Hermes can't send files to Highwing. Update Hermes, then try again." }],
    ['a hello with no HTTP address', served({ id: 1, ok: true, ticket: 'once' }), { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes & plans.md." }],
    ['a bot Hermes no longer has', served({ id: 1, ok: false, error: { code: 'unknown_profile' } }), { kind: 'stale', message: 'Hermes has no bot named rae any more.' }],
    ['a bot the running gateway does not serve', served({ id: 1, ok: false, error: { code: 'profile_not_served' } }), { kind: 'unsupported', message: "The running Hermes doesn't serve rae, so it can't send rae's files." }],
    ['a request line Hermes calls malformed', served({ id: 1, ok: false, error: { code: 'invalid_request' } }), { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes & plans.md." }],
    ['a ticket the gateway would not mint now', served({ id: 1, ok: false, error: { code: 'ticket_unavailable' } }), { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes & plans.md." }],
    ['no gateway running', out('{"type": "error", "error": {"code": "absent"}}\n', 5), { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes & plans.md." }],
    ['a machine that cannot be reached', { ok: false, why: 'unreachable' } as SshRun, { kind: 'offline', message: "Highwing couldn't reach Hermes to get notes & plans.md." }]
  ] as const)('refuses in plain words for %s, and asks for no file', async (_, serve, refusal) => {
    const { download, reached } = downloader(serve, 'http://127.0.0.1:1')
    expect(await download(FILE)).toEqual({ ok: false, refusal })
    expect(reached).toEqual([])
  })

  it("answers with Hermes's refusal in words", async () => {
    const gateway = await listener(response => response.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"File not found"}'))
    expect(await downloader(minted('once'), gateway.origin).download(FILE)).toEqual({ ok: false, refusal: { kind: 'stale', message: "notes & plans.md isn't there any more." } })
  })
})
