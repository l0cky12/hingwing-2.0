import { describe, expect, it } from 'vitest'
import { SessionActor, type Upload } from '../src/actor'
import type { Admission } from '../src/domain/queue'
import type { CardRequest, ServerRequest, SessionEvent } from '../src/domain/reduce'
import type {
  AdmissionId, AttachmentId, BranchId, ConnectTarget, Generation, InputId, Link, ModelOption, PromptId, RequestAsk, RequestId, RequestReply, Session, SessionId, SessionUsage
} from '../src/domain/session'
import { runSessionCommand, type Hub, type SessionCommand } from '../src/session-commands'
import { manualClock, settle } from '../src/testing/clock'
import { Offline, RpcRefusal, type Calls } from '../src/wire/link'

const ID = 's1' as SessionId
const EPOCH = 'e1'

interface Call {
  readonly method: string
  readonly params: Record<string, unknown>
  resolve(result: unknown): void
  reject(error: Error): void
}

const snapshot = (more: Record<string, unknown> = {}) => ({
  session_id: ID, stored_session_id: ID, messages: [], display_messages: [], message_count: 0, running: false, authority_epoch: 1,
  replay_epoch: EPOCH, last_sequence: 0, subscription_id: 'sub-1', revision: 3, execution_generation: 0, pending: [], prompts: [], info: {}, open_requests: [],
  ...more
})
const reconnectSnapshot = (more: Record<string, unknown> = {}) => snapshot({ display_messages: undefined, messages_omitted: true, subscription_id: 'sub-2', ...more })
const replay = (more: Record<string, unknown> = {}) => ({ events: [], latest_seq: 0, last_sequence: 0, epoch: EPOCH, replay_epoch: EPOCH, truncated: false, snapshot_required: false, count: 0, ...more })
const approval = { kind: 'approval', prompt_id: 'p1', execution_generation: 1, command: 'rm -rf x', description: '', choices: ['once', 'deny'] }

function stage() {
  const clock = manualClock()
  const calls: Call[] = []
  const usageReads: Call[] = []
  const published: Session[] = []
  const bridges: ServerRequest[] = []
  const answers: { requestId: string; method: string; result: unknown }[] = []
  const state: { link: Link; ids: number; batches: boolean } = { link: { state: 'online' }, ids: 0, batches: false }
  const conn: Calls = {
    get link() { return state.link },
    get clarifyBatch() { return state.batches },
    call: (method: string, params: unknown) => new Promise<never>((resolve, reject) => {
      (method === 'session.stats' ? usageReads : calls).push({ method, params: params as Record<string, unknown>, resolve: resolve as (result: unknown) => void, reject })
    }),
    respond: (requestId, method, result) => {
      if (state.link.state !== 'online') throw new Offline('down')
      answers.push({ requestId, method, result })
    }
  }
  const actor = new SessionActor(ID, { conn, clock, publish: session => published.push(session), bridge: request => bridges.push(request), mintId: () => `id-${++state.ids}`, watched: () => false })
  const branched: Parameters<Hub['branched']>[0][] = []
  const hub: Hub = {
    settledCatalog: async () => [], retitle: () => {}, pin: () => {}, drop: () => {}, refreshSoon: () => {},
    settledRelay: async () => {}, mentioned: () => [], relay: () => {}, branchPins: new Map(), branched: made => void branched.push(made), gone: () => {},
    uploads: { read: async () => null }
  }
  let seq = 0
  const answer = async (method: string, result: unknown) => {
    const call = calls.find(held => held.method === method)
    if (call === undefined) throw new Error(`no ${method} call is waiting. Waiting: ${calls.map(held => held.method).join(', ') || 'none'}`)
    calls.splice(calls.indexOf(call), 1)
    if (result instanceof Error) call.reject(result)
    else call.resolve(result)
    await settle()
    return call
  }
  const answerUsageRead = async (result: unknown) => {
    const call = usageReads.shift()
    if (call === undefined) throw new Error('no session.stats call is waiting')
    if (result instanceof Error) call.reject(result)
    else call.resolve(result)
    await settle()
  }
  return {
    clock, calls, usageReads, published, bridges, answers, actor, answer, answerUsageRead, state, branched,
    command: (command: SessionCommand) => runSessionCommand(actor.port, command, hub),
    sync: () => actor.session.sync,
    methods: () => calls.map(call => call.method),
    event: (event: SessionEvent | null, generation: number | null = 1) =>
      actor.feed({ in: 'event', frame: { stamp: { epoch: EPOCH, seq: ++seq, generation: generation as Generation | null }, event, seenAt: null } }),
    seq: () => seq,
    link: (link: Link) => {
      state.link = link
      actor.linkChanged()
    },
    open: async (more: Record<string, unknown> = {}) => {
      actor.attach()
      await answer('session.resume', snapshot(more))
    },
    dropAndRedial: () => {
      state.link = { state: 'waiting', attempt: 1, retryAt: 1_000, why: 'dropped', message: 'Reconnecting to Hermes.' }
      actor.linkChanged()
      for (const call of calls.splice(0)) call.reject(new Offline('socket closed'))
      state.link = { state: 'online' }
      actor.linkChanged()
    }
  }
}

const refusal = (reason: string, revision: number | null = null) => new RpcRefusal(4001, reason, reason, revision)
const queued = (admissionId: string, inputId: string, text: string, state: Admission['state'] = { s: 'queued', can: [] }): Admission =>
  ({ admissionId: admissionId as AdmissionId, inputId: inputId as InputId, text, state })
const started: SessionEvent = { type: 'turn.started', turnId: null, admissionId: null, requestText: null }
const asked: SessionEvent = { type: 'prompt.opened', id: 'p1' as PromptId, generation: 1 as Generation, ask: { kind: 'approval', command: 'rm -rf x', reason: null, choices: ['once', 'deny'] }, timeoutS: null }

