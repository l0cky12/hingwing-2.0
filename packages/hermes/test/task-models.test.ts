import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import type { ModelOption } from '../src/domain/session'
import { TicketRefused, openHermes, type CallHermes, type HermesAsk, type HttpAnswer } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { fixtureCall, scriptedDialer } from '../src/testing/fixture'
import { WITH_BOTS } from './support/errand'

const RAE = 'rae' as BotId
const RESEARCH = 'research' as BotId
const FAST = { id: 'fast-small', provider: 'acme', providerName: 'Acme' } as ModelOption
const CANT_SET = "This Hermes can't set side-task models from Highwing. Update Hermes."
const UNSURE = "Highwing couldn't tell whether Hermes saved that change."

const row = (task: string, rest: Record<string, unknown> = {}) => ({ task, provider: 'auto', model: '', base_url: '', reasoning_effort: '', local_endpoint: false, ...rest })
const LISTING = {
  tasks: [
    row('vision'), row('compression', { provider: 'acme', model: 'fast-small' }), row('title_generation'),
    row('curator', { provider: 'custom', model: 'tiny', base_url: 'http://10.0.0.5:8080/v1' }),
    row('digest', { label: 'Digest', hint: 'Sums up the day.', plugin: 'news-digest', inherit_from: 'compression', effective: { provider: 'acme', model: 'fast-small', base_url: '' } }),
    row('wire', { label: 'Wire', hint: '', plugin: 'wire', inherit_from: 'ghost', effective: { provider: '', model: '', base_url: '' } })
  ],
  main: { provider: 'acme', model: 'careful-large' }
}

async function launched(answer: HttpAnswer | Error | CallHermes) {
  const clock = manualClock()
  const asked: HermesAsk[] = []
  const call: CallHermes = async request => {
    asked.push(request)
    if (typeof answer === 'function') return answer(request)
    if (answer instanceof Error) throw answer
    return answer
  }
  const hermes = openHermes({ call, dial: scriptedDialer(WITH_BOTS, { clock }), clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const run: typeof hermes.run = async command => {
    const reply = hermes.run(command)
    await clock.advance(5_000)
    return reply
  }
  return { run, asked }
}

describe('reading the side tasks of a bot', () => {
  it("lists every task in Hermes's order, with the words Highwing and the plugin give them", async () => {
    const { run, asked } = await launched({ status: 200, body: LISTING })
    const read = await run({ do: 'taskModels', bot: RAE })
    expect(asked).toEqual([{ method: 'GET', path: '/api/model/auxiliary', profile: RAE, ms: 30_000 }])
    expect(read.ok && read.value.map(({ task, label, hint, plugin, route }) => ({ task, label, hint, plugin, route }))).toEqual([
      { task: 'vision', label: 'Vision', hint: 'Looks at images.', plugin: null, route: { on: 'auto' } },
      { task: 'compression', label: 'Compression', hint: 'Shrinks a long chat so it still fits.', plugin: null, route: { on: 'model', model: { id: 'fast-small', provider: 'acme' } } },
      { task: 'title_generation', label: 'Titles', hint: "Writes each chat's title.", plugin: null, route: { on: 'auto' } },
      { task: 'curator', label: 'Curator', hint: "Reviews how the bot's skills get used.", plugin: null, route: { on: 'endpoint', model: 'tiny', address: 'http://10.0.0.5:8080/v1' } },
      { task: 'digest', label: 'Digest', hint: 'Sums up the day.', plugin: 'news-digest', route: { on: 'auto' } },
      { task: 'wire', label: 'Wire', hint: '', plugin: 'wire', route: { on: 'auto' } }
    ])
  })

  it('says what a plugin task follows, and where that lands now', async () => {
    const { run } = await launched({ status: 200, body: LISTING })
    const read = await run({ do: 'taskModels', bot: RAE })
    expect(read.ok && read.value.map(({ task, follows }) => [task, follows])).toEqual([
      ['vision', null], ['compression', null], ['title_generation', null], ['curator', null],
      ['digest', { label: 'Compression', now: { id: 'fast-small', provider: 'acme' } }],
      ['wire', { label: 'Ghost', now: null }]
    ])
  })

  it('names a task Hermes sends no label for from its key, and drops a row with no key', async () => {
    const { run } = await launched({ status: 200, body: { tasks: [row('fancy_new_job'), { provider: 'auto' }, 7] } })
    const read = await run({ do: 'taskModels', bot: RAE })
    expect(read.ok && read.value.map(({ task, label, hint }) => [task, label, hint])).toEqual([['fancy_new_job', 'Fancy new job', '']])
  })

  it.each<[string, HttpAnswer | Error, string, string]>([
    ['a Hermes without the route', { status: 404, body: { detail: 'Not Found' } }, 'unsupported', CANT_SET],
    ['a route that refuses the method', { status: 405, body: null }, 'unsupported', CANT_SET],
    ['a ticket bound to another profile', { status: 403, body: { detail: 'profile_scope_mismatch' } }, 'unsupported', CANT_SET],
    ['a Hermes that mints no ticket for its routes', new TicketRefused('unsupported_purpose'), 'unsupported', CANT_SET],
    ['no gateway to mint a ticket', new TicketRefused(null), 'offline', "Highwing couldn't reach Hermes to read its side tasks."],
    ['a body that is no list of tasks', { status: 200, body: [] }, 'unsupported', "Hermes answered with side tasks Highwing can't read."],
    ['a server error', { status: 500, body: null }, 'offline', "Highwing couldn't reach Hermes to read its side tasks."],
    ['no answer', new Error('connect ECONNREFUSED'), 'offline', "Highwing couldn't reach Hermes to read its side tasks."]
  ])('refuses for %s', async (_what, answer, kind, message) => {
    const { run } = await launched(answer)
    expect(await run({ do: 'taskModels', bot: RAE })).toEqual({ ok: false, refusal: { kind, message } })
  })
})

describe('choosing the model of a side task', () => {
  const SET = { method: 'POST', path: '/api/model/set', profile: RAE, profileIn: 'query', ms: 30_000 }
  const saved = { status: 200, body: { ok: true, scope: 'auxiliary', tasks: [] } }

  it('sends one ask for the one task, in the bot that asked', async () => {
    const { run, asked } = await launched(saved)
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: FAST })).toEqual({ ok: true, value: { saved: true } })
    expect(asked).toEqual([{ ...SET, json: { scope: 'auxiliary', task: 'compression', provider: 'acme', model: 'fast-small' } }])
  })

  it('sends Automatic as the auto provider with no model', async () => {
    const { run, asked } = await launched(saved)
    await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: null })
    expect(asked).toEqual([{ ...SET, json: { scope: 'auxiliary', task: 'compression', provider: 'auto', model: '' } }])
  })

  it('adds the second yes when it is sent again with confirm', async () => {
    const { run, asked } = await launched(saved)
    await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: FAST, confirm: true })
    expect(asked[0]?.json).toEqual({ scope: 'auxiliary', task: 'compression', provider: 'acme', model: 'fast-small', confirm_expensive_model: true })
  })

  it('puts every task back with the reset key', async () => {
    const { run, asked } = await launched(saved)
    expect(await run({ do: 'resetTaskModels', bot: RAE })).toEqual({ ok: true, value: undefined })
    expect(asked).toEqual([{ ...SET, json: { scope: 'auxiliary', task: '__reset__', provider: 'auto', model: '' } }])
  })

  it('hands Hermes’s question about a costly model back, saved nothing', async () => {
    const { run } = await launched({ status: 200, body: { ok: false, confirm_required: true, confirm_message: 'fast-small costs more per message.' } })
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: FAST })).toEqual({ ok: true, value: { saved: false, confirm: 'fast-small costs more per message.' } })
  })

  it.each<[string, HttpAnswer | Error, string, string]>([
    ['a Hermes without the route', { status: 404, body: null }, 'unsupported', CANT_SET],
    ['a route that refuses the method', { status: 405, body: null }, 'unsupported', CANT_SET],
    ['a ticket bound to another profile', { status: 403, body: null }, 'unsupported', CANT_SET],
    ['a task Hermes does not know', { status: 400, body: { detail: 'unknown auxiliary task: x' } }, 'rejected', 'unknown auxiliary task: x.'],
    ['a stale Hermes', { status: 503, body: { detail: 'Restart required: update.' } }, 'rejected', 'Restart required: update.'],
    ['a refusal with no words', { status: 400, body: null }, 'rejected', "Hermes didn't change that side task."],
    ['a server error', { status: 500, body: null }, 'offline', UNSURE],
    ['a reply that says neither', { status: 200, body: { ok: false } }, 'offline', UNSURE],
    ['no answer', new Error('connect ECONNREFUSED'), 'offline', UNSURE]
  ])('refuses for %s', async (_what, answer, kind, message) => {
    const { run } = await launched(answer)
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: FAST })).toEqual({ ok: false, refusal: { kind, message } })
  })
})

