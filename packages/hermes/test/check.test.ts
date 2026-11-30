import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CHECK_FAILURES, type CheckFailure, type CheckStep, type SshHost, type Target } from '../src/domain/reach'
import { manualClock } from '../src/testing/clock'
import { FAKE_HOST, FAKE_LAN_HOST, SCENARIOS, type FakeHost, type ScenarioName } from '../src/testing/fake-host'
import { checkTarget, peerFailure, tailnetOf, tailscaleCandidates, type Peer } from '../src/wire/check'
import type { Clock } from '../src/wire/link'
import { hermesCandidates } from '../src/wire/ssh'
import { host, until } from './support/host'
import { isDeepStrictEqual } from 'node:util'
import { gatewaysByUrl, memoryKeep, type Gateways } from '../src/hub'
import type { FakeWebapp } from '../src/testing/fake-webapp'
import { playToEnd } from '../src/testing/fixture'
import { ERRAND } from './support/errand'
import { closing } from './support/host'
import { errand, fold, ignoringStartTimes } from './support/story'
import { webapp } from './support/webapp'
import { tempDir } from '../../../scripts/temp-dir'

afterEach(() => void vi.unstubAllEnvs())

const REMOTE: Target = { kind: 'remote', host: FAKE_HOST }

const check = (held: FakeHost, target: Target = REMOTE, life = new AbortController(), clock?: Clock) => {
  const steps: CheckStep[] = []
  const result = checkTarget(target, {
    signal: life.signal, onStep: step => steps.push(step),
    sshBin: held.ssh, tailscaleBins: [held.tailscale], hermesBin: held.hermes, ...(clock === undefined ? {} : { clock })
  })
  return { steps, result, life }
}

const status = (stdout: unknown) => ({ end: 'exit', code: 0, stdout: JSON.stringify(stdout), stderr: '' }) as const
const PEER = { DNSName: 'hermes-host.example-tailnet.ts.net.', HostName: 'workstation', TailscaleIPs: ['100.101.102.103', 'fd7a:115c:a1e0::1'], Online: true }

describe('tailnetOf', () => {
  it.each([
    ['no tailscale command', { end: 'missing' }, 'tailscale-missing'],
    ['a command that hung', { end: 'cut', stderr: '' }, 'tailscale-off'],
    ['a daemon that is not running', { end: 'exit', code: 1, stdout: '', stderr: 'failed to connect to local tailscaled' }, 'tailscale-off'],
    ['a stopped backend', status({ BackendState: 'Stopped' }), 'tailscale-off'],
    ['a backend that is still starting', status({ BackendState: 'Starting' }), 'tailscale-off'],
    ['output with no backend state', status({}), 'tailscale-off'],
    ['output that is not an object', status([]), 'tailscale-off'],
    ['a signed-out backend', status({ BackendState: 'NeedsLogin' }), 'tailscale-signed-out']
  ] as const)('reads %s as %s', (_what, run, failure) => {
    expect(tailnetOf(run)).toBe(failure)
  })

  it('lists each peer under every name ssh could be given for it', () => {
    expect(tailnetOf(status({ BackendState: 'Running', Peer: { 'nodekey:a': PEER, 'nodekey:b': { HostName: 'Phone', Online: false } } }))).toEqual([
      { names: ['hermes-host.example-tailnet.ts.net', 'hermes-host', '100.101.102.103', 'fd7a:115c:a1e0::1'], alias: 'workstation', online: true },
      { names: [], alias: 'phone', online: false }
    ])
  })

  it('reads a running tailnet with no other machine as an empty list', () => {
    expect(tailnetOf(status({ BackendState: 'Running' }))).toEqual([])
  })
})

