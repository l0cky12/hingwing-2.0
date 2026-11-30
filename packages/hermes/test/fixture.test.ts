import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { BotId } from '../src/domain/bots'
import type { RoutineId } from '../src/domain/routines'
import { jobPath, triggerPath } from '../src/domain/routine-edits'
import { parseRoutineRuns, runsPath } from '../src/domain/runs'
import { BOARD_PATH, taskPath } from '../src/domain/tasks'
import type { FixtureRoutes } from '../src/testing/calls'
import { type FixtureStep, fixtureCall, loadFixture } from '../src/testing/fixture'
import { checkParams } from '../src/testing/params'
import type { CallHermes } from '../src/wire/link'
import { GATEWAY_EVENT_TYPES } from '../src/wire/contract.generated'
import { parseCronJob } from '../src/wire/parse'
import { tempDir } from '../../../scripts/temp-dir'

const ERRAND = fileURLToPath(new URL('../../../fixtures/errand.jsonl', import.meta.url))

/** Event types the canonical gateway sends that the generated contract leaves out. */
const HAND_TYPED = ['approval.request', 'approval.settled', 'clarify.request', 'clarify.settled', 'session.replay_gap', 'session.updated']
/** Published by `TurnRunner._step_callback_sync` (gateway/run_turn_progress.py:1092) and declared nowhere in 0.23.3. */
const UNDECLARED = ['agent.step']
const KNOWN_TYPES = new Set<string>([...GATEWAY_EVENT_TYPES, ...HAND_TYPED, ...UNDECLARED])

/** The keys `SessionEvents.publish` puts on an event's params: the execution stamp, then the frame's own. */
const ENVELOPE_KEYS = new Set(['authority_epoch', 'execution_generation', 'admission_id', 'type', 'session_id', 'payload', 'replay_epoch', 'seq'])

interface EventParams {
  readonly type: string
  readonly session_id?: string
  readonly seq?: number
  readonly replay_epoch?: string
  readonly payload: Record<string, unknown>
}

const fixture = loadFixture(ERRAND)
const pushes = fixture.steps.flatMap(step => ('push' in step ? [step.push as { jsonrpc: string; method: string; params: EventParams }] : []))
const events = pushes.map(frame => frame.params)
const awaits = fixture.steps.filter((step): step is Extract<FixtureStep, { await: string }> => 'await' in step)

describe('the errand fixture', () => {
  it('loads with a header for a new session', () => {
    expect(fixture.header).toMatchObject({ fixture: 1, hermes: '0.23.3', source: 'generated', stored: [] })
    expect(pushes.length).toBeGreaterThan(30)
  })

  it('pushes only canonical event notifications', () => {
    for (const frame of pushes) {
      expect(Object.keys(frame).sort()).toEqual(['jsonrpc', 'method', 'params'])
      expect(frame).toMatchObject({ jsonrpc: '2.0', method: 'event' })
      expect(KNOWN_TYPES, frame.params.type).toContain(frame.params.type)
      expect([...Object.keys(frame.params)].filter(key => !ENVELOPE_KEYS.has(key)), frame.params.type).toEqual([])
      expect(frame.params.payload).toBeTypeOf('object')
    }
  })

  it('stamps every session event with the session, a seq one past the last and one replay epoch', () => {
    const [first] = events
    expect(first?.replay_epoch).toMatch(/^[0-9a-f]{32}$/)
    events.forEach((event, index) => {
      expect(event.session_id, event.type).toBe(fixture.header.sessionId)
      expect(event.replay_epoch, event.type).toBe(first?.replay_epoch)
      expect(event.seq, event.type).toBe(index + 1)
    })
  })

  it('records every call with the key set the gateway accepts', () => {
    expect(awaits.map(step => step.await)).toEqual(['prompt.submit', 'approval.respond'])
    for (const step of awaits) expect(checkParams(step.await, step.params), step.await).toEqual([])
  })

  it('answers the approval with the prompt\'s own id and generation, then settles it', () => {
    const request = events.find(event => event.type === 'approval.request')
    const answer = awaits.find(step => step.await === 'approval.respond')
    expect(answer?.params).toEqual({
      session_id: fixture.header.sessionId, choice: 'once',
      prompt_id: request?.payload.prompt_id, execution_generation: request?.payload.execution_generation
    })
    const afterAnswer = fixture.steps.slice(fixture.steps.indexOf(answer as FixtureStep) + 1)
    expect(afterAnswer.find(step => 'push' in step)).toMatchObject({
      push: { params: { type: 'approval.settled', payload: { prompt_id: request?.payload.prompt_id } } }
    })
  })

  it('ends the turn with a completion receipt, then the stored rows', () => {
    const complete = events.find(event => event.type === 'message.complete')
    expect(complete?.payload).toMatchObject({ status: 'complete', persisted_turn: { complete: true } })
    expect(fixture.steps.at(-1)).toHaveProperty('stored')
  })
})

/**
 * Each row is a call and the answer of Hermes 0.23.3's own `canonical_param_problems`
 * (`tui_gateway/contracts/registry.py:154`), run with Hermes's interpreter.
 */
const DISPATCHER_VERDICTS: readonly (readonly [string, Record<string, unknown>, readonly string[]])[] = [
  ['prompt.submit', { session_id: 's' }, []],
  ['prompt.submit', {}, []],
  ['prompt.submit', { session_id: 's', text: 1 }, ['text']],
  ['prompt.submit', { session_id: 's', text: 'x', bogus: 1 }, ['bogus']],
  ['prompt.submit', { session_id: 's', text: 'x', queued: 'yes' }, []],
  ['prompt.submit', { session_id: 's', text: 'x', queued: 1 }, []],
  ['prompt.submit', { session_id: 's', text: 'x', attachments: [{ x: 1 }] }, ['attachments.0.x']],
  ['approval.respond', { session_id: 's' }, []],
  ['approval.respond', { session_id: 's', execution_generation: '1', prompt_id: 'p', choice: 'once' }, []],
  ['approval.respond', { session_id: 's', execution_generation: 'x', prompt_id: 'p', choice: 'once' }, ['execution_generation']],
  ['approval.respond', { session_id: 's', execution_generation: true, prompt_id: 'p', choice: 'once' }, []],
  ['approval.respond', { session_id: 's', execution_generation: 1.5, prompt_id: 'p', choice: 'once', all: true }, ['execution_generation', 'all']],
  ['session.create', { source: 'nope' }, ['source']],
  ['session.create', { source: 'gui', cwd: 3, cwd_explicit: true }, ['cwd']],
  ['session.create', {}, []],
  ['session.create', { client: { name: 'a', version: 'b' } }, []],
  ['session.create', { client: { name: 'a', version: 'b', zzz: 1 } }, ['client.zzz']],
  ['clarify.respond', { session_id: 's' }, ['execution_generation', 'prompt_id', 'answer']],
  ['clarify.respond', { session_id: 's', execution_generation: 'x', prompt_id: 'p', answer: 3 }, []],
  ['session.detach', { session_id: 's', subscription_id: 5, x: 1 }, ['x']],
  ['session.resume', { session_id: 5 }, ['session_id']],
  ['session.resume', {}, []],
  ['session.events.since', { last_seen: 1 }, []],
  ['session.events.since', { session_id: 's', last_seen: '1' }, []],
  ['session.interrupt', { session_id: 's' }, []],
  ['runtime.describe', { a: 1 }, ['a']]
]

