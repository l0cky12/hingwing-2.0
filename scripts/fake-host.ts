/**
 * Runs the fake Hermes machine for a verify run: `tsx scripts/fake-host.ts <scenario> <fixture> [hold] [--hermes-ms <n>]`.
 * It prints one JSON line naming the bin directory of the fake tools, then serves until SIGTERM or SIGINT, which remove that directory.
 * The gateway behind it plays `fixture` at its recorded pace, and appends each frame it is sent, masked, to the file
 * `HIGHWING_FIXTURE_CALLS` names, and each request its HTTP listener serves. A fixture with `files` also serves Hermes's download route there.
 */
import { appendFileSync } from 'node:fs'
import { fakeHost, FAKE_HOST, SCENARIOS, type Hold, type ScenarioName } from '../packages/hermes/src/testing/fake-host'
import { loadFixture, maskedFrame } from '../packages/hermes/src/testing/fixture'
import { RING_FRAMES, ScriptedGateway } from '../packages/hermes/src/testing/gateway'
import { loopback, type HttpAsked } from '../packages/hermes/src/testing/loopback'
import { systemClock } from '../packages/hermes/src/wire/link'

const HOLDS: readonly Hold[] = ['tailscale', 'ssh', 'attach', 'relay']

const argv = process.argv.slice(2)
const msAt = argv.indexOf('--hermes-ms')
const hermesMs = msAt === -1 ? undefined : Number(argv.splice(msAt, 2)[1])
const [scenario, fixture, hold] = argv
if (
  scenario === undefined || !Object.hasOwn(SCENARIOS, scenario) || fixture === undefined || (hold !== undefined && !HOLDS.includes(hold as Hold)) ||
  (hermesMs !== undefined && !(Number.isInteger(hermesMs) && hermesMs >= 0))
) {
  console.error(`usage: fake-host.ts <${Object.keys(SCENARIOS).join('|')}> <fixture> [${HOLDS.join('|')}] [--hermes-ms <n>]`)
  process.exit(2)
}

const calls = process.env.HIGHWING_FIXTURE_CALLS
const logged = (frame: unknown) => void (calls && appendFileSync(calls, `${JSON.stringify(maskedFrame(frame))}\n`))
const gateway = new ScriptedGateway(loadFixture(fixture), { clock: systemClock, timing: 'recorded', ringFrames: RING_FRAMES, drop: null, onReceived: logged })
const asFrame = ({ method, path, query, profile }: HttpAsked) => ({ jsonrpc: '2.0', method: `${method} ${path}`, params: { ...query, profile } })
const host = await fakeHost(scenario as ScenarioName, await loopback(gateway, systemClock, asked => logged(asFrame(asked))), {
  ...(hold === undefined ? {} : { holdAt: hold as Hold }), ...(hermesMs === undefined ? {} : { hermesMs })
})
const stop = () => void host.close().then(() => process.exit(0))
// Before the line that says the host is up: a caller may signal as soon as it reads it.
process.once('SIGTERM', stop).once('SIGINT', stop)
console.log(JSON.stringify({ bin: host.bin, host: FAKE_HOST }))