describe('attach', () => {
  it('opens a session it has never seen with one resume that asks for history', async () => {
    const { actor, calls, sync, answer } = stage()
    expect(sync()).toEqual({ state: 'opening' })
    actor.attach()
    actor.attach()
    expect(calls.map(call => [call.method, call.params])).toEqual([['session.resume', { session_id: ID, display_projection: true }]])
    await answer('session.resume', snapshot())
    expect(sync()).toEqual({ state: 'live' })
  })

  it('does nothing while the link is not online', () => {
    const { actor, calls, link, sync } = stage()
    link({ state: 'connecting', attempt: 1 })
    actor.attach()
    expect(calls).toEqual([])
    expect(sync()).toEqual({ state: 'offline' })
  })

  it('writes events.since and resume back to back on a new socket, before either is answered', async () => {
    const { calls, open, event, dropAndRedial, sync, answer, actor } = stage()
    await open()
    event(started)
    event({ type: 'text.delta', text: 'Hel', at: null })
    dropAndRedial()
    expect(calls.map(call => [call.method, call.params]), 'both calls are on the socket in the same step').toEqual([
      ['session.events.since', { session_id: ID, last_seen: 2, replay_epoch: EPOCH }],
      ['session.resume', { session_id: ID, omit_messages: true, defer_history: true }]
    ])
    expect(sync()).toEqual({ state: 'catching-up' })

    const frame = { type: 'message.delta', session_id: ID, payload: { text: 'lo' }, replay_epoch: EPOCH, seq: 3, execution_generation: 1 }
    await answer('session.resume', reconnectSnapshot({ running: true, execution_generation: 1, last_sequence: 3 }))
    expect(sync(), 'the resume alone does not settle the attach').toEqual({ state: 'catching-up' })
    await answer('session.events.since', replay({ events: [frame], latest_seq: 3, last_sequence: 3, count: 1 }))
    expect(sync()).toEqual({ state: 'live' })
    expect(actor.session.run).toMatchObject({ state: 'running', turn: { items: [{ kind: 'text', markdown: 'Hello' }] } })
  })

  it('pays a second resume, with history, when replay answers snapshot_required', async () => {
    const { calls, open, event, dropAndRedial, sync, answer, methods } = stage()
    await open()
    event(started)
    dropAndRedial()
    await answer('session.events.since', replay({ snapshot_required: true, truncated: true }))
    await answer('session.resume', reconnectSnapshot({ last_sequence: 40 }))
    expect(sync()).toEqual({ state: 'rebuilding' })
    expect(methods()).toEqual(['session.resume'])
    expect(calls[0]?.params).toEqual({ session_id: ID, display_projection: true })
    await answer('session.resume', snapshot({ last_sequence: 40, subscription_id: 'sub-2' }))
    expect(sync()).toEqual({ state: 'live' })
  })

  it('says so when the gateway refuses the attach, and tries again when asked', async () => {
    const { actor, sync, answer, methods } = stage()
    actor.attach()
    await answer('session.resume', refusal('not_found'))
    expect(sync()).toEqual({ state: 'unavailable', message: 'Hermes no longer has this chat.' })
    actor.attach()
    expect(methods()).toEqual(['session.resume'])
  })

  it('stops a session that restarts its attach a fourth time inside 60 s, and lets a retry through later', async () => {
    const { actor, clock, open, sync, answer, methods } = stage()
    await open()
    for (let restart = 1; restart <= 3; restart++) {
      await clock.advance(1_000)
      actor.feed({ in: 'gap' })
      expect(sync(), `restart ${restart}`).toEqual({ state: 'rebuilding' })
      await answer('session.resume', snapshot())
      expect(sync()).toEqual({ state: 'live' })
    }
    actor.feed({ in: 'gap' })
    expect(sync()).toEqual({ state: 'unavailable', message: 'Hermes keeps restarting this chat.' })
    expect(methods(), 'no call for the fourth restart').toEqual([])

    await clock.advance(60_000)
    actor.attach()
    await answer('session.resume', snapshot())
    expect(sync()).toEqual({ state: 'live' })
  })

  it('hands the hub each listed request that has no card, and holds the one that has, once the gate is live', async () => {
    const { open, bridges, actor } = stage()
    await open({ open_requests: [
      { id: 'srq-1', method: 'sudo', params: { session_id: ID, command: 'sudo ls' } },
      { id: 'srq-2', method: 'theme.pick', params: { session_id: ID, picker: 'accent' } }
    ] })
    expect(bridges).toEqual([{ kind: 'bridge', requestId: 'srq-2', method: 'theme.pick', sessionId: ID }])
    expect(actor.session.requests).toEqual([{ id: 'srq-1', ask: { kind: 'secret', for: { is: 'sudo', command: 'sudo ls' } }, state: { s: 'waiting', error: null }, deadline: null }])
  })

  it('detaches with the subscription the attach gave it when released, and keeps what it shows', async () => {
    const { actor, open, calls } = stage()
    await open()
    const shown = actor.session.history
    void actor.release()
    expect(calls.map(call => [call.method, call.params])).toEqual([['session.detach', { session_id: ID, subscription_id: 'sub-1' }]])
    expect(actor.session.history).toBe(shown)
  })
})