describe('tailscaleCandidates', () => {
  it('tries PATH first on Windows, then the folder its installer uses on whichever drive holds Program Files', () => {
    expect(tailscaleCandidates('win32', { ProgramFiles: 'D:\\Program Files' })).toEqual(['tailscale', 'D:\\Program Files\\Tailscale\\tailscale.exe'])
  })

  it.each([
    ['Windows with no Program Files in its environment', 'win32', {}],
    ['Linux', 'linux', { ProgramFiles: 'C:\\Program Files' }],
    ['macOS', 'darwin', { ProgramFiles: 'C:\\Program Files' }]
  ] as const)('tries only PATH on %s', (_what, platform, env) => {
    expect(tailscaleCandidates(platform, env)).toEqual(['tailscale'])
  })
})

describe('hermesCandidates', () => {
  it.each(['linux', 'darwin'] as const)('tries PATH on %s, then each place the installer puts hermes', platform => {
    expect(hermesCandidates(platform, '/home/ada')).toEqual(['hermes', '/home/ada/.local/bin/hermes', '/usr/local/bin/hermes', '/home/ada/.hermes/hermes-agent/venv/bin/hermes'])
  })

  it('tries only PATH on Windows, whose installer puts its folder on the user PATH, not in a shell startup file', () => {
    expect(hermesCandidates('win32', 'C:\\Users\\ada')).toEqual(['hermes'])
  })
})

describe('peerFailure', () => {
  const peers = tailnetOf(status({ BackendState: 'Running', Peer: { a: PEER, b: { HostName: 'asleep', Online: false } } })) as readonly Peer[]

  it.each(['hermes-host.example-tailnet.ts.net', 'hermes-host.example-tailnet.ts.net.', 'hermes-host', 'Hermes-Host', 'workstation', '100.101.102.103', 'fd7a:115c:a1e0::1'])('finds the machine by %s', name => {
    expect(peerFailure(peers, name)).toBeNull()
  })

  it.each([
    ['hermes', 'host-not-found'], ['example-tailnet.ts.net', 'host-not-found'], ['100.101.102.104', 'host-not-found'], ['asleep', 'host-offline']
  ] as const)('reads %s as %s', (name, failure) => {
    expect(peerFailure(peers, name)).toBe(failure)
  })

  it("finds a machine by its MagicDNS name when an offline machine has that name as its hostname", () => {
    const shadowed = tailnetOf(status({ BackendState: 'Running', Peer: { old: { HostName: 'hermes-host', Online: false }, a: PEER } })) as readonly Peer[]
    expect(peerFailure(shadowed, 'hermes-host')).toBeNull()
  })
})

describe('the scenarios', () => {
  it('give every failure a check can find a scenario that ends in it', () => {
    for (const [failure, { step }] of Object.entries(CHECK_FAILURES)) {
      expect(SCENARIOS[failure as CheckFailure].verdict, failure).toBe(step === 'save' ? null : failure)
    }
  })
})

