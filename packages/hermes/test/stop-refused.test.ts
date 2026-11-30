import { describe, expect, it } from 'vitest'
import { activityOf } from '../src/domain/reduce'
import { ID, refusal, stage, started } from './support/actor'

describe('a stop Hermes did not carry out', () => {
  it('leaves the turn as it was when Hermes refuses the interrupt', async () => {
    const held = await stage({ watched: true })
    held.event(started)
    held.tune('steer')
    const stopped = held.command({ do: 'stop', sessionId: ID })
    await held.answer('session.interrupt', refusal('runtime_draining'))
    expect(await stopped).toMatchObject({ ok: false, refusal: { kind: 'rejected', message: 'The turn was not stopped. Hermes is restarting. Try again in a moment.' } })
    void held.command({ do: 'send', sessionId: ID, text: 'focus on the invoices' })
    await new Promise(resolve => setImmediate(resolve))
    const run = held.actor.session.run
    expect({
      stop: run.state === 'running' ? run.stop : null,
      activity: activityOf(held.actor.session).kind,
      sentAs: held.sent().map(([method]) => method).filter(method => method === 'prompt.submit' || method === 'session.steer')
    }).toEqual({ stop: 'none', activity: expect.not.stringMatching(/^stopping$/), sentAs: ['session.steer'] })
  })

  it('leaves the turn as it was when the socket drops before the interrupt reaches Hermes', async () => {
    const held = await stage({ watched: true })
    held.event(started)
    const stopped = held.command({ do: 'stop', sessionId: ID })
    held.drop()
    expect(await stopped).toMatchObject({ ok: false, refusal: { kind: 'offline', message: "The Stop may not have reached Hermes. Highwing isn't connected to this chat right now." } })
    held.online()
    await held.answer('session.events.since', { events: [], latest_seq: 1, last_sequence: 1, epoch: 'e1', replay_epoch: 'e1', truncated: false, snapshot_required: false, count: 0 })
    await held.answer('session.resume', {
      session_id: ID, stored_session_id: ID, messages: [], messages_omitted: true, message_count: 0, running: true, authority_epoch: 1, replay_epoch: 'e1',
      last_sequence: 1, subscription_id: 'sub-2', revision: 3, execution_generation: 1, pending: [], prompts: [], info: {}, open_requests: []
    })
    expect(held.actor.session.sync.state).toBe('live')
    const run = held.actor.session.run
    expect({ running: run.state, stop: run.state === 'running' ? run.stop : null, activity: activityOf(held.actor.session).kind })
      .toEqual({ running: 'running', stop: 'none', activity: expect.not.stringMatching(/^stopping$/) })
  })
  it('keeps the stop of a later turn when the refusal is for an earlier one', async () => {
    const held = await stage({ watched: true })
    held.event(started)
    const first = held.command({ do: 'stop', sessionId: ID })
    held.event({ type: 'turn.ended', outcome: { kind: 'complete' }, finalText: null, rows: [], userRow: null, replyRow: null, usage: null })
    held.event(started, 2)
    void held.command({ do: 'stop', sessionId: ID })
    await held.answer('session.interrupt', refusal('runtime_draining'))
    expect(await first).toMatchObject({ ok: false })
    const run = held.actor.session.run
    expect({ generation: run.state === 'running' ? run.generation : null, stop: run.state === 'running' ? run.stop : null }).toEqual({ generation: 2, stop: 'requested' })
  })
  it('sends one interrupt for two Stops of the same turn, and gives both its answer', async () => {
    const held = await stage({ watched: true })
    held.event(started)
    const first = held.command({ do: 'stop', sessionId: ID })
    const second = held.command({ do: 'stop', sessionId: ID })
    expect(held.sent().filter(([method]) => method === 'session.interrupt')).toHaveLength(1)
    await held.answer('session.interrupt', { status: 'interrupted' })
    expect([await first, await second]).toEqual([{ ok: true, value: undefined }, { ok: true, value: undefined }])
    const run = held.actor.session.run
    expect(run.state === 'running' ? run.stop : null).toBe('requested')
  })
})