describe('usage', () => {
  const stats = (more: Record<string, unknown> = {}) => ({ input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, last_prompt_tokens: 6000, context_length: 200_000, ...more })
  const ended = (usage: SessionUsage | null): SessionEvent => ({ type: 'turn.ended', outcome: { kind: 'complete' }, finalText: 'Done.', rows: [], userRow: null, replyRow: null, usage })

  it('reads the chat\'s usage once it is live, and the first turn then holds what it used', async () => {
    const { actor, open, usageReads, answerUsageRead, event } = stage()
    await open()
    expect(usageReads.map(call => call.params)).toEqual([{ session_id: ID }])
    await answerUsageRead(stats())
    expect(actor.session.usage).toEqual({ totals: { input: 0, output: 0, reasoning: 0 }, context: { used: 6000, max: 200_000, percent: 3, estimated: false } })

    event(started)
    event(ended({ totals: { input: 1204, output: 380, reasoning: 412 }, context: { used: 68_000, max: 200_000, percent: 34, estimated: true } }))
    expect(actor.session.history.at(-1)?.tokens).toEqual({ input: 1204, output: 380, reasoning: 412 })
    expect(actor.session.usage.context?.percent).toBe(34)
  })

  it('reads again when a turn ends, so a turn end that names no usage still moves the meter', async () => {
    const { actor, open, usageReads, answerUsageRead, event } = stage()
    await open()
    await answerUsageRead(stats())
    event(started)
    expect(usageReads).toEqual([])
    event(ended(null))
    expect(usageReads).toHaveLength(1)
    await answerUsageRead(stats({ input_tokens: 900, output_tokens: 90, last_prompt_tokens: 90_000 }))
    expect(actor.session.usage).toEqual({ totals: { input: 900, output: 90, reasoning: 0 }, context: { used: 90_000, max: 200_000, percent: 45, estimated: false } })
  })

  it('leaves the totals a turn end set when a read sent before that end answers after it', async () => {
    const { actor, open, answerUsageRead, event } = stage()
    await open()
    event(started)
    event(ended({ totals: { input: 500, output: 50, reasoning: 0 }, context: null }))
    await answerUsageRead(stats())
    expect(actor.session.usage.totals).toEqual({ input: 500, output: 50, reasoning: 0 })
  })

  it('reads the totals again before each message it sends, so an agent Hermes rebuilt while idle counts from zero', async () => {
    const { actor, open, usageReads, answer, answerUsageRead, event } = stage()
    await open()
    await answerUsageRead(stats({ input_tokens: 100, output_tokens: 10 }))
    const sent = actor.port.submit('hello')
    expect(usageReads).toHaveLength(1)
    await answerUsageRead(stats())
    await answer('prompt.submit', { admission_id: 'a1', status: 'queued' })
    await sent
    event(started)
    event(ended({ totals: { input: 2000, output: 100, reasoning: 0 }, context: null }))
    expect(actor.session.history.at(-1)?.tokens).toEqual({ input: 2000, output: 100, reasoning: 0 })
  })

  it('shows no figures, and fails nothing, for a Hermes that does not know the read', async () => {
    const { actor, open, answerUsageRead } = stage()
    await open()
    await answerUsageRead(new RpcRefusal(-32601, 'unknown_method', 'unknown method: session.stats'))
    expect(actor.session.usage).toEqual({ totals: null, context: null })
    expect(actor.session.sync).toEqual({ state: 'live' })
  })

  it('answers what fills the context window, and a refusal in plain words', async () => {
    const { open, calls, answer, command } = stage()
    await open()
    const asked = command({ do: 'contextBreakdown', sessionId: ID })
    expect(calls[0]).toMatchObject({ method: 'session.context_breakdown', params: { session_id: ID } })
    await answer('session.context_breakdown', {
      categories: [{ id: 'system_prompt', label: 'System', tokens: 6000, color: '#888' }], context_used: 68_000, context_max: 200_000,
      context_percent: 34, context_estimated: true, model: 'fast-small'
    })
    expect(await asked).toEqual({
      ok: true,
      value: { model: 'fast-small', used: 68_000, max: 200_000, percent: 34, estimated: true, categories: [{ id: 'system_prompt', label: 'System', tokens: 6000 }] }
    })
    const refusedRead = command({ do: 'contextBreakdown', sessionId: ID })
    await answer('session.context_breakdown', new RpcRefusal(-32601, 'unknown_method', 'unknown method'))
    expect(await refusedRead).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes doesn't support that." } })
  })
})

describe('completePath', () => {
  it('asks Hermes for the word alone, and keeps only the files and folders it lists', async () => {
    const { open, calls, answer, command } = stage()
    await open()
    const asked = command({ do: 'completePath', sessionId: ID, word: '@not' })
    expect(calls[0]).toMatchObject({ method: 'complete.path', params: { session_id: ID, word: '@not' } })
    await answer('complete.path', { items: [{ text: '@file:notes.md', display: 'notes.md', meta: '' }, { text: '@notes-bot' }, { text: '@folder:notebooks/', meta: 'dir' }] })
    expect(await asked).toEqual({ ok: true, value: [{ path: 'notes.md', folder: false }, { path: 'notebooks/', folder: true }] })
  })

  it('refuses in plain words on a Hermes that does not serve it', async () => {
    const { open, answer, command } = stage()
    await open()
    const asked = command({ do: 'completePath', sessionId: ID, word: '@not' })
    await answer('complete.path', new RpcRefusal(-32601, 'unknown_method', 'unknown method'))
    expect(await asked).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes doesn't support that." } })
  })
})

