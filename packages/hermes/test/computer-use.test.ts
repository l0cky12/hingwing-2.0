import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import { computerUseHint, computerUseLine, parseComputerUseStatus, parseSetupRun, setupSucceeded } from '../src/domain/computer-use'
import { openHermes, type CallHermes, type HermesAsk, type HttpAnswer } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { fixtureCall, scriptedDialer } from '../src/testing/fixture'
import { WITH_BOTS } from './support/errand'

const RAE = 'rae' as BotId

/** The body a live Hermes 0.23.4 on Debian sent for `GET /api/tools/computer-use/status`, its probes cut to the ones that matter. */
const LIVE = {
  platform: 'linux', platform_supported: true, installed: true, version: 'cua-driver 0.52.0', ready: true, can_grant: false,
  checks: [
    { label: 'binary', status: 'ok', message: 'cua-driver 0.52.0 (x86_64-linux)' },
    { label: 'display server', status: 'warn', message: 'neither DISPLAY nor WAYLAND_DISPLAY set — window-driving tools will fail' },
    { label: 'AT-SPI', status: 'ok', message: 'org.a11y.Bus reachable via session bus' }
  ],
  source: null, error: null, accessibility: null, screen_recording: null, screen_recording_capturable: null
}
const MISSING = { platform: 'linux', platform_supported: true, installed: false, version: null, ready: null, can_grant: false, checks: [], source: null, error: null }

describe('the status of computer use', () => {
  it('is ready with a version, and lists the probes that did not pass, as the live Hermes sends them', () => {
    const status = parseComputerUseStatus(LIVE)
    expect(status).toEqual({
      at: 'installed', version: 'cua-driver 0.52.0', ready: true, canGrant: false, error: null,
      attention: [{ label: 'display server', status: 'warn', message: 'neither DISPLAY nor WAYLAND_DISPLAY set — window-driving tools will fail' }]
    })
    expect(status && computerUseLine(status)).toBe('Ready · cua-driver 0.52.0')
  })

  it('is not ready, and names the failing probe', () => {
    const status = parseComputerUseStatus({ ...LIVE, ready: false, checks: [{ label: 'X11 connection', status: 'fail', message: 'cannot open display :0' }] })
    expect(status).toMatchObject({ at: 'installed', ready: false, attention: [{ label: 'X11 connection', status: 'fail', message: 'cannot open display :0' }] })
    expect(status && computerUseLine(status)).toBe('Not ready · cua-driver 0.52.0')
  })

  it('says Highwing cannot tell when Hermes could not, with the probe error', () => {
    const status = parseComputerUseStatus({ ...LIVE, ready: null, checks: [], error: 'cua-driver permissions status timed out' })
    expect(status).toMatchObject({ at: 'installed', ready: null, error: 'cua-driver permissions status timed out' })
    expect(status && computerUseLine(status)).toBe("Highwing can't tell if it is ready · cua-driver 0.52.0")
  })

  it('is missing when the driver is not installed, and unsupported when the platform is', () => {
    expect(parseComputerUseStatus(MISSING)).toEqual({ at: 'missing' })
    expect(parseComputerUseStatus({ ...MISSING, platform: 'freebsd14', platform_supported: false })).toEqual({ at: 'unsupported', platform: 'freebsd14' })
    expect(computerUseLine({ at: 'missing' })).toBe("cua-driver isn't installed on this Hermes, so the bot can't use its computer yet.")
  })

  it('hints at the permission grants only for a Mac that is not ready and lists no probe', () => {
    const mac = parseComputerUseStatus({ ...LIVE, platform: 'darwin', ready: false, can_grant: true, checks: [] })
    expect(mac && computerUseHint(mac)).toBe('Accessibility and Screen Recording are not granted yet. Grant them from the Hermes app on that Mac.')
    const named = parseComputerUseStatus({ ...LIVE, ready: false, can_grant: true })
    expect(named && computerUseHint(named)).toBeNull()
    const ready = parseComputerUseStatus(LIVE)
    expect(ready && computerUseHint(ready)).toBeNull()
  })

  it.each([['a list', []], ['no installed flag', { platform_supported: true }], ['null', null]])('reads %s as no status', (_what, body) => {
    expect(parseComputerUseStatus(body)).toBeNull()
  })
})