describe('side tasks against the fixture’s Hermes', () => {
  const header = {
    tasks: [row('compression'), row('digest', { label: 'Digest', plugin: 'news-digest', inherit_from: 'compression', effective: { provider: '', model: '', base_url: '' } })],
    costly: ['careful-large']
  }

  it('shows a pick on the next read of the same bot only', async () => {
    const { run } = await launched(fixtureCall({ taskModels: header }, null))
    const routes = async (bot: BotId) => {
      const read = await run({ do: 'taskModels', bot })
      return read.ok ? read.value.map(({ task, route, follows }) => [task, route.on === 'model' ? route.model.id : route.on, follows?.now?.id ?? null]) : read.refusal.message
    }
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: FAST })).toEqual({ ok: true, value: { saved: true } })
    expect(await routes(RAE)).toEqual([['compression', 'fast-small', null], ['digest', 'auto', 'fast-small']])
    expect(await routes(RESEARCH)).toEqual([['compression', 'auto', null], ['digest', 'auto', null]])
    expect(await run({ do: 'resetTaskModels', bot: RAE })).toEqual({ ok: true, value: undefined })
    expect(await routes(RAE)).toEqual([['compression', 'auto', null], ['digest', 'auto', null]])
  })

  it('asks for a second yes on a costly model, then saves it', async () => {
    const { run } = await launched(fixtureCall({ taskModels: header }, null))
    const careful = { ...FAST, id: 'careful-large' } as ModelOption
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: careful })).toEqual({ ok: true, value: { saved: false, confirm: 'careful-large costs more per message.' } })
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'compression', model: careful, confirm: true })).toEqual({ ok: true, value: { saved: true } })
  })

  it('refuses a task it does not list, and answers a Hermes with no header as one without the routes', async () => {
    const { run } = await launched(fixtureCall({ taskModels: header }, null))
    expect(await run({ do: 'setTaskModel', bot: RAE, task: 'nope', model: null })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'unknown auxiliary task: nope.' } })
    const older = await launched(fixtureCall({}, null))
    expect(await older.run({ do: 'taskModels', bot: RAE })).toEqual({ ok: false, refusal: { kind: 'unsupported', message: CANT_SET } })
  })
})