describe('send', () => {
  it('shows the message as sending, then as a row of the queue once Hermes lists it', async () => {
    const { actor, open, calls, answer, event } = stage()
    await open()
    const sent = actor.port.submit('hello')
    expect(actor.session.outbox).toEqual([{ inputId: 'id-1', text: 'hello', attachments: [], state: { s: 'sending' } }])
    expect(calls[0]).toMatchObject({ method: 'prompt.submit', params: { session_id: ID, text: 'hello', input_id: 'id-1' } })
    await answer('prompt.submit', { admission_id: 'a1', status: 'queued' })
    expect(await sent).toEqual({ ok: true, value: undefined })
    expect(actor.session.outbox[0]?.state, 'the receipt alone moves nothing').toEqual({ s: 'sending' })
    event({ type: 'meta', queue: [queued('a1', 'id-1', 'hello')] }, null)
    expect(actor.session.outbox).toEqual([])
    expect(actor.session.queue).toEqual([{ admissionId: 'a1', inputId: 'id-1', text: 'hello', from: 'here', attachments: [], state: { s: 'queued', can: [] } }])
  })

  it('drops a message Hermes says is already done, which no list will name', async () => {
    const { actor, open, answer } = stage()
    await open()
    const sent = actor.port.submit('hello')
    await answer('prompt.submit', { admission_id: 'a1', status: 'terminal' })
    await sent
    expect(actor.session.outbox).toEqual([])
  })

  it('refuses while the session is not live, and files nothing', async () => {
    const { actor } = stage()
    expect(await actor.port.submit('hello')).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
    expect(actor.session.outbox).toEqual([])
  })

  it('marks the message failed with the gateway\'s reason in plain words', async () => {
    const { actor, command, open, answer } = stage()
    await open()
    const sent = actor.port.submit('hello')
    await answer('prompt.submit', refusal('session_busy'))
    expect(await sent).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes is busy with this chat. Try again in a moment.' } })
    expect(actor.session.outbox[0]?.state).toEqual({ s: 'failed', message: 'Hermes is busy with this chat. Try again in a moment.' })
    expect(command({ do: 'discard', sessionId: ID, inputId: 'id-1' as InputId })).toEqual({ ok: true, value: undefined })
    expect(actor.session.outbox).toEqual([])
  })

  it('sends a message again with its original id when the socket dropped before the receipt', async () => {
    const { actor, open, dropAndRedial, answer, calls } = stage()
    await open()
    const sent = actor.port.submit('hello')
    dropAndRedial()
    expect(await sent, 'the message is kept, not refused').toEqual({ ok: true, value: undefined })
    expect(actor.session.outbox[0]?.state).toEqual({ s: 'sending' })
    await answer('session.events.since', replay())
    await answer('session.resume', reconnectSnapshot())
    expect(calls.map(call => [call.method, call.params])).toEqual([['prompt.submit', { session_id: ID, text: 'hello', input_id: 'id-1' }]])
    await answer('prompt.submit', { admission_id: 'a1', status: 'queued' })
    expect(actor.session.outbox).toEqual([{ inputId: 'id-1', text: 'hello', attachments: [], state: { s: 'sending' } }])
  })

  it('shows one text and gives the model another, and sends both again after a drop', async () => {
    const { actor, open, dropAndRedial, answer, calls, event } = stage()
    await open()
    const sent = actor.port.submit('/release-notes', 'SKILL BODY')
    expect(calls.map(call => call.params)).toEqual([{ session_id: ID, text: '/release-notes', input_id: 'id-1', api_text: 'SKILL BODY' }])
    dropAndRedial()
    await sent
    expect(actor.session.outbox[0]).toMatchObject({ text: '/release-notes', state: { s: 'sending' } })
    await answer('session.events.since', replay())
    await answer('session.resume', reconnectSnapshot())
    expect(calls.map(call => call.params)).toEqual([{ session_id: ID, text: '/release-notes', input_id: 'id-1', api_text: 'SKILL BODY' }])
    await answer('prompt.submit', { admission_id: 'a1', status: 'queued' })
    event({ type: 'meta', queue: [queued('a1', 'id-1', '/release-notes')] }, null)
    expect(actor.session.queue, 'a listed message carries only the text the thread shows').toEqual([
      { admissionId: 'a1', inputId: 'id-1', text: '/release-notes', from: 'here', attachments: [], state: { s: 'queued', can: [] } }
    ])
  })

  const screenshot: Upload = { id: 'a-1' as AttachmentId, name: 'error.png', kind: 'image', size: 3, mime: 'image/png', bytes: Uint8Array.from([1, 2, 3]) }
  const notes: Upload = { id: 'a-2' as AttachmentId, name: 'notes.txt', kind: 'file', size: 2, mime: 'application/octet-stream', bytes: Uint8Array.from([104, 105]) }

  it('stages each attachment in order before the message, and sends the same staged paths and references again after a drop', async () => {
    const { actor, open, dropAndRedial, answer, calls } = stage()
    await open()
    const sent = actor.port.submit('what is this', undefined, [screenshot, notes])
    await answer('image.attach_bytes', { attached: true, path: '/h/cache/images/upload-1.png', mime: 'image/png' })
    await answer('file.attach', { attached: true, name: 'notes.txt', path: '/h/notes.txt', ref_path: 'notes.txt', ref_text: '@file:notes.txt', uploaded: true })
    const submitted = { session_id: ID, text: 'what is this', input_id: 'id-1', api_text: 'what is this\n\n@file:notes.txt', attachments: [{ path: '/h/cache/images/upload-1.png', mime: 'image/png' }] }
    expect(calls.map(call => call.params)).toEqual([submitted])
    expect(actor.session.outbox).toEqual([{ inputId: 'id-1', text: 'what is this', attachments: [
      { id: 'a-1', name: 'error.png', kind: 'image', size: 3 }, { id: 'a-2', name: 'notes.txt', kind: 'file', size: 2 }
    ], state: { s: 'sending' } }])
    dropAndRedial()
    await sent
    await answer('session.events.since', replay())
    await answer('session.resume', reconnectSnapshot())
    expect(calls.map(call => [call.method, call.params])).toEqual([['prompt.submit', submitted]])
  })

  it('sends nothing when the link drops while an attachment is staged, and names the attachment', async () => {
    const { actor, open, answer, calls } = stage()
    await open()
    const sent = actor.port.submit('what is this', undefined, [screenshot])
    await answer('image.attach_bytes', new Offline('socket closed'))
    expect(await sent).toEqual({ ok: false, refusal: { kind: 'offline', message: 'Highwing lost the connection while attaching error.png, so nothing was sent.' } })
    expect(calls).toEqual([])
    expect(actor.session.outbox).toEqual([])
  })

  it('says in plain words that a Hermes too old to take a file refused it', async () => {
    const { actor, open, answer, calls } = stage()
    await open()
    const sent = actor.port.submit('read this', undefined, [notes])
    await answer('file.attach', new RpcRefusal(-32601, 'unknown_method', 'unknown method: file.attach'))
    expect(await sent).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "Hermes refused notes.txt: This Hermes doesn't support that." } })
    expect(calls).toEqual([])
  })
})