describe('the log of a setup', () => {
  it('keeps only the newest run, as Hermes appends each run to one log behind a started line', () => {
    expect(parseSetupRun({ running: true, exit_code: null, lines: ['old failure', '=== tools-post-setup started 2026-11-29T10:00:00 ===', 'first run', '', '=== tools-post-setup started 2026-11-30T09:00:00 ===', 'second run'] }))
      .toEqual({ running: true, exitCode: null, lines: ['second run'] })
  })

  it('drops terminal escapes and blank lines, and reads the exit code only once the run has ended', () => {
    expect(parseSetupRun({ name: 'tools-post-setup', running: true, exit_code: null, pid: 7, lines: ['\u001b[32mDownloading cua-driver\u001b[0m', '', '  ', 'verifying'] }))
      .toEqual({ running: true, exitCode: null, lines: ['Downloading cua-driver', 'verifying'] })
  })

  it('succeeds only with exit code 0 after it stopped', () => {
    expect(setupSucceeded({ running: false, exitCode: 0, lines: [] })).toBe(true)
    expect(setupSucceeded({ running: false, exitCode: 1, lines: [] })).toBe(false)
    expect(setupSucceeded({ running: true, exitCode: null, lines: [] })).toBe(false)
    expect(setupSucceeded({ running: false, exitCode: null, lines: [] })).toBe(false)
  })

  it('is no log when the body does not say whether it runs', () => {
    expect(parseSetupRun({ lines: [] })).toBeNull()
    expect(parseSetupRun(null)).toBeNull()
  })
})