describe('checkParams', () => {
  it.each(DISPATCHER_VERDICTS)('%s %j is refused for %j, as the gateway\'s dispatcher refuses it', (method, params, refused) => {
    expect([...(checkParams(method, params) ?? ['undeclared'])].sort()).toEqual([...refused].sort())
  })

  it('leaves a missing key on a method the sidecar shares to the handler, and refuses a bad value', () => {
    expect(checkParams('prompt.submit', { session_id: 's' })).toEqual([])
    expect(checkParams('approval.respond', { session_id: 's', choice: 7 })).toEqual(['choice'])
  })

  it('refuses params that are not an object', () => {
    expect(checkParams('session.resume', ['s'])).toEqual(['params'])
  })

  it('checks nothing on a method only the sidecar declares, and knows no method the contract does not declare', () => {
    expect(checkParams('client.capabilities', { server_requests: true, anything: 1 })).toEqual([])
    expect(checkParams('approval.answer', {})).toBeUndefined()
  })
})

describe('loadFixture', () => {
  const write = (lines: readonly unknown[]) => {
    const path = join(tempDir('fixture-'), 'bad.jsonl')
    writeFileSync(path, lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n')
    return path
  }
  const header = { fixture: 1, hermes: '0.23.3', source: 'generated', sessionId: 's', describe: {}, list: {}, stored: [] }

  it('names the line of a step that is not JSON', () => {
    const path = write([header, { at: 0, stored: [] }, '{"at": 1, "push"'])
    expect(() => loadFixture(path)).toThrow(`${path}:3: not JSON`)
  })

  it('takes the warnings a create answers with as a list of strings', () => {
    expect(loadFixture(write([{ ...header, createWarnings: ['A step failed.'] }])).header.createWarnings).toEqual(['A step failed.'])
    expect(loadFixture(write([header])).header).not.toHaveProperty('createWarnings')
    const path = write([{ ...header, createWarnings: 'A step failed.' }])
    expect(() => loadFixture(path)).toThrow(`${path}:1: "createWarnings" must be a list of strings`)
  })

  it("takes every bot's command rules as two lists of strings, and whether the install is managed", () => {
    const rules = { allow: ['podman *'], deny: ['git push --force*'], locked: true }
    expect(loadFixture(write([{ ...header, rules }])).header.rules).toEqual(rules)
    expect(loadFixture(write([{ ...header, rules: { deny: [] } }])).header.rules).toEqual({ deny: [] })
    expect(loadFixture(write([header])).header).not.toHaveProperty('rules')
    for (const bad of [{ deny: [7] }, { allow: 'ls' }, { locked: 'yes' }, { ask: [] }, ['ls'], 'ls']) {
      const path = write([{ ...header, rules: bad }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: "rules" must be { allow?, deny?, locked? }`)
    }
  })

  it("takes each bot's persona as text, and the title of a clash as words", () => {
    const loaded = loadFixture(write([{ ...header, souls: { rae: 'You write.' }, configureClash: 'Robin' }])).header
    expect([loaded.souls, loaded.configureClash]).toEqual([{ rae: 'You write.' }, 'Robin'])
    const souls = write([{ ...header, souls: { rae: 7 } }])
    expect(() => loadFixture(souls)).toThrow(`${souls}:1: "souls" must map a profile to its persona`)
    const clash = write([{ ...header, configureClash: ' ' }])
    expect(() => loadFixture(clash)).toThrow(`${clash}:1: "configureClash" must be the title another client writes`)
  })

  it("reads each bot's own memory under profiles, and refuses a profile whose entries are not memory entries", () => {
    const memory = { entries: [], profiles: { rae: { entries: [{ file: 'MEMORY.md', text: 'Likes lists.' }], limits: { memory: 90 } } } }
    expect(loadFixture(write([{ ...header, memory }])).header.memory).toEqual(memory)
    const path = write([{ ...header, memory: { entries: [], profiles: { rae: { entries: [{ file: 'NOTES.md', text: 'x' }] } } } }])
    expect(() => loadFixture(path)).toThrow(`${path}:1: "memory" must be`)
  })

  it('keeps a memory cap of 0 and an entry that is only a byte-order mark, as Hermes keeps both', () => {
    const memory = { entries: [{ file: 'USER.md', text: '\ufeff' }], limits: { memory: 0 } }
    expect(loadFixture(write([{ ...header, memory }])).header.memory).toEqual(memory)
  })

  it('keeps the account usage, usage bars and insights replies a file cans, and refuses one that is not an object', () => {
    const replies = { accountUsage: { lines: ['Acme Pro'], nous_route: false }, usageBars: { available: false }, insights: { days: 30, sessions: 4, messages: 9 } }
    expect(loadFixture(write([{ ...header, ...replies }])).header).toMatchObject(replies)
    expect(Object.keys(loadFixture(write([header])).header)).not.toContain('accountUsage')
    const path = write([{ ...header, accountUsage: ['Acme Pro'] }])
    expect(() => loadFixture(path)).toThrow(`${path}:1: "accountUsage" must be a session.account_usage reply`)
  })

  it('reads the memory entries a learning call answers, and refuses any other shape', () => {
    const memory = { entries: [{ file: 'MEMORY.md', text: 'Prefers short answers.' }, { file: 'USER.md', text: 'Lives in Lisbon.' }], limits: { memory: 40 } }
    expect(loadFixture(write([{ ...header, memory }])).header.memory).toEqual(memory)
    expect(loadFixture(write([header])).header).not.toHaveProperty('memory')
    for (const value of [{ entries: [{ file: 'NOTES.md', text: 'x' }] }, { entries: [{ file: 'MEMORY.md', text: ' ' }] }, { entries: [], limits: { disk: 1 } }, { entries: [], limits: { memory: -1 } }]) {
      const path = write([{ ...header, memory: value }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: "memory" must be { entries, limits? } with each entry { file: "MEMORY.md" or "USER.md", text } and limits { memory?, user? }`)
    }
  })

  it('reads what image.generate, llm.oneshot and the pet calls answer and the words a picture write fails with, and refuses any other shape', () => {
    const images = { available: true, picture: 'data:image/png;base64,iVBORw0K', delay_ms: 1200 }
    const pets = { pets: [{ slug: 'tabby' }], thumbs: { tabby: 'data:image/png;base64,iVBORw0K' } }
    const oneshot = { text: 'Invoices sorted', delay_ms: 800 }
    expect(loadFixture(write([{ ...header, images, pets, oneshot, assetFails: 'disk full' }])).header).toMatchObject({ images, pets, oneshot, assetFails: 'disk full' })
    const pictures = { research: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('base64')}` }
    const runtimeCheck = { ok: false, provider: 'acme', error: 'No usable credentials found for acme.' }
    expect(loadFixture(write([{ ...header, pictures, runtimeCheck }])).header).toMatchObject({ pictures, runtimeCheck })
    expect(Object.keys(loadFixture(write([header])).header)).not.toContain('images')
    for (const [key, value, words] of [
      ['images', { picture: 'x' }, '"images" must be { available, picture?, error?, delay_ms? }'],
      ['images', { available: true, delay_ms: -1 }, '"images" must be { available, picture?, error?, delay_ms? }'],
      ['pets', { pets: [], thumbs: {}, refused_once: 'tabby' }, '"pets" must be { pets, thumbs, delay_ms?, refused_once? } with "thumbs" mapping a slug to a data URL'],
      ['pets', { pets: [], thumbs: { tabby: 7 } }, '"pets" must be { pets, thumbs, delay_ms?, refused_once? } with "thumbs" mapping a slug to a data URL'],
      ['assetFails', ' ', '"assetFails" must be the words a failed write gives'],
      ['pictures', { research: 'not a picture' }, '"pictures" must map a profile to a PNG, JPEG or WebP data URL'],
      ['runtimeCheck', { error: 'no key' }, '"runtimeCheck" must be { ok, provider?, model?, error? }'],
      ['runtimeCheck', { ok: false, error: 7 }, '"runtimeCheck" must be { ok, provider?, model?, error? }'],
      ['oneshot', { text: 7 }, '"oneshot" must be { text?, error?, delay_ms? }'],
      ['oneshot', { delay_ms: 'soon' }, '"oneshot" must be { text?, error?, delay_ms? }'],
      ['connectors', { catalog: [], accounts: [], signInUrl: 'not a url' }, '"connectors" must be { catalog, accounts, signInUrl } with a unique slug on every app and an http(s) sign-in page']
    ] as const) {
      const path = write([{ ...header, [key]: value }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: ${words}`)
    }
  })

  it('reads a connectors board and leaves it off a header that has none', () => {
    const connectors = JSON.parse(readFileSync(fileURLToPath(new URL('../../../fixtures/connectors/two.json', import.meta.url)), 'utf8'))
    expect(loadFixture(write([{ ...header, connectors }])).header.connectors).toEqual(connectors)
    expect(loadFixture(write([header])).header).not.toHaveProperty('connectors')
  })

  it("reads each profile's password managers, and refuses a manager it does not know or a seed of another shape", () => {
    const vault = { default: { bitwarden: { installed: true, password: 'pw', logins: ['github.com'] } }, research: {} }
    expect(loadFixture(write([{ ...header, vault }])).header.vault).toEqual(vault)
    const words = '"vault" must map a profile to { onepassword?, bitwarden? }, each { installed, enabled?, unlocked?, logins?, password?, refuses?, token?, listFails? }'
    for (const value of [{ default: { keeper: { installed: true } } }, { default: { bitwarden: { enabled: true } } }, { default: { bitwarden: { installed: true, master: 'pw' } } }]) {
      const path = write([{ ...header, vault: value }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: ${words}`)
    }
  })

  it('refuses a header whose profiles are not a profiles.list reply', () => {
    const path = write([{ ...header, profiles: [{ name: 'default' }] }])
    expect(() => loadFixture(path)).toThrow(`${path}:1: "profiles" must be a profiles.list reply with "profiles"`)
    expect(loadFixture(write([{ ...header, profiles: { profiles: [] } }])).header.profiles).toEqual({ profiles: [] })
  })

  it('reads what the sockets reach and whether the home bot has a Bot Chat, and refuses any other value', () => {
    expect(loadFixture(write([{ ...header, reach: 'profile', homeBotChat: false }])).header).toMatchObject({ reach: 'profile', homeBotChat: false })
    expect(loadFixture(write([header])).header).not.toHaveProperty('reach')
    const reach = write([{ ...header, reach: 'everything' }])
    expect(() => loadFixture(reach)).toThrow(`${reach}:1: "reach" must be "host" or "profile"`)
    const chat = write([{ ...header, homeBotChat: 'no' }])
    expect(() => loadFixture(chat)).toThrow(`${chat}:1: "homeBotChat" must be true or false`)
  })

  it('reads the media an image loader answers with, and refuses a value that is not base64 text', () => {
    expect(loadFixture(write([{ ...header, media: { 'https://example.com/c.png': 'iVBORw0K' } }])).header.media).toEqual({ 'https://example.com/c.png': 'iVBORw0K' })
    expect(loadFixture(write([header])).header).not.toHaveProperty('media')
    for (const media of [['x'], 'x', { '/tmp/a.png': 1 }]) {
      const path = write([{ ...header, media }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: "media" must map a url or path to base64 bytes`)
    }
  })

  describe('kanban', () => {
    const kanban = { board: { columns: [{ name: 'running', tasks: [{ id: 't_1', title: 'Sweep' }] }] }, tasks: { t_1: { events: [], runs: [] } } }

    it('reads the kanban replies, and refuses a board the app could not read or tasks that are not by id', () => {
      expect(loadFixture(write([{ ...header, kanban }])).header.kanban).toEqual(kanban)
      expect(loadFixture(write([header])).header).not.toHaveProperty('kanban')
      for (const bad of [[], 'x', { board: kanban.board }, { board: { columns: 'x' }, tasks: {} }, { board: kanban.board, tasks: [] }]) {
        const path = write([{ ...header, kanban: bad }])
        expect(() => loadFixture(path)).toThrow(`${path}:1: "kanban" must be { board, tasks }`)
      }
    })

    it('answers the board, a card by its path, and a 404 for any other path', async () => {
      const call = fixtureCall({ kanban }, null)
      const get = (path: string) => call({ method: 'GET', path, profile: null })
      expect(await get(BOARD_PATH)).toEqual({ status: 200, body: kanban.board })
      expect(await get(taskPath('t_1'))).toEqual({ status: 200, body: kanban.tasks.t_1 })
      expect(await get(taskPath('t_9'))).toMatchObject({ status: 404 })
      expect(await get('/api/status')).toMatchObject({ status: 404 })
    })

    it('answers 404 to every path when the fixture has no kanban, as a Hermes without the plugin does', async () => {
      expect(await fixtureCall({}, null)({ method: 'GET', path: BOARD_PATH, profile: null })).toMatchObject({ status: 404 })
    })
  })

  describe("a routine's run history", () => {

    const fixtureFile = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../fixtures/${name}`, import.meta.url)), 'utf8')) as Record<string, unknown>

    const getter = (routes: FixtureRoutes) => (path: string, profile: string | null = null) => fixtureCall(routes, null)({ method: 'GET', path, profile })
    const cron = { jobs: [], profiles: { rae: [{ job_id: 'a1' }, { job_id: 'b2' }] }, history: { a1: { runs: [{ id: 's1' }], limit: 20 } } }

    it('reads the history of a listed job, and refuses one of a job no store lists or one that is not an object', () => {
      expect(loadFixture(write([{ ...header, cron }])).header.cron).toEqual(cron)
      for (const history of [{ zz: {} }, [], 'x']) {
        const path = write([{ ...header, cron: { ...cron, history } }])
        expect(() => loadFixture(path)).toThrow(`${path}:1: "cron" must be { jobs, profiles?, unscoped?, runs?, history?, rest? }`)
      }
    })

    it("answers a job's runs reply whatever profile and limit the path asks for, and 404 for a job with no history, as an older Hermes does", async () => {
      const read = getter({ cron })
      expect(await read(runsPath('a1' as RoutineId), 'rae')).toEqual({ status: 200, body: cron.history.a1 })
      expect(await read('/api/cron/jobs/a1/runs')).toEqual({ status: 200, body: cron.history.a1 })
      expect(await read(runsPath('b2' as RoutineId), 'rae')).toMatchObject({ status: 404 })
      expect(await read(runsPath('constructor' as RoutineId), 'rae')).toMatchObject({ status: 404 })
      expect(await read('/api/cron/jobs/%E0%A4%A/runs')).toMatchObject({ status: 404 })
      expect(await read('/api/cron/jobs/a1')).toMatchObject({ status: 404 })
      expect(await getter({})(runsPath('a1' as RoutineId), 'rae')).toMatchObject({ status: 404 })
    })

    it('serves the kanban and the history side by side', async () => {
      const kanban = { board: { columns: [] }, tasks: {} }
      const read = getter({ kanban, cron })
      expect(await read(BOARD_PATH)).toEqual({ status: 200, body: kanban.board })
      expect(await read(runsPath('a1' as RoutineId), 'rae')).toMatchObject({ status: 200 })
    })

    it("keeps fixtures/cron/runs.json readable by the parser: one run of each kind, with none of a row's private columns", async () => {
      const loaded = loadFixture(write([{ ...header, cron: fixtureFile('cron/runs.json') }])).header.cron!
      const answer = await getter({ cron: loaded })(runsPath('4f1c2a9e0b7d' as RoutineId), 'rae')
      const runs = parseRoutineRuns(answer.body)
      expect(runs?.map(run => [run.outcome.is, run.seconds, run.chat])).toEqual([
        ['running', null, 'local-0201'], ['succeeded', 42, 'local-0202'], ['failed', 180, 'local-0203'], ['cancelled', 7, 'local-0204'], ['failed', null, null]
      ])
      expect(JSON.stringify(runs)).not.toMatch(/chat-77c1|user-4821|origin|You are Rae/)
    })

    it("gives every run that has a chat a chat of Rae's in fixtures/profiles/rae-runs.json, so Open run opens something", async () => {
      const loaded = loadFixture(write([{ ...header, cron: fixtureFile('cron/runs.json') }])).header.cron!
      const answer = await getter({ cron: loaded })(runsPath('4f1c2a9e0b7d' as RoutineId), 'rae')
      const chats = (fixtureFile('profiles/rae-runs.json').chats as { rae: { id: string }[] }).rae.map(chat => chat.id)
      expect(parseRoutineRuns(answer.body)?.flatMap(run => (run.chat === null ? [] : [run.chat]))).toEqual(chats)
    })
  })

  describe("a routine's REST routes", () => {
    const fixtureFile = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../fixtures/${name}`, import.meta.url)), 'utf8')) as Record<string, unknown>
    const A1 = 'a1' as RoutineId
    const RAE = 'rae' as BotId
    const JOB = { id: 'a1', name: 'Digest', schedule_display: 'every 30m', state: 'scheduled', enabled: true }
    const cron = {
      jobs: [], profiles: { rae: [{ job_id: 'a1' }, { job_id: 'b2' }] },
      rest: {
        a1: {
          trigger: { status: 200, body: JOB }, trigger_ms: 30,
          reschedule: { 'every 30m': { status: 200, body: JOB }, 'every banana': { status: 400, body: { detail: "Invalid duration: 'banana'." } } }
        }
      }
    }

    it('reads the answers of a listed job, and refuses one of a job no store lists or an answer that is no status and body', () => {
      expect(loadFixture(write([{ ...header, cron }])).header.cron).toEqual(cron)
      const bad = [
        { zz: {} }, [], 'x', { a1: 'x' }, { a1: { trigger: { status: 200 } } }, { a1: { trigger: { status: 99, body: {} } } }, { a1: { trigger_ms: -1 } },
        { a1: { reschedule: { 'every 30m': 'x' } } }, { a1: { reschedule: [] } }
      ]
      for (const rest of bad) {
        const path = write([{ ...header, cron: { ...cron, rest } }])
        expect(() => loadFixture(path), JSON.stringify(rest)).toThrow(`${path}:1: "cron" must be { jobs, profiles?, unscoped?, runs?, history?, rest? }`)
      }
    })

    it("answers a POST of the trigger route with the job's answer once its delay has passed", async () => {
      const write = fixtureCall({ cron }, null)
      const began = Date.now()
      expect(await write({ method: 'POST', path: triggerPath(A1), profile: RAE, profileIn: 'query', ms: 1000 })).toEqual({ status: 200, body: JOB })
      expect(Date.now() - began).toBeGreaterThanOrEqual(25)
    })

    it('answers a PUT with the answer for the exact schedule text sent, and a 400 with the detail Hermes gives for any other text', async () => {
      const write = fixtureCall({ cron }, null)
      const put = (schedule: string) => write({ method: 'PUT', path: jobPath(A1), profile: RAE, profileIn: 'query', json: { updates: { schedule } }, ms: 1000 })
      expect(await put('every 30m')).toEqual({ status: 200, body: JOB })
      expect(await put('every banana')).toEqual({ status: 400, body: { detail: "Invalid duration: 'banana'." } })
      expect(await put('every 30m ')).toMatchObject({ status: 400, body: { detail: expect.stringContaining("Invalid schedule 'every 30m '.") } })
      expect(await put('constructor')).toMatchObject({ status: 400 })
    })

    it('answers 404 Not Found to every write its script holds no answer for', async () => {
      const write = fixtureCall({ cron: { ...cron, rest: { a1: { trigger: { status: 200, body: JOB } }, b2: { reschedule: { x: { status: 200, body: JOB } } } } } }, null)
      const missing = { status: 404, body: { detail: 'Not Found' } }
      expect(await write({ method: 'PUT', path: jobPath(A1), profile: RAE, profileIn: 'query', json: { updates: { schedule: 'x' } }, ms: 1 }), 'a job with no reschedule answers').toEqual(missing)
      expect(await write({ method: 'POST', path: triggerPath('b2' as RoutineId), profile: RAE, profileIn: 'query', ms: 1 }), 'a job with no trigger answer').toEqual(missing)
      expect(await write({ method: 'POST', path: triggerPath('zz' as RoutineId), profile: RAE, profileIn: 'query', ms: 1 }), 'a job with no entry').toEqual(missing)
      expect(await write({ method: 'POST', path: '/api/status', profile: null, ms: 1 })).toEqual(missing)
      expect(await write({ method: 'PUT', path: triggerPath(A1), profile: RAE, profileIn: 'query', json: {}, ms: 1 }), 'the wrong method').toEqual(missing)
      expect(await fixtureCall({}, null)({ method: 'POST', path: triggerPath(A1), profile: RAE, profileIn: 'query', ms: 1 })).toEqual(missing)
    })

    it('answers 422, as FastAPI does, to a PUT whose body is not an update', async () => {
      expect(await fixtureCall({ cron }, null)({ method: 'PUT', path: jobPath(A1), profile: RAE, profileIn: 'query', json: { schedule: 'every 30m' }, ms: 1 })).toMatchObject({ status: 422 })
    })

    it('keeps fixtures/cron/edits.json readable: the two jobs of two-jobs.json with an empty run list each, each answer a job the parser reads, and a paused job staying paused', async () => {
      const edits = fixtureFile('cron/edits.json')
      const { rest, ...stores } = edits
      const { history, ...jobs } = stores
      expect(jobs).toEqual(fixtureFile('cron/two-jobs.json'))
      expect(Object.keys(history as object)).toEqual(['4f1c2a9e0b7d', '9a3e6d21c4f8'])
      const loaded = loadFixture(write([{ ...header, cron: edits }])).header.cron!
      const digest = '4f1c2a9e0b7d' as RoutineId
      const backup = '9a3e6d21c4f8' as RoutineId
      expect(Object.keys(rest as object)).toEqual([digest, backup])
      expect(loaded.rest?.[digest]?.trigger_ms, 'Run now waits a moment, as Hermes does while the job runs').toBeGreaterThanOrEqual(2000)
      const quick = { ...loaded, rest: { ...loaded.rest, [digest]: { ...loaded.rest?.[digest], trigger_ms: 0 } } }
      expect(await fixtureCall({ cron: quick }, null)({ method: 'GET', path: runsPath(digest, 1), profile: RAE }), 'the app finds the routes by the run list').toEqual({ status: 200, body: { runs: [], limit: 20 } })
      const write_ = fixtureCall({ cron: quick }, null)
      const ran = await write_({ method: 'POST', path: triggerPath(digest), profile: RAE, profileIn: 'query', ms: 10_000 })
      expect([ran.status, parseCronJob(ran.body)]).toEqual([200, { id: digest, name: 'Morning digest', schedule: '0 9 * * 1-5', paused: false, nextRunAt: '2026-11-30T09:00:00+00:00' }])
      const put = (id: RoutineId, schedule: string) => write_({ method: 'PUT', path: jobPath(id), profile: RAE, profileIn: 'query', json: { updates: { schedule } }, ms: 10_000 })
      expect(parseCronJob((await put(digest, '0 8 * * 1-5')).body)).toEqual({ id: digest, name: 'Morning digest', schedule: '0 8 * * 1-5', paused: false, nextRunAt: '2026-11-30T08:00:00+00:00' })
      expect(parseCronJob((await put(backup, 'every 30m')).body)).toEqual({ id: backup, name: 'Backup check', schedule: 'every 30m', paused: true, nextRunAt: null })
      expect(await put(digest, 'every banana')).toMatchObject({ status: 400 })
      expect(await write_({ method: 'POST', path: triggerPath(backup), profile: RAE, profileIn: 'query', ms: 1 }), 'a paused job has no run now to answer').toMatchObject({ status: 404 })
    })
  })

  describe('taskModels', () => {
    const taskModels = JSON.parse(readFileSync(fileURLToPath(new URL('../../../fixtures/models/side-tasks.json', import.meta.url)), 'utf8')) as { readonly tasks: readonly { readonly task: string }[] }

    it('reads the shipped side tasks, and refuses a header that is not tasks with a key', () => {
      expect(loadFixture(write([{ ...header, taskModels }])).header.taskModels).toEqual(taskModels)
      expect(taskModels.tasks.map(({ task }) => task)).toContain('digest')
      expect(loadFixture(write([header])).header).not.toHaveProperty('taskModels')
      for (const bad of [[], { tasks: {} }, { tasks: [{ provider: 'auto' }] }, { tasks: [], costly: [3] }, { tasks: [], main: 'acme' }, { tasks: [], more: 1 }]) {
        const path = write([{ ...header, taskModels: bad }])
        expect(() => loadFixture(path)).toThrow(`${path}:1: "taskModels" must be { tasks, main?, costly? }`)
      }
    })
  })

  describe('deleteBots', () => {
    const rows = [{ name: 'default', path: '/h', is_default: true }, { name: 'editor', path: '/h/profiles/editor', is_default: false }]
    const registryOf = () => {
      let held = rows
      return { rows: () => held, home: () => 'default', remove: (name: string) => { held = held.filter(row => row.name !== name) } }
    }
    const remove = (call: CallHermes, name: string) => call({ method: 'DELETE', path: `/api/profiles/${name}`, profile: name as BotId })
    const list = (call: CallHermes) => call({ method: 'GET', path: '/api/profiles', profile: null })

    it('reads how a delete answers, and refuses any other word', () => {
      expect(loadFixture(write([{ ...header, deleteBots: 'pending' }])).header.deleteBots).toBe('pending')
      expect(loadFixture(write([header])).header).not.toHaveProperty('deleteBots')
      const path = write([{ ...header, deleteBots: true }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: "deleteBots" must be "settled" or "pending"`)
      expect(loadFixture(write([{ ...header, deleteBots: 'settled', deleteBotsMs: 2500 }])).header.deleteBotsMs).toBe(2500)
      const slow = write([{ ...header, deleteBotsMs: -1 }])
      expect(() => loadFixture(slow)).toThrow(`${slow}:1: "deleteBotsMs" must be a number of ms, 0 or more`)
    })

    it('keeps the bot listed while a slow delete runs, and answers once it is gone', async () => {
      vi.useFakeTimers()
      try {
        const call = fixtureCall({ deleteBots: 'settled', deleteBotsMs: 2500, registry: registryOf() }, null)
        const deleting = remove(call, 'editor')
        await vi.advanceTimersByTimeAsync(2499)
        expect(await list(call)).toEqual({ status: 200, body: { profiles: rows } })
        await vi.advanceTimersByTimeAsync(1)
        expect(await deleting).toMatchObject({ status: 200, body: { ok: true } })
        expect(await list(call)).toEqual({ status: 200, body: { profiles: [rows[0]] } })
      } finally {
        vi.useRealTimers()
      }
    })

    it('lists the profiles, deletes one so the list loses it, and keeps the default profile', async () => {
      const call = fixtureCall({ deleteBots: 'settled', registry: registryOf() }, null)
      expect(await list(call)).toEqual({ status: 200, body: { profiles: rows } })
      expect(await remove(call, 'editor')).toEqual({ status: 200, body: { ok: true, path: '/h/profiles/editor' } })
      expect(await list(call)).toEqual({ status: 200, body: { profiles: [rows[0]] } })
      expect(await remove(call, 'editor'), 'gone already').toEqual({ status: 404, body: { detail: "No profile named 'editor'. See your profiles with: hermes profile list" } })
      expect(await remove(call, 'default')).toMatchObject({ status: 400, body: { detail: expect.stringContaining('Cannot delete the default profile') } })
    })

    it("answers a pending settlement with Hermes's retry command, the profile gone all the same", async () => {
      const call = fixtureCall({ deleteBots: 'pending', registry: registryOf() }, null)
      expect(await remove(call, 'editor')).toEqual({
        status: 200, body: { ok: true, path: '/h/profiles/editor', identity_settled: false, settlement_pending: true, retry_command: 'hermes profile purge-identity editor' }
      })
      expect(await list(call)).toEqual({ status: 200, body: { profiles: [rows[0]] } })
    })

    it('has neither route without the header, as a Hermes older than them', async () => {
      const call = fixtureCall({ registry: registryOf() }, null)
      expect(await list(call)).toEqual({ status: 404, body: { detail: 'No such API endpoint' } })
      expect(await remove(call, 'editor')).toEqual({ status: 405, body: { detail: 'Method Not Allowed' } })
    })
  })

  describe('toolsets', () => {
    const rows = JSON.parse(readFileSync(fileURLToPath(new URL('../../../fixtures/tools/switches.json', import.meta.url)), 'utf8')) as readonly { readonly name: string; readonly enabled: boolean }[]
    const RAE = 'rae' as BotId
    const SAM = 'sam' as BotId
    const put = (call: CallHermes, bot: BotId | null, name: string, enabled: boolean) => call({ method: 'PUT', path: `/api/tools/toolsets/${name}`, profile: bot, profileIn: 'query', json: { enabled } })
    const read = async (call: CallHermes, bot: BotId | null) => (await call({ method: 'GET', path: '/api/tools/toolsets', profile: bot })).body as typeof rows
    const stateOf = (list: typeof rows) => list.map(({ name, enabled }) => `${name}:${enabled ? 'on' : 'off'}`)

    it('reads the rows Hermes sends, and refuses a list that is not rows with a name and a state', () => {
      expect(loadFixture(write([{ ...header, toolsets: rows }])).header.toolsets).toEqual(rows)
      expect(loadFixture(write([header])).header).not.toHaveProperty('toolsets')
      for (const bad of [{}, 'x', [{ name: 'web' }], [{ name: '', enabled: true }], [{ enabled: true }], ['web']]) {
        const path = write([{ ...header, toolsets: bad }])
        expect(() => loadFixture(path)).toThrow(`${path}:1: "toolsets" must be a list of the rows GET /api/tools/toolsets sends`)
      }
    })

    it('lists the rows, and a switch flips the row it names and answers what Hermes does', async () => {
      const ask = fixtureCall({ toolsets: rows }, null)
      expect(stateOf(await read(ask, RAE))).toEqual(['browser:on', 'file:on', 'image_gen:off', 'discord:off'])
      expect(await put(ask, RAE, 'image_gen', true)).toEqual({ status: 200, body: { ok: true, name: 'image_gen', platform: 'cli', enabled: true, post_setup_started: null } })
      expect(await put(ask, RAE, 'discord', true)).toMatchObject({ status: 200, body: { platform: 'discord', enabled: true } })
      expect(await put(ask, RAE, 'browser', false)).toMatchObject({ status: 200, body: { enabled: false } })
      expect(stateOf(await read(ask, RAE))).toEqual(['browser:off', 'file:on', 'image_gen:on', 'discord:on'])
    })

    it('keeps each bot its own copy, taken from the header when the bot is first asked about', async () => {
      const ask = fixtureCall({ toolsets: rows }, null)
      await put(ask, RAE, 'file', false)
      expect(stateOf(await read(ask, SAM))).toEqual(['browser:on', 'file:on', 'image_gen:off', 'discord:off'])
      expect(stateOf(await read(ask, null))).toEqual(['browser:on', 'file:on', 'image_gen:off', 'discord:off'])
      expect(stateOf(await read(ask, RAE))).toEqual(['browser:on', 'file:off', 'image_gen:off', 'discord:off'])
      expect(rows.map(({ enabled }) => enabled), 'the header is left as it was').toEqual([true, true, false, false])
    })

    it('answers 400 for a toolset Hermes does not have, as Hermes does', async () => {
      const ask = fixtureCall({ toolsets: rows }, null)
      expect(await put(ask, RAE, 'nope', true)).toEqual({ status: 400, body: { detail: 'Unknown toolset: nope' } })
      expect(stateOf(await read(ask, RAE))).toEqual(['browser:on', 'file:on', 'image_gen:off', 'discord:off'])
    })

    it('answers 404 to the list and to a switch when the fixture has no toolsets, as a Hermes without the route does', async () => {
      const ask = fixtureCall({}, null)
      expect(await ask({ method: 'GET', path: '/api/tools/toolsets', profile: RAE })).toMatchObject({ status: 404 })
      expect(await put(ask, RAE, 'browser', false)).toMatchObject({ status: 404 })
    })

    it('hears every ask as the frame a gateway call would be, with the bot as its profile', async () => {
      const heard: unknown[] = []
      const ask = fixtureCall({ toolsets: rows }, null, frame => heard.push(frame))
      await read(ask, RAE)
      await put(ask, RAE, 'browser', false)
      await put(ask, null, 'nope', true)
      await ask({ method: 'GET', path: BOARD_PATH, profile: null })
      expect(heard).toEqual([
        { jsonrpc: '2.0', method: 'GET /api/tools/toolsets', params: { profile: 'rae' } },
        { jsonrpc: '2.0', method: 'PUT /api/tools/toolsets/browser', params: { profile: 'rae', enabled: false } },
        { jsonrpc: '2.0', method: 'PUT /api/tools/toolsets/nope', params: { profile: null, enabled: true } },
        { jsonrpc: '2.0', method: `GET ${BOARD_PATH}`, params: { profile: null } }
      ])
    })
  })

  it('reads the attachment limits a run sets, and refuses a limit that is not a number of bytes', () => {
    expect(loadFixture(write([{ ...header, attachLimits: { image: 20000 } }])).header.attachLimits).toEqual({ image: 20000 })
    expect(loadFixture(write([header])).header).not.toHaveProperty('attachLimits')
    for (const attachLimits of [{ image: 0 }, { file: '1' }, { pdf: 10 }, 20000]) {
      const path = write([{ ...header, attachLimits }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: "attachLimits" may hold only "image" and "file", each a number of bytes above 0`)
    }
  })

  it('reads the to-do list the session starts with, and refuses one that is not a list at a revision', () => {
    const todoState = { todos: [{ id: '1', content: 'Check disk', status: 'pending' }], revision: 2 }
    expect(loadFixture(write([{ ...header, todo_state: todoState }])).header.todo_state).toEqual(todoState)
    expect(loadFixture(write([header])).header).not.toHaveProperty('todo_state')
    for (const todo_state of [{ todos: [] }, { todos: 'none', revision: 1 }, { todos: [], revision: -1 }, null]) {
      const path = write([{ ...header, todo_state }])
      expect(() => loadFixture(path)).toThrow(`${path}:1: "todo_state" must be { todos, revision } with "revision" a whole number`)
    }
  })

  it("reads a profile's seeded chats, and refuses a chat with no rows", () => {
    const chats = { research: [{ id: 'r1', title: 'Sort', last_active: 1, rows: [{ role: 'user', text: 'hi' }], asking: { command: 'ls', description: 'list' } }] }
    expect(loadFixture(write([{ ...header, chats }])).header.chats).toEqual(chats)
    const bad = write([{ ...header, chats: { research: [{ id: 'r1', title: 'Sort', last_active: 1 }] } }])
    expect(() => loadFixture(bad)).toThrow(`${bad}:1: "chats" must map a profile to its chats, each with id, title, last_active and rows`)
    const branched = { research: [...chats.research, { id: 'r2', title: 'Sort #2', last_active: 2, rows: [], branched_from: 'r1' }] }
    expect(loadFixture(write([{ ...header, chats: branched, tree: true }])).header).toMatchObject({ chats: branched, tree: true })
    const orphan = write([{ ...header, chats: { research: [{ id: 'r2', title: 'Sort #2', last_active: 2, rows: [], branched_from: 'r1' }] } }])
    expect(() => loadFixture(orphan)).toThrow(`${orphan}:1: "branched_from" must name another chat of the same profile`)
  })

  it('reads the YOLO the chat starts in and whether Hermes refuses a switch, and refuses any other value', () => {
    expect(loadFixture(write([{ ...header, yolo: true, yoloDenied: true }])).header).toMatchObject({ yolo: true, yoloDenied: true })
    expect(loadFixture(write([header])).header).not.toHaveProperty('yolo')
    const yolo = write([{ ...header, yolo: 'on' }])
    expect(() => loadFixture(yolo)).toThrow(`${yolo}:1: "yolo" must be true or false`)
    const denied = write([{ ...header, yoloDenied: 1 }])
    expect(() => loadFixture(denied)).toThrow(`${denied}:1: "yoloDenied" must be true or false`)
  })

  it('reads what each bot does with a message handed to it, and refuses an entry that is neither a reply nor a refusal', () => {
    const relay = { rae: { reply: 'Done.', delay_ms: 1500 }, sam: { refuse: 'runtime_unavailable' }, ada: { reply: 'Yes.' } }
    expect(loadFixture(write([{ ...header, relay }])).header.relay).toEqual(relay)
    expect(loadFixture(write([header])).header).not.toHaveProperty('relay')
    for (const entry of [{}, { reply: 7 }, { reply: 'Done.', delay_ms: -1 }, { reply: 'Done.', refuse: 'busy' }, { refuse: '' }, 'Done.']) {
      const bad = write([{ ...header, relay: { rae: entry } }])
      expect(() => loadFixture(bad), JSON.stringify(entry)).toThrow(`${bad}:1: "relay" must map a profile to { reply, delay_ms? } or { refuse }`)
    }
  })

  it("reads how long each profile's turns take and whether Hermes lists live chats, and refuses a time or a flag of another kind", () => {
    const turnMs = { 'dr-eggbot': 6000, research: 0 }
    expect(loadFixture(write([{ ...header, turnMs, activeList: false }])).header).toMatchObject({ turnMs, activeList: false })
    expect(loadFixture(write([header])).header).not.toHaveProperty('turnMs')
    for (const ms of [-1, 1.5, '6000']) {
      const bad = write([{ ...header, turnMs: { 'dr-eggbot': ms } }])
      expect(() => loadFixture(bad), JSON.stringify(ms)).toThrow(`${bad}:1: "turnMs" must map a profile to a whole number of ms`)
    }
    const flag = write([{ ...header, activeList: 'no' }])
    expect(() => loadFixture(flag)).toThrow(`${flag}:1: "activeList" must be true or false`)
  })

  it('reads the group chats of the home profile, and refuses a room that seats too few, too many or an unlisted profile, or a turn of no known shape', () => {
    const profiles = { profiles: [{ name: 'default', is_default: true }, { name: 'sam' }, { name: 'juno' }] }
    const seats = (...names: string[]) => names.map(profile => ({ profile, handle: profile }))
    const groups = {
      driver: false, seatable: ['default', 'sam'], change_events: false,
      rooms: [{ id: 'launch-plan', name: 'Launch plan', members: seats('default', 'sam', 'juno'), epoch: 2, log: [{ user: 'Ship it?' }, { member: 'sam', text: 'Yes.' }] }],
      turns: { sam: [{ reply: 'Close.', delay_ms: 900 }, { hold: true }], juno: [{ fail: 'No model.' }] }
    }
    expect(loadFixture(write([{ ...header, profiles, groups }])).header.groups).toEqual(groups)
    expect(loadFixture(write([{ ...header, profiles, groups: {} }])).header.groups).toEqual({})
    expect(loadFixture(write([header])).header).not.toHaveProperty('groups')
    const shape = '"groups" may hold only "driver", "seatable", "rooms", "change_events" and "turns": each room { id, name, members, epoch?, log? } seating 2 to 6 { profile, handle }, and each turn { reply, delay_ms? }, { fail, delay_ms? } or { hold: true }'
    for (const entry of [
      { talk: {} }, { driver: 'yes' }, { seatable: 'sam' }, { rooms: [{ id: 'a', name: 'A', members: seats('sam') }] }, { rooms: [{ id: 'a', name: 'A', members: [{ profile: 'sam' }, { profile: 'juno' }] }] },
      { turns: { sam: [{ reply: 'Hi', fail: 'No' }] } }, { turns: { sam: [{ hold: false }] } }, { turns: { sam: [{ reply: 'Hi', delay_ms: -1 }] } }, { rooms: [{ id: 'a', name: 'A', members: seats('sam', 'juno'), log: [{ said: 'Hi' }] }] }
    ]) {
      const bad = write([{ ...header, profiles, groups: entry }])
      expect(() => loadFixture(bad), JSON.stringify(entry)).toThrow(`${bad}:1: ${shape}`)
    }
    const stray = write([{ ...header, profiles, groups: { rooms: [{ id: 'a', name: 'A', members: seats('sam', 'zed') }] } }])
    expect(() => loadFixture(stray)).toThrow(`${stray}:1: "groups" names profiles the header's "profiles" does not list (a: zed)`)
    const strayTurn = write([{ ...header, profiles, groups: { turns: { zed: [{ hold: true }] } } }])
    expect(() => loadFixture(strayTurn)).toThrow(`${strayTurn}:1: "groups" names profiles the header's "profiles" does not list (turns: zed)`)
  })

  it('reads the words complete.path answers and the folder, and refuses a header that holds neither', () => {
    const paths = { cwd: '/home/sam/errands', words: { '@not': { items: [{ text: '@file:notes.md' }] } } }
    expect(loadFixture(write([{ ...header, paths }])).header.paths).toEqual(paths)
    expect(loadFixture(write([header])).header).not.toHaveProperty('paths')
    for (const entry of ['notes', { cwd: 7, words: {} }, { cwd: '/x' }, { words: [] }]) {
      const bad = write([{ ...header, paths: entry }])
      expect(() => loadFixture(bad), JSON.stringify(entry)).toThrow(`${bad}:1: "paths" must be { cwd?, words } with "words" mapping a typed word to its complete.path reply`)
    }
  })

  it('reads the attach info the chat starts with, and refuses one that is not an object', () => {
    expect(loadFixture(write([{ ...header, info: { cwd: '/work', fast: false } }])).header.info).toEqual({ cwd: '/work', fast: false })
    expect(loadFixture(write([header])).header).not.toHaveProperty('info')
    const info = write([{ ...header, info: ['cwd'] }])
    expect(() => loadFixture(info)).toThrow(`${info}:1: "info" must be an object of attach info fields`)
  })

  it('reads the panel reads the chat starts with and a step that changes them, and refuses a read Hermes does not have', () => {
    const reads = { 'process.list': { processes: [] } }
    const loaded = loadFixture(write([{ ...header, reads }, { at: 0, reads: { 'session.control.read': { control: null } } }]))
    expect(loaded.header.reads).toEqual(reads)
    expect(loaded.steps).toEqual([{ at: 0, reads: { 'session.control.read': { control: null } } }])
    const unknown = write([{ ...header, reads: { 'process.tail': {} } }])
    expect(() => loadFixture(unknown)).toThrow(`${unknown}:1: "reads" must map process.list or session.control.read to a reply`)
    const step = write([header, { at: 0, reads: { 'config.get': {} } }])
    expect(() => loadFixture(step)).toThrow(`${step}:2: "reads" must map process.list or session.control.read to a reply`)
  })

  it('names the line of the prototype\'s envelope', () => {
    const path = write([header, { at: 0, push: { kind: 'event', type: 'message.delta', session_id: 's', seq: 1, payload: {} } }])
    expect(() => loadFixture(path)).toThrow(`${path}:2: "push" must be a JSON-RPC 2.0 frame with a method`)
  })
})