describe('answer and stop', () => {
  const asking = async () => {
    const held = stage()
    await held.open()
    held.event(started)
    held.event(asked)
    return held
  }
  const promptState = (session: Session) => (session.run.state === 'running' ? session.run.turn.items.find(item => item.kind === 'prompt')?.state : undefined)

  it('answers with the generation the prompt carries', async () => {
    const { actor, command, calls, answer } = await asking()
    const answered = command({ do: 'answer', sessionId: ID, promptId: 'p1' as PromptId, reply: { kind: 'choice', value: 'once' } })
    expect(calls[0]).toMatchObject({ method: 'approval.respond', params: { session_id: ID, execution_generation: 1, prompt_id: 'p1', choice: 'once' } })
    expect(promptState(actor.session)).toEqual({ s: 'sending', reply: { kind: 'choice', value: 'once' } })
    await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
    expect(await answered).toEqual({ ok: true, value: undefined })
    expect(promptState(actor.session)).toEqual({ s: 'answered', reply: { kind: 'choice', value: 'once' } })
  })

  it('reads already_resolved as answered from somewhere else', async () => {
    const { actor, command, answer } = await asking()
    void command({ do: 'answer', sessionId: ID, promptId: 'p1' as PromptId, reply: { kind: 'choice', value: 'once' } })
    await answer('approval.respond', { status: 'already_resolved', prompt_id: 'p1' })
    expect(promptState(actor.session)).toEqual({ s: 'answered', reply: null })
  })

  it('puts the card back with the reason when the gateway refuses, or the socket drops first', async () => {
    const refusedOnce = await asking()
    const first = refusedOnce.command({ do: 'answer', sessionId: ID, promptId: 'p1' as PromptId, reply: { kind: 'choice', value: 'once' } })
    await refusedOnce.answer('approval.respond', refusal('stale_generation'))
    expect(await first).toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(promptState(refusedOnce.actor.session)).toEqual({ s: 'waiting', error: 'That turn has already ended.' })

    const dropped = await asking()
    const second = dropped.command({ do: 'answer', sessionId: ID, promptId: 'p1' as PromptId, reply: { kind: 'choice', value: 'once' } })
    dropped.dropAndRedial()
    expect(await second).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
    await dropped.answer('session.events.since', replay({ latest_seq: 2, last_sequence: 2 }))
    await dropped.answer('session.resume', reconnectSnapshot({ running: true, execution_generation: 1, last_sequence: 2, prompts: [approval] }))
    expect(promptState(dropped.actor.session), 'answerable again').toEqual({ s: 'waiting', error: 'The connection dropped before Hermes confirmed your answer.' })
  })

  it('refuses an answer to a prompt that is not waiting', async () => {
    const { command, calls } = await asking()
    expect(await command({ do: 'answer', sessionId: ID, promptId: 'other' as PromptId, reply: { kind: 'choice', value: 'once' } })).toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(calls).toEqual([])
  })

  it('stops the running generation, and takes stale_generation as already stopped', async () => {
    const { actor, command, calls, answer } = await asking()
    const stopped = command({ do: 'stop', sessionId: ID })
    expect(calls[0]).toMatchObject({ method: 'session.interrupt', params: { session_id: ID, execution_generation: 1 } })
    expect(actor.session.run).toMatchObject({ stop: 'requested' })
    await answer('session.interrupt', refusal('stale_generation'))
    expect(await stopped).toEqual({ ok: true, value: undefined })
  })
})