async function launched(answer: HttpAnswer | Error | CallHermes) {
  const clock = manualClock()
  const script = scriptedDialer(WITH_BOTS, { clock })
  const asked: HermesAsk[] = []
  const call: CallHermes = async request => {
    asked.push(request)
    if (typeof answer === 'function') return answer(request)
    if (answer instanceof Error) throw answer
    return answer
  }
  const hermes = openHermes({ call, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const run: typeof hermes.run = async command => {
    const reply = hermes.run(command)
    await clock.advance(5_000)
    return reply
  }
  return { run, asked }
}

describe('reading computer use from Hermes', () => {
  it("asks the bot's profile, with time for the doctor to run", async () => {
    const { run, asked } = await launched({ status: 200, body: LIVE })
    expect(await run({ do: 'computerUse', bot: RAE })).toMatchObject({ ok: true, value: { at: 'installed', ready: true } })
    expect(asked).toEqual([{ method: 'GET', path: '/api/tools/computer-use/status', profile: RAE, ms: 30_000 }])
  })

  it.each<[string, HttpAnswer | Error, string, string]>([
    ['a Hermes without the route', { status: 404, body: { detail: 'Not Found' } }, 'unsupported', "This Hermes can't say whether computer use is ready."],
    ['a ticket bound to another profile', { status: 403, body: { detail: 'profile_scope_mismatch' } }, 'unsupported', "This Hermes can't say whether computer use is ready."],
    ['a server error', { status: 500, body: null }, 'offline', "Highwing couldn't reach Hermes."],
    ['a body that is no status', { status: 200, body: { ok: true } }, 'offline', "Highwing couldn't reach Hermes."],
    ['no answer', new Error('connect ECONNREFUSED'), 'offline', "Highwing couldn't reach Hermes."]
  ])('refuses in plain words for %s', async (_what, answer, kind, message) => {
    const { run } = await launched(answer)
    expect(await run({ do: 'computerUse', bot: RAE })).toEqual({ ok: false, refusal: { kind, message } })
  })
})

describe('starting a setup on Hermes', () => {
  it("posts the key for the bot's profile, as the official app does", async () => {
    const { run, asked } = await launched({ status: 200, body: { ok: true, pid: 4242, name: 'tools-post-setup', key: 'cua_driver' } })
    expect(await run({ do: 'startToolsetSetup', bot: RAE, toolset: 'computer_use', key: 'cua_driver' })).toEqual({ ok: true, value: undefined })
    expect(asked).toEqual([{ method: 'POST', path: '/api/tools/toolsets/computer_use/post-setup', profile: RAE, json: { key: 'cua_driver' }, ms: 30_000 }])
  })

  it.each<[string, HttpAnswer | Error, string, string]>([
    ['a Hermes without the route', { status: 404, body: null }, 'unsupported', "This Hermes can't install tools from Highwing."],
    ['a key Hermes does not know', { status: 400, body: { detail: 'Unknown post-setup key: nope' } }, 'rejected', 'Unknown post-setup key: nope.'],
    ['a spawn that failed', { status: 500, body: { detail: 'Failed to run post-setup: boom' } }, 'rejected', 'Failed to run post-setup: boom.'],
    ['a server error with no words', { status: 502, body: null }, 'offline', "Highwing couldn't reach Hermes. The setup for computer_use didn't start."],
    ['no answer', new Error('connect ECONNREFUSED'), 'offline', "Highwing couldn't reach Hermes. The setup for computer_use didn't start."]
  ])('refuses in plain words for %s', async (_what, answer, kind, message) => {
    const { run } = await launched(answer)
    expect(await run({ do: 'startToolsetSetup', bot: RAE, toolset: 'computer_use', key: 'cua_driver' })).toEqual({ ok: false, refusal: { kind, message } })
  })
})

describe('reading the setup log from Hermes', () => {
  it('asks for 300 lines, as the official app does, and answers whether it runs', async () => {
    const { run, asked } = await launched({ status: 200, body: { name: 'tools-post-setup', running: true, exit_code: null, pid: 4242, lines: ['Downloading cua-driver'] } })
    expect(await run({ do: 'toolsetSetup', bot: RAE })).toEqual({ ok: true, value: { running: true, exitCode: null, lines: ['Downloading cua-driver'] } })
    expect(asked).toEqual([{ method: 'GET', path: '/api/actions/tools-post-setup/status?lines=300', profile: RAE, ms: 30_000 }])
  })

  it('refuses for a Hermes without the route and for a body that is no log', async () => {
    expect(await (await launched({ status: 404, body: null })).run({ do: 'toolsetSetup', bot: RAE })).toMatchObject({ ok: false, refusal: { kind: 'unsupported' } })
    expect(await (await launched({ status: 200, body: { lines: [] } })).run({ do: 'toolsetSetup', bot: RAE })).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
  })
})

const SETUP = { lines: ['Downloading cua-driver 0.52.0', 'Unpacking', 'Installed cua-driver'], polls: 2, exitCode: 0, after: { ...LIVE, ready: true } }

describe('computer use against the fixture’s Hermes', () => {
  const hermes = (setup: typeof SETUP | null = SETUP, status: Record<string, unknown> = MISSING) =>
    launched(fixtureCall({ toolsets: [{ name: 'computer_use', label: 'Computer Use', platform: 'cli', enabled: false }], computerUse: { status, ...(setup === null ? {} : { setup }) } }, null))

  it('installs on Install: the log grows over its reads, ends with exit code 0, and the status then reads ready', async () => {
    const { run } = await hermes()
    expect(await run({ do: 'computerUse', bot: RAE })).toEqual({ ok: true, value: { at: 'missing' } })
    expect(await run({ do: 'toolsetSetup', bot: RAE })).toEqual({ ok: true, value: { running: false, exitCode: null, lines: [] } })
    expect(await run({ do: 'startToolsetSetup', bot: RAE, toolset: 'computer_use', key: 'cua_driver' })).toMatchObject({ ok: true })
    const reads = []
    for (let at = 0; at < 3; at += 1) reads.push(await run({ do: 'toolsetSetup', bot: RAE }))
    expect(reads).toEqual([
      { ok: true, value: { running: true, exitCode: null, lines: ['Downloading cua-driver 0.52.0'] } },
      { ok: true, value: { running: true, exitCode: null, lines: ['Downloading cua-driver 0.52.0', 'Unpacking'] } },
      { ok: true, value: { running: false, exitCode: 0, lines: SETUP.lines } }
    ])
    expect(await run({ do: 'computerUse', bot: RAE })).toMatchObject({ ok: true, value: { at: 'installed', ready: true } })
  })

  it('shows a second run with its own lines only', async () => {
    const { run } = await hermes()
    const install = () => run({ do: 'startToolsetSetup', bot: RAE, toolset: 'computer_use', key: 'cua_driver' })
    await install()
    for (let at = 0; at < 3; at += 1) await run({ do: 'toolsetSetup', bot: RAE })
    await install()
    expect(await run({ do: 'toolsetSetup', bot: RAE })).toEqual({ ok: true, value: { running: true, exitCode: null, lines: ['Downloading cua-driver 0.52.0'] } })
  })

  it('starts the install when computer use is switched on with the driver missing, and says so in the switch reply', async () => {
    const { run } = await hermes()
    expect(await run({ do: 'setToolset', bot: RAE, name: 'computer_use', enabled: true })).toEqual({ ok: true, value: { name: 'computer_use', enabled: true, setup: 'cua_driver' } })
    expect(await run({ do: 'toolsetSetup', bot: RAE })).toMatchObject({ ok: true, value: { running: true } })
  })

  it('starts nothing when the driver is installed, or when switched off', async () => {
    const installed = await hermes(SETUP, LIVE)
    expect(await installed.run({ do: 'setToolset', bot: RAE, name: 'computer_use', enabled: true })).toMatchObject({ ok: true, value: { setup: null } })
    const missing = await hermes()
    expect(await missing.run({ do: 'setToolset', bot: RAE, name: 'computer_use', enabled: false })).toMatchObject({ ok: true, value: { setup: null } })
  })

  it('has nothing to install with when the script gives no setup', async () => {
    const { run } = await hermes(null)
    expect(await run({ do: 'startToolsetSetup', bot: RAE, toolset: 'computer_use', key: 'cua_driver' })).toMatchObject({ ok: false, refusal: { kind: 'unsupported' } })
  })
})