describe('checkTarget, against the fake host', () => {
  const QUICK = (Object.keys(SCENARIOS) as ScenarioName[]).filter(name => !JSON.stringify(SCENARIOS[name].ssh).includes('never'))
  const STEPS: readonly CheckStep[] = ['tailscale', 'peer', 'ssh', 'hermes']

  it.each(QUICK)('ends the %s scenario in its verdict, at the step that verdict names', async name => {
    const { verdict } = SCENARIOS[name]
    const { result, steps } = check(await host(name))
    expect(await result).toEqual(verdict === null ? { ok: true } : { ok: false, failure: verdict })
    expect(steps).toEqual(verdict === null ? STEPS : STEPS.slice(0, STEPS.indexOf(CHECK_FAILURES[verdict].step) + 1))
  })

  it.each(['slow', 'ssh-check'] as const)('reads the %s scenario from what ssh wrote before its deadline, and kills it', async name => {
    const clock = manualClock()
    const held = await host(name)
    const { result, steps } = check(held, REMOTE, new AbortController(), clock)
    await until('ssh to say all it will', () => steps.includes('ssh') && held.running().length === 1 && held.printed === 2)
    await clock.advance(19_999)
    expect(held.running()).toHaveLength(1)
    await clock.advance(1)
    expect(await result).toEqual({ ok: false, failure: SCENARIOS[name].verdict })
    await until('the hung ssh to end', () => held.running().length === 0)
  })

  it('passes the whole name to ssh and looks up only the part after the user', async () => {
    const held = await host('ok')
    const { result } = check(held, { kind: 'remote', host: `ada@${FAKE_HOST}` as SshHost })
    expect(await result).toEqual({ ok: true })
    expect(held.calls).toEqual(['gateway tickets --probe --json'])
  })

  it('refuses a machine the tailnet does not list before it runs ssh', async () => {
    const held = await host('ok')
    const { result, steps } = check(held, { kind: 'remote', host: 'other-host' as SshHost })
    expect(await result).toEqual({ ok: false, failure: 'host-not-found' })
    expect(steps).toEqual(['tailscale', 'peer'])
    expect(held.calls).toEqual([])
  })

  it('starts nothing: it runs the probe once and never an attach', async () => {
    const held = await host('ok')
    await check(held).result
    expect(held.calls).toEqual(['gateway tickets --probe --json'])
  })

  it('finds ssh, tailscale and hermes by name on PATH', async () => {
    const held = await host('ok')
    vi.stubEnv('PATH', held.bin)
    const asked = { signal: new AbortController().signal, onStep: () => {} }
    await expect(checkTarget(REMOTE, asked)).resolves.toEqual({ ok: true })
    await expect(checkTarget({ kind: 'local' }, asked)).resolves.toEqual({ ok: true })
    expect(held.calls).toEqual(['gateway tickets --probe --json', 'gateway tickets --probe --json'])
  })

  it.runIf(process.platform !== 'win32')('finds the Hermes the installer put in ~/.local/bin when PATH lacks that folder', async () => {
    const held = await host('ok')
    const home = tempDir('highwing-home-')
    held.moveTool('hermes', join(home, '.local', 'bin', 'hermes'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', held.bin)
    await expect(checkTarget({ kind: 'local' }, { signal: new AbortController().signal, onStep: () => {} })).resolves.toEqual({ ok: true })
  })

  it('runs the first Tailscale this computer has, past a place with none', async () => {
    const held = await host('ok')
    const installed = join(tempDir('highwing-programs-'), 'Tailscale', 'tailscale')
    held.moveTool('tailscale', installed)
    const steps: CheckStep[] = []
    const asked = { signal: new AbortController().signal, onStep: (step: CheckStep) => steps.push(step), sshBin: held.ssh }
    await expect(checkTarget(REMOTE, { ...asked, tailscaleBins: [held.tailscale] })).resolves.toEqual({ ok: false, failure: 'tailscale-missing' })
    await expect(checkTarget(REMOTE, { ...asked, tailscaleBins: [held.tailscale, installed] })).resolves.toEqual({ ok: true })
    expect(steps).toEqual(['tailscale', ...STEPS])
  })

  it.runIf(process.platform === 'win32')('finds the Tailscale that Windows installed under Program Files when PATH has none', async () => {
    const held = await host('ok')
    const programs = join(tempDir('highwing-programs-'), 'Program Files')
    held.moveTool('tailscale', join(programs, 'Tailscale', 'tailscale.exe'))
    vi.stubEnv('PATH', held.bin)
    vi.stubEnv('ProgramFiles', programs)
    await expect(checkTarget(REMOTE, { signal: new AbortController().signal, onStep: () => {} })).resolves.toEqual({ ok: true })
  })

  it('ends its command when the check is cancelled', async () => {
    const held = await host('ok', null, 'ssh')
    const { result, life } = check(held)
    await until('the probe to wait', () => held.calls.length === 1)
    life.abort()
    await result
    await until('the held ssh to end', () => held.running().length === 0)
  })
})

describe('checkTarget, for an ssh destination', () => {
  const LAN: Target = { kind: 'ssh', host: FAKE_LAN_HOST }

  it.each(['ok', 'tailscale-missing', 'host-not-found'] as const)('passes at ssh then hermes in the %s scenario, since it never asks Tailscale', async name => {
    const held = await host(name)
    const { result, steps } = check(held, LAN)
    expect(await result).toEqual({ ok: true })
    expect(steps).toEqual(['ssh', 'hermes'])
    expect(held.calls).toEqual(['gateway tickets --probe --json'])
  })

  it.each(['ssh-denied', 'hermes-too-old'] as const)('fails as %s at the step that names', async name => {
    const { result, steps } = check(await host(name), LAN)
    expect(await result).toEqual({ ok: false, failure: name })
    expect(steps).toEqual(name === 'ssh-denied' ? ['ssh'] : ['ssh', 'hermes'])
  })

  it('fails as unreachable for a destination ssh cannot resolve', async () => {
    const { result, steps } = check(await host('ok'), { kind: 'ssh', host: '192.168.1.99' as SshHost })
    expect(await result).toEqual({ ok: false, failure: 'unreachable' })
    expect(steps).toEqual(['ssh'])
  })
})

describe('checkTarget, for this computer', () => {
  const LOCAL: Target = { kind: 'local' }

  it.each([
    ['ok', { ok: true }], ['hermes-not-found', { ok: false, failure: 'hermes-not-found' }], ['hermes-too-old', { ok: false, failure: 'hermes-too-old' }]
  ] as const)('runs only the hermes step in the %s scenario', async (name, verdict) => {
    const { result, steps } = check(await host(name), LOCAL)
    expect(await result).toEqual(verdict)
    expect(steps).toEqual(['hermes'])
  })

  it('needs neither Tailscale nor ssh', async () => {
    const { result } = check(await host('tailscale-missing'), LOCAL)
    expect(await result).toEqual({ ok: true })
    expect(await check(await host('ssh-missing'), LOCAL).result).toEqual({ ok: true })
  })
})

describe('checkTarget, for a gateway address', () => {
  const checkAt = (web: FakeWebapp, gateways: Gateways | null) => {
    const steps: CheckStep[] = []
    const target: Target = { kind: 'url', url: web.url }
    const result = checkTarget(target, { signal: new AbortController().signal, onStep: step => steps.push(step), ...(gateways === null ? {} : { gateways }) })
    return { steps, result }
  }
  const gatewaysTo = (web: FakeWebapp) => gatewaysByUrl({ keep: memoryKeep(), browse: web.browse })

  it('runs the steps of an address against the fake Webapp, and shows no token, code or ticket in them', async () => {
    const web = await webapp('ok')
    const { result, steps } = checkAt(web, gatewaysTo(web))
    expect(await result).toEqual({ ok: true })
    expect(steps).toEqual(['hermes', 'sign-in', 'gateway'])
    expect(web.secrets.length).toBeGreaterThan(0)
    for (const secret of web.secrets) expect(JSON.stringify(steps)).not.toContain(secret)
  })

  it.each(['dashboard', 'sign-in-refused', 'url-legacy'] as const)('ends in the failure of the %s scenario', async name => {
    const web = await webapp(name)
    expect(await checkAt(web, gatewaysTo(web)).result).toEqual({ ok: false, failure: name })
  })

  it('passes, and the route of the address it checked then chats', async () => {
    const want = { ...fold(errand()).content, sync: { state: 'live' } }
    const last = await playToEnd(ERRAND, {
      ended: session => isDeepStrictEqual(ignoringStartTimes(session), want),
      transport: async listening => {
        const web = await webapp('ok', { gateway: listening })
        const gateways = gatewaysTo(web)
        expect(await checkAt(web, gateways).result).toEqual({ ok: true })
        const route = gateways.route(web.url)
        closing(route, held => held.dispose())
        return route.dial
      }
    })
    expect(ignoringStartTimes(last)).toEqual(want)
  })

  it('rejects when it was given nothing to check an address with, and contacts nothing', async () => {
    const web = await webapp('ok')
    const { result, steps } = checkAt(web, null)
    await expect(result).rejects.toThrow('gateways')
    expect([steps, web.requests]).toEqual([[], []])
  })
})