describe('mutate and loadEarlier', () => {
  it('renames with the revision it holds', async () => {
    const { command, open, calls, answer } = stage()
    await open()
    const renamed = command({ do: 'rename', sessionId: ID, title: 'Notes' })
    expect(calls[0]).toMatchObject({ method: 'session.mutate', params: { session_id: ID, request_id: 'id-1', expected_revision: 3, operation: 'rename', payload: { title: 'Notes' } } })
    await answer('session.mutate', { session_id: ID, operation: 'rename', revision: 4, title: 'Notes' })
    expect(await renamed).toEqual({ ok: true, value: undefined })
  })

  it('retries a revision conflict once, with the same request id and the revision the refusal carries', async () => {
    const { command, open, calls, answer } = stage()
    await open()
    const archived = command({ do: 'archive', sessionId: ID, archived: true })
    await answer('session.mutate', refusal('revision_conflict', 9))
    expect(calls[0]).toMatchObject({ params: { request_id: 'id-1', expected_revision: 9, operation: 'archive', payload: { archived: true } } })
    await answer('session.mutate', refusal('revision_conflict', 10))
    expect(await archived).toMatchObject({ ok: false, refusal: { kind: 'conflict' } })
    expect(calls).toEqual([])
  })

  it('retries a model switch refused as stale once, with both fences the refusal carries', async () => {
    const { command, open, calls, answer } = stage()
    await open()
    const careful = { id: 'careful-large', provider: 'acme', providerName: 'Acme' } as ModelOption
    const picked = command({ do: 'pickModel', sessionId: ID, model: careful })
    expect(calls[0]).toMatchObject({ params: { expected_revision: 3, expected_generation: 0, operation: 'model' } })
    await answer('session.mutate', new RpcRefusal(4001, 'stale_generation', 'stale_generation', 5, 2))
    expect(calls[0]).toMatchObject({ params: { request_id: 'id-1', expected_revision: 5, expected_generation: 2, payload: { model: 'careful-large', provider: 'acme' } } })
    await answer('session.mutate', { session_id: ID, operation: 'model', revision: 6, execution_generation: 3, model: 'careful-large' })
    expect(await picked).toEqual({ ok: true, value: null })
  })

  it('says the chat moved on when a model switch is still stale after its retry', async () => {
    const { command, open, answer } = stage()
    await open()
    const careful = { id: 'careful-large', provider: 'acme', providerName: 'Acme' } as ModelOption
    const picked = command({ do: 'pickModel', sessionId: ID, model: careful })
    await answer('session.mutate', new RpcRefusal(4001, 'stale_generation', 'stale_generation', 5, 2))
    await answer('session.mutate', new RpcRefusal(4001, 'stale_generation', 'stale_generation', 6, 3))
    expect(await picked).toEqual({ ok: false, refusal: { kind: 'stale', message: 'This chat changed while Highwing was switching its model. Try again.' } })
  })

  describe('branch', () => {
    const B1 = 'branch-1' as BranchId
    const rows = [
      { role: 'user', text: 'First', row_id: 1, timestamp: 10 }, { role: 'assistant', text: 'One', row_id: 2, timestamp: 11 },
      { role: 'user', text: 'Second', row_id: 3, timestamp: 12 }, { role: 'assistant', text: 'Two', row_id: 4, timestamp: 13 }
    ]
    const opened = async () => {
      const staged = stage()
      await staged.open({ display_messages: rows })
      return staged
    }
    const receipt = (id: string) => ({ session_id: ID, operation: 'branch', revision: 4, branched_session_id: id, copied_messages: 4 })

    it('cuts through the last row of the turn, with the key as the request id, and answers the chat and the words', async () => {
      const { command, branched, calls, answer } = await opened()
      const made = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      expect(calls[0]).toMatchObject({ method: 'session.mutate', params: { session_id: ID, request_id: B1, expected_revision: 3, expected_generation: 0, operation: 'branch', payload: { through_message_id: 4 } } })
      await answer('session.mutate', receipt('child'))
      expect(await made).toEqual({ ok: true, value: 'child' })
      expect(branched).toEqual([{ from: ID, sessionId: 'child', text: 'Second' }])
    })

    it('retries a stale fence with the fresh ones and the same key', async () => {
      const { command, calls, answer } = await opened()
      const made = command({ do: 'branch', sessionId: ID, rowId: 1, branchId: B1 })
      await answer('session.mutate', new RpcRefusal(4001, 'revision_conflict', 'revision_conflict', 9, 2))
      expect(calls[0]).toMatchObject({ params: { request_id: B1, expected_revision: 9, expected_generation: 2, payload: { through_message_id: 2 } } })
      await answer('session.mutate', receipt('child'))
      expect(await made).toMatchObject({ ok: true })
    })

    it('sends a retry of the key as it last sent it, whatever the chat has heard since', async () => {
      const { command, calls, answer } = await opened()
      const first = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      await answer('session.mutate', new RpcRefusal(4001, 'revision_conflict', 'revision_conflict', 9, 2))
      const sent = { ...calls[0]?.params }
      await answer('session.mutate', receipt('child'))
      await first
      const again = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      expect(calls[0]?.params).toEqual(sent)
      await answer('session.mutate', receipt('child'))
      expect(await again).toEqual({ ok: true, value: 'child' })
    })

    it('keeps the request when the connection drops, and sends a fresh one after Hermes refuses', async () => {
      const { command, calls, answer } = await opened()
      const dropped = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      const sent = { ...calls[0]?.params }
      await answer('session.mutate', new Offline('socket closed'))
      expect(await dropped).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing isn't connected to this chat right now." } })
      const again = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      expect(calls[0]?.params, 'the same request again').toEqual(sent)
      await answer('session.mutate', refusal('invalid_params'))
      await answer('session.transcript', { session_id: ID, rows: rows.map(row => ({ ...row, row_kind: 'message' })), next_cursor: null, reset: false })
      expect(await again).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't branch a chat." } })
      const fresh = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      expect(calls[0]?.params).toEqual(sent)
      await answer('session.mutate', receipt('child'))
      await fresh
    })

    it('sends a dropped request again even after the chat started a reply, so Hermes can answer it from its receipt', async () => {
      const { command, branched, calls, answer, event } = await opened()
      const dropped = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      const sent = { ...calls[0]?.params }
      await answer('session.mutate', new Offline('socket closed'))
      await dropped
      event(started)
      const again = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      expect(calls[0]?.params).toEqual(sent)
      await answer('session.mutate', receipt('child'))
      expect(await again).toEqual({ ok: true, value: 'child' })
      expect(branched).toEqual([{ from: ID, sessionId: 'child', text: 'Second' }])
    })

    it.each([
      ['unknown_method', { kind: 'unsupported', message: "This Hermes can't branch a chat." }],
      ['runtime_coordination_required', { kind: 'unsupported', message: "Hermes can't branch this chat." }],
      ['session_busy', { kind: 'stale', message: 'Wait for the reply to finish, then branch.' }],
      ['permission_denied', { kind: 'not-attached', message: "Hermes won't let Highwing do that in this chat." }]
    ])('says in words why Hermes refused with %s', async (reason, expected) => {
      const { command, answer } = await opened()
      const made = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      await answer('session.mutate', refusal(reason))
      expect(await made).toEqual({ ok: false, refusal: expected })
    })

    it('asks nothing while a reply runs or a message waits, and for a message the chat does not hold', async () => {
      const { command, calls, event } = await opened()
      expect(await command({ do: 'branch', sessionId: ID, rowId: 99, branchId: B1 })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'That message is no longer in this chat.' } })
      event(started)
      expect(await command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })).toEqual({ ok: false, refusal: { kind: 'stale', message: 'Wait for the reply to finish, then branch.' } })
      expect(calls).toEqual([])
    })

    it('asks nothing while a message of its own waits to be sent', async () => {
      const { actor, command, methods } = await opened()
      void actor.port.submit('hello')
      expect(await command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })).toMatchObject({ ok: false, refusal: { kind: 'stale' } })
      expect(methods()).toEqual(['prompt.submit'])
    })

    it('branches while a message that failed to send sits in the chat', async () => {
      const { actor, command, calls, answer } = await opened()
      const sent = actor.port.submit('hello')
      await answer('prompt.submit', refusal('invalid_params'))
      await sent
      const made = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      expect(calls[0]).toMatchObject({ method: 'session.mutate', params: { operation: 'branch' } })
      await answer('session.mutate', receipt('child'))
      expect(await made).toMatchObject({ ok: true })
    })

    it('refuses a reply that names no chat', async () => {
      const { command, answer } = await opened()
      const made = command({ do: 'branch', sessionId: ID, rowId: 3, branchId: B1 })
      await answer('session.mutate', { session_id: ID, operation: 'branch', revision: 4 })
      expect(await made).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    })
  })

  it('reads earlier pages until one begins at a user row, and puts the turns above the ones it holds', async () => {
    const { actor, command, calls, answer } = stage()
    actor.attach()
    await answer('session.resume', snapshot({ messages: [{ archived_truncated: true }], display_messages: [{ role: 'user', text: 'third', row_id: 7 }, { role: 'assistant', text: 'ok', row_id: 8 }] }))
    expect(actor.session.earlier).toBe('more')

    const loaded = command({ do: 'loadEarlier', sessionId: ID })
    expect(actor.session.earlier).toBe('loading')
    expect(calls[0]).toMatchObject({ method: 'session.transcript', params: { session_id: ID, order: 'latest', limit: 200 } })
    await answer('session.transcript', { session_id: ID, rows: [{ role: 'assistant', text: 'second answer', row_id: 6 }], next_cursor: 'c1', reset: false })
    expect(calls[0]?.params).toMatchObject({ cursor: 'c1' })
    await answer('session.transcript', { session_id: ID, rows: [{ role: 'user', text: 'second', row_id: 5 }], next_cursor: null, reset: false })
    expect(await loaded).toEqual({ ok: true, value: undefined })
    expect(actor.session.history.map(turn => turn.request?.text)).toEqual(['second', 'third'])
    expect(actor.session.earlier).toBe('none')
  })

  it('reads past a page that begins at steered words, to the page that begins at their turn\'s request', async () => {
    const { actor, command, calls, answer } = stage()
    actor.attach()
    await answer('session.resume', snapshot({ messages: [{ archived_truncated: true }], display_messages: [{ role: 'user', text: 'third', row_id: 7 }, { role: 'assistant', text: 'ok', row_id: 8 }] }))
    const loaded = command({ do: 'loadEarlier', sessionId: ID })
    await answer('session.transcript', {
      session_id: ID, next_cursor: 'c1', reset: false,
      rows: [{ role: 'user', display_kind: 'steer', text: 'use the staging db', row_id: 5 }, { role: 'assistant', text: 'second answer', row_id: 6 }]
    })
    expect(calls[0], 'the turn those words were steered into began on an older page').toMatchObject({ method: 'session.transcript', params: { cursor: 'c1' } })
    await answer('session.transcript', {
      session_id: ID, next_cursor: 'c2', reset: false,
      rows: [{ role: 'user', display_kind: 'skill_invocation', text: '/release-notes second', row_id: 3 }, { role: 'tool', name: 'terminal', tool_call_id: 't1' }]
    })
    expect(await loaded).toEqual({ ok: true, value: undefined })
    expect(calls, 'a skill invocation is a request, so that page holds whole turns').toEqual([])
    expect(actor.session.history.map(turn => [turn.request?.text, turn.items.map(item => item.kind)])).toEqual([
      ['/release-notes second', ['tool', 'steer', 'text']],
      ['third', ['text']]
    ])
    expect(actor.session.earlier).toBe('more')
  })

  it('holds a failed read with Hermes\'s words, and reads again from the same place only when asked', async () => {
    const { actor, command, calls, answer } = stage()
    actor.attach()
    await answer('session.resume', snapshot({ messages: [{ archived_truncated: true }] }))
    const loaded = command({ do: 'loadEarlier', sessionId: ID })
    const asked = calls[0]?.params
    await answer('session.transcript', refusal('storage_unavailable'))
    const failed = await loaded
    expect(failed).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(actor.session.earlier).toEqual({ failed: failed.ok ? null : failed.refusal.message })
    expect(calls).toEqual([])

    const again = command({ do: 'loadEarlier', sessionId: ID })
    expect(actor.session.earlier).toBe('loading')
    expect(calls[0]).toMatchObject({ method: 'session.transcript', params: asked })
    await answer('session.transcript', { session_id: ID, rows: [{ role: 'user', text: 'first', row_id: 1 }], next_cursor: null, reset: false })
    expect(await again).toEqual({ ok: true, value: undefined })
    expect(actor.session.earlier).toBe('none')
  })

  it('runs one read at a time: an ask while a read runs sends nothing more', async () => {
    const { actor, command, calls, answer } = stage()
    actor.attach()
    await answer('session.resume', snapshot({ messages: [{ archived_truncated: true }] }))
    const first = command({ do: 'loadEarlier', sessionId: ID })
    expect(calls).toHaveLength(1)
    expect(await command({ do: 'loadEarlier', sessionId: ID })).toEqual({ ok: true, value: undefined })
    expect(calls, 'the second ask joined the read under way').toHaveLength(1)
    await answer('session.transcript', { session_id: ID, rows: [{ role: 'user', text: 'first', row_id: 1 }], next_cursor: null, reset: false })
    expect(await first).toEqual({ ok: true, value: undefined })
    expect(calls).toEqual([])
  })
})

describe('answering what Hermes asks outside the turn', () => {
  const REQUEST = 'srq-1' as RequestId
  const BATCH: RequestAsk = {
    kind: 'questions', answers: {},
    questions: [{ id: 'q0', text: 'Which env?', choices: ['staging', 'prod'], multi: false }, { id: 'q1', text: 'Which regions?', choices: ['eu', 'us'], multi: true }]
  }
  const CARD: RequestAsk = {
    kind: 'connect', rev: 1, suggested: [],
    targets: [{ name: 'github', kind: 'mcp', action: 'install', state: 'pending', resolved: false, detail: null, instructions: null, url: null, fields: [] }]
  }

  const signIn = (state: ConnectTarget['state']): RequestAsk => ({
    kind: 'connect', rev: 1, suggested: [],
    targets: [{ name: 'github', kind: 'connector', action: 'connect', state, resolved: false, detail: null, instructions: null, url: null, fields: [] }]
  })

  async function asked(ask: RequestAsk, method = 'clarify') {
    const staged = stage()
    await staged.open()
    const request: CardRequest = { kind: 'card', requestId: REQUEST, sessionId: ID, method, ask, waitS: null }
    staged.actor.feed({ in: 'request', request, seenAt: 0 })
    const reply = (answer: RequestReply) => staged.command({ do: 'answer', sessionId: ID, requestId: REQUEST, reply: answer })
    return { ...staged, reply, held: () => staged.actor.session.requests[0] }
  }

  it('sends a login as one JSON string of identifier and password', async () => {
    const { reply, answers, published } = await asked({ kind: 'secret', for: { is: 'login', site: 'Example', origin: 'https://example.com' } }, 'vault.save_login')
    expect(await reply({ kind: 'secret', value: 'hunter2', identifier: 'ada' })).toEqual({ ok: true, value: undefined })
    expect(answers).toEqual([{ requestId: REQUEST, method: 'vault.save_login', result: { value: '{"identifier":"ada","password":"hunter2"}' } }])
    expect(JSON.stringify(published)).not.toContain('hunter2')
  })

  it('refuses while the chat is not attached, and writes nothing', async () => {
    const { reply, held, link, answers } = await asked({ kind: 'secret', for: { is: 'code', site: null, hint: null } }, 'vault.code')
    link({ state: 'waiting', attempt: 1, retryAt: 0, why: 'dropped', message: '' })
    expect(await reply({ kind: 'secret', value: '123456' })).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
    expect(answers).toEqual([])
    expect(held()?.state).toEqual({ s: 'waiting', error: null })
  })

  it('locks one question with clarify.lock, a single pick as its label and several as a JSON array of labels', async () => {
    const { reply, calls, answer, held } = await asked(BATCH)
    const first = reply({ kind: 'lock', question: 'q0', answer: ['prod'] })
    expect(calls[0]).toMatchObject({ method: 'clarify.lock', params: { request_id: REQUEST, question_id: 'q0', answer: 'prod' } })
    expect(held()?.state).toEqual({ s: 'sending', reply: { kind: 'lock', question: 'q0', answer: ['prod'] } })
    await answer('clarify.lock', { status: 'ok', remaining: ['q1'] })
    expect(await first).toEqual({ ok: true, value: undefined })
    expect(held()).toMatchObject({ ask: { answers: { q0: ['prod'] } }, state: { s: 'waiting', error: null } })

    const last = reply({ kind: 'lock', question: 'q1', answer: ['eu', 'us'] })
    expect(calls[0]?.params).toEqual({ request_id: REQUEST, question_id: 'q1', answer: '["eu","us"]' })
    await answer('clarify.lock', { status: 'ok', remaining: [] })
    await last
    expect(held(), 'the last lock submits: the card waits for Hermes to close it').toMatchObject({ ask: { answers: { q0: ['prod'], q1: ['eu', 'us'] } }, state: { s: 'sending' } })
  })

  it('locks a skipped question as null, and ends the batch early with an empty result', async () => {
    const { reply, calls, answer, answers } = await asked(BATCH)
    const skipped = reply({ kind: 'lock', question: 'q0', answer: null })
    expect(calls[0]?.params).toEqual({ request_id: REQUEST, question_id: 'q0', answer: null })
    await answer('clarify.lock', { status: 'ok', remaining: ['q1'] })
    await skipped
    await reply({ kind: 'skip' })
    expect(answers).toEqual([{ requestId: REQUEST, method: 'clarify', result: {} }])
  })

  it('refuses two picks for a single-choice question and a question the batch does not have, with no call', async () => {
    const { reply, calls } = await asked(BATCH)
    expect(await reply({ kind: 'lock', question: 'q0', answer: ['staging', 'prod'] })).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(await reply({ kind: 'lock', question: 'q9', answer: ['x'] })).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(calls).toEqual([])
  })

  it('says a lock Hermes had stopped waiting for is no longer open', async () => {
    const { reply, answer, held } = await asked(BATCH)
    const late = reply({ kind: 'lock', question: 'q0', answer: ['prod'] })
    await answer('clarify.lock', { status: 'expired' })
    expect(await late).toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(held()?.state).toEqual({ s: 'waiting', error: 'That question is no longer open.' })
  })

  it('answers while a message of this client is still on its way, as a plugin command\'s choice needs', async () => {
    const { reply, command, calls, answer, answers } = await asked({ kind: 'secret', for: { is: 'sudo', command: 'sudo true' } }, 'sudo')
    const sending = command({ do: 'send', sessionId: ID, text: 'tidy the notes' })
    await settle()
    expect(calls.map(call => call.method)).toEqual(['prompt.submit'])
    expect(await reply({ kind: 'secret', value: 'hunter2' })).toEqual({ ok: true, value: undefined })
    expect(answers).toHaveLength(1)
    await answer('prompt.submit', { admission_id: 'a1', status: 'queued' })
    expect(await sending).toEqual({ ok: true, value: null })
  })

  it('answers a connector card by its session and operation, and leaves it open until the stream settles it', async () => {
    const { reply, calls, answer, held, published } = await asked(CARD, 'connection.request')
    const approved = reply({ kind: 'connect', target: 'github', as: 'approved', values: { GITHUB_TOKEN: 'ghp_secret' } })
    expect(calls[0]).toMatchObject({
      method: 'connection.respond',
      params: { owner: { type: 'session', session_id: ID }, op_id: REQUEST, result: { targets: [{ name: 'github', status: 'approved', env: { GITHUB_TOKEN: 'ghp_secret' } }] } }
    })
    await answer('connection.respond', { status: 'ok', settled: false })
    expect(await approved).toEqual({ ok: true, value: undefined })
    expect(held()?.state).toEqual({ s: 'waiting', error: null })
    expect(JSON.stringify(published)).not.toContain('ghp_secret')

    const done = reply({ kind: 'skip' })
    expect(calls[0]?.params).toMatchObject({ result: { settled_by: 'continue' } })
    await answer('connection.respond', { status: 'ok', settled: true })
    await done
    expect(held()?.state).toEqual({ s: 'sending', reply: { kind: 'skip' } })
  })

  it.each(['failed', 'expired'] as const)('tries a %s target again with connectors.connect, which mints a new link, and leaves the card open', async state => {
    const { reply, calls, answer, held } = await asked(signIn(state), 'connection.request')
    const again = reply({ kind: 'connect', target: 'github', as: 'approved' })
    expect(calls.map(call => ({ method: call.method, params: call.params }))).toEqual([
      { method: 'connectors.connect', params: { owner: { type: 'session', session_id: ID }, connectors: ['github'], reconnect: true } }
    ])
    await answer('connectors.connect', { op_id: REQUEST, seq: 2, deadline_at: 0, settled: false, targets: [] })
    expect(await again).toEqual({ ok: true, value: undefined })
    expect(held()?.state).toEqual({ s: 'waiting', error: null })
  })

  it('skips a failed target with connection.respond', async () => {
    const { reply, calls } = await asked(signIn('failed'), 'connection.request')
    void reply({ kind: 'connect', target: 'github', as: 'skipped' })
    expect(calls[0]).toMatchObject({ method: 'connection.respond', params: { result: { targets: [{ name: 'github', status: 'skipped' }] } } })
  })
})

describe('the clarify batch declaration', () => {
  it.each([[true, { clarify_batch: true }], [false, {}]] as const)('is sent on prompt.submit only when the gateway said it sends batches (%s)', async (batches, declared) => {
    const { command, calls, state, open } = stage()
    state.batches = batches
    await open()
    void command({ do: 'send', sessionId: ID, text: 'hello' })
    await settle()
    expect(calls.find(call => call.method === 'prompt.submit')?.params).toEqual({ session_id: ID, text: 'hello', input_id: 'id-1', ...declared })
  })
})
