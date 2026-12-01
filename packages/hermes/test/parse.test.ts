import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '../src/domain/reduce'
import type { FileDiff, ToolResult } from '../src/domain/session'
import { loadFixture } from '../src/testing/fixture'
import type {
  CanonicalEventsResult, CanonicalPendingPrompt, CanonicalSessionListRow, CanonicalSnapshot, CompletionItemsResult, SessionContextBreakdownResult, SessionStats, TodoState,
  StoredTranscriptResult, TranscriptMessage
} from '../src/wire/contract.generated'
import { GATEWAY_EVENT_TYPES } from '../src/wire/contract.generated'
import {
  FOR_WINDOW, parseBranched, parseContextBreakdown, parseEvent, parseGroupList, parseGroupMade, parseGroupPage, parseGroupState, parseGroupSupport, parseInlineDiff, parseJobs, parseUserChats, parseModelMenu, parseModelReceipt, parsePathMatches, parseProcesses,
  parseReplay, parseRows, parseServerRequest, parseShown, parseSnapshot, parseStats, parseToolResult, parseTranscript, SHOWN, UNSHOWN, DISPLAY_EVENTS
} from '../src/wire/parse'

const ERRAND = fileURLToPath(new URL('../../../fixtures/errand.jsonl', import.meta.url))

interface Params {
  readonly type: string
  readonly session_id: string
  readonly seq: number
  readonly replay_epoch: string
  readonly execution_generation?: number
  readonly payload: { readonly [key: string]: unknown }
}

const fixture = loadFixture(ERRAND)
const SESSION = fixture.header.sessionId
const params = fixture.steps.flatMap(step => ('push' in step ? [(step.push as { params: Params }).params] : []))
const stored = fixture.steps.flatMap(step => ('stored' in step ? [step.stored as TranscriptMessage[]] : [])).at(-1) ?? []
const EPOCH = params[0]?.replay_epoch ?? ''
const REQUEST = 'In /tmp/hermes-proto-work: make notes.md with a three-item todo list, change item two to \'ship the prototype\', list the folder, then delete the scratch folder.'

function only<T>(values: readonly T[]): T {
  expect(values).toHaveLength(1)
  return values[0] as T
}

function eventOf(frame: Params): SessionEvent {
  const parsed = parseEvent(frame)
  if (parsed.scope !== 'session' || parsed.event === null) throw new Error(`${frame.type} seq ${frame.seq} did not parse to an event: ${JSON.stringify(parsed)}`)
  return parsed.event
}

function finished(tool: string): Extract<SessionEvent, { type: 'tool.finished' }>[] {
  return params.filter(frame => frame.type === 'tool.complete' && frame.payload.name === tool).map(frame => {
    const event = eventOf(frame)
    if (event.type !== 'tool.finished') throw new Error(`tool.complete parsed to ${event.type}`)
    return event
  })
}

describe('parseEvent on the errand fixture', () => {
  it('routes every push to the fixture session with the envelope seq, epoch and generation', () => {
    for (const frame of params) {
      const parsed = parseEvent(frame)
      expect(parsed, frame.type).toMatchObject({
        scope: 'session',
        sessionId: SESSION,
        type: frame.type,
        stamp: { epoch: frame.replay_epoch, seq: frame.seq, generation: frame.execution_generation ?? null }
      })
    }
  })

  it('leaves the generation empty on the session.info published before the turn is claimed', () => {
    const [submitted] = params
    expect(submitted?.type).toBe('session.info')
    expect(parseEvent(submitted)).toMatchObject({ stamp: { generation: null } })
  })

  it('parses every message, tool and approval frame to an event, and skips agent.step as unshown', () => {
    for (const frame of params.filter(({ type }) => /^(message|tool|approval)\./.test(type))) expect(eventOf(frame), `seq ${frame.seq}`).not.toBeNull()
    for (const frame of params.filter(({ type }) => type === 'agent.step')) expect(parseEvent(frame)).toMatchObject({ event: null, skipped: 'unshown' })
  })

  it('starts the turn from an empty message.start with the envelope admission id', () => {
    const start = only(params.filter(({ type }) => type === 'message.start'))
    expect(eventOf(start)).toEqual({ type: 'turn.started', turnId: null, admissionId: 'e07cb5793e7f497bbcc1c0c8b0cdf20a', requestText: null })
  })

  it('places each delta at its segment and UTF-16 offset, and seals on a null delta', () => {
    const deltas = params.filter(({ type }) => type === 'message.delta')
    expect(eventOf(deltas[1] as Params)).toEqual({ type: 'text.delta', text: 'le first, then make the ', at: { segment: 0, offset: 24 } })
    const seals = deltas.filter(frame => frame.payload.text === null)
    expect(seals).toHaveLength(4)
    for (const seal of seals) expect(eventOf(seal)).toEqual({ type: 'text.sealed', text: null })
  })

  it('reads image_path off a finished tool, and null when it is empty or absent', () => {
    const [frame] = params.filter(f => f.type === 'tool.complete')
    if (frame === undefined) throw new Error('the errand fixture has no tool.complete')
    const imageOf = (payload: Params['payload']) => {
      const event = eventOf({ ...frame, payload })
      return event.type === 'tool.finished' ? event.image : 'not a tool.finished'
    }
    expect(imageOf({ ...frame.payload, image_path: '/tmp/shot.png' })).toBe('/tmp/shot.png')
    expect(imageOf({ ...frame.payload, image_path: '' })).toBeNull()
    expect(imageOf({ ...frame.payload, image_path: null })).toBeNull()
  })

  it('reads the write_file diff as a new notes.md with five lines added', () => {
    const { diffs, result, durationS } = only(finished('write_file'))
    const diff = only(diffs)
    expect(diff).toMatchObject({ path: '/tmp/hermes-proto-work/notes.md', createsFile: true, added: 5, removed: 0 })
    expect(diff.lines).toEqual([
      { t: 'hunk', text: '@@ -0,0 +1,5 @@' },
      { t: 'add', text: '# Todo' },
      { t: 'add', text: '' },
      { t: 'add', text: '- [ ] sketch the chat view' },
      { t: 'add', text: '- [ ] wire the gateway socket' },
      { t: 'add', text: '- [ ] review screenshots' }
    ])
    expect(durationS).toBeCloseTo(0.016)
    expect(result).toMatchObject({ kind: 'text', isError: false, clipped: 0 })
  })

  it('reads the patch diff as one line removed and one added', () => {
    const diff = only(only(finished('patch')).diffs)
    expect(diff).toMatchObject({ path: '/tmp/hermes-proto-work/notes.md', createsFile: false, added: 1, removed: 1 })
    expect(diff.lines.filter(line => line.t !== 'ctx')).toEqual([
      { t: 'hunk', text: '@@ -1,5 +1,5 @@' },
      { t: 'del', text: '- [ ] wire the gateway socket' },
      { t: 'add', text: '- [ ] ship the prototype' }
    ])
  })

  it('reads terminal results as commands with their exit code and no ANSI', () => {
    const [listing, removal] = finished('terminal')
    expect(listing?.result).toMatchObject({ kind: 'command', exitCode: 0, clipped: 0 })
    expect(listing?.result.kind === 'command' && listing.result.output).toContain('notes.md')
    expect(removal?.result).toEqual({ kind: 'command', output: '', exitCode: 0, clipped: 0 })
    expect(listing?.diffs).toEqual([])
    for (const { result } of finished('terminal')) expect(JSON.stringify(result)).not.toContain('\\u001b')
  })

  it('opens the approval with the payload generation and its four choices', () => {
    const request = only(params.filter(({ type }) => type === 'approval.request'))
    expect(eventOf(request)).toEqual({
      type: 'prompt.opened',
      id: '3c0eea6699184b1dbee7a16b0a6bf830',
      generation: 1,
      ask: { kind: 'approval', command: 'rm -rf /tmp/hermes-proto-work/scratch', reason: 'delete in root path', choices: ['once', 'deny', 'session', 'always'] },
      timeoutS: 300
    })
    const settled = only(params.filter(({ type }) => type === 'approval.settled'))
    expect(eventOf(settled)).toEqual({ type: 'prompt.settled', id: '3c0eea6699184b1dbee7a16b0a6bf830' })
  })

  it('ends the turn complete with no final text and the receipt rows 1 to 10', () => {
    const complete = only(params.filter(({ type }) => type === 'message.complete'))
    expect(eventOf(complete)).toEqual({ type: 'turn.ended', outcome: { kind: 'complete' }, finalText: null, rows: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], userRow: 1, replyRow: 10, usage: null })
  })

  it('reads the queue, revision and generation from session.info', () => {
    const [submitted, running, settled] = params.filter(({ type }) => type === 'session.info')
    expect(eventOf(submitted as Params)).toEqual({
      type: 'meta', revision: 0, generation: 0, queue: [{ inputId: 'input_990d3cd8381d422f', admissionId: 'e07cb5793e7f497bbcc1c0c8b0cdf20a', text: REQUEST, state: { s: 'queued', can: ['sendNow', 'edit'] } }]
    })
    expect(eventOf(running as Params)).toMatchObject({ type: 'meta', revision: 0, queue: [{ state: { s: 'started' } }] })
    expect(eventOf(settled as Params)).toEqual({ type: 'meta', revision: 1, generation: 1, queue: [] })
  })
})

describe('parseEvent outside the happy path', () => {
  const frame = (over: Record<string, unknown>) => ({ type: 'tool.start', session_id: SESSION, seq: 7, replay_epoch: EPOCH, payload: {}, ...over })

  it('makes session.replay_gap its own kind', () => {
    const gap = { type: 'session.replay_gap', session_id: SESSION, payload: { replay_epoch: EPOCH, latest_seq: 50 } }
    expect(parseEvent(gap)).toEqual({ scope: 'gap', sessionId: SESSION })
  })

  it('never guesses a session for a frame without one, or places one without a seq', () => {
    expect(parseEvent(frame({ session_id: undefined }))).toEqual({ scope: 'unrouted', type: 'tool.start', why: 'no session id' })
    expect(parseEvent(frame({ seq: undefined }))).toMatchObject({ scope: 'unrouted', type: 'tool.start' })
    expect(parseEvent('not a frame')).toMatchObject({ scope: 'unrouted' })
  })

  it('routes sessions.changed to the app', () => {
    expect(parseEvent({ type: 'sessions.changed', session_id: '', payload: {} })).toEqual({ scope: 'app', event: 'sessions.changed' })
  })

  it('keeps a malformed payload in the stream as invalid', () => {
    const invalid = { scope: 'session', sessionId: SESSION, event: null, skipped: 'invalid' }
    expect(parseEvent(frame({ payload: { tool_id: 7, name: 'terminal' } }))).toMatchObject(invalid)
    expect(parseEvent(frame({ payload: { tool_id: 'call_1', name: 'terminal', args: 'rm -rf /' } }))).toMatchObject(invalid)
    expect(parseEvent(frame({ type: 'message.delta', payload: { text: 3 } }))).toMatchObject(invalid)
    expect(parseEvent(frame({ type: 'approval.request', payload: { kind: 'approval', prompt_id: 'p', choices: ['once'] } }))).toMatchObject(invalid)
    expect(parseEvent(frame({ payload: null }))).toMatchObject(invalid)
  })

  it('keeps a type it does not know in the stream as unshown', () => {
    expect(parseEvent(frame({ type: 'brand.new' }))).toMatchObject({ scope: 'session', stamp: { seq: 7 }, event: null, skipped: 'unshown' })
  })

  it('maps a failed and a stopped completion to their outcomes', () => {
    const complete = (payload: object) => {
      const parsed = parseEvent(frame({ type: 'message.complete', execution_generation: 2, payload }))
      return parsed.scope === 'session' ? parsed.event : null
    }
    expect(complete({ text: 'Worker execution is unknown.', outcome: 'unknown', status: 'error' })).toEqual({
      type: 'turn.ended', outcome: { kind: 'failed', message: 'Worker execution is unknown.', code: null, retryable: false }, finalText: null, rows: [], userRow: null, replyRow: null, usage: null
    })
    expect(complete({ status: 'error', error: 'no credentials', error_surface: { layer: 'provider', code: 'auth_permanent', retryable: false } }))
      .toMatchObject({ outcome: { kind: 'failed', message: 'no credentials', code: 'auth_permanent' } })
    expect(complete({ text: null, outcome: 'cancelled', status: 'interrupted' })).toMatchObject({ outcome: { kind: 'stopped' } })
    expect(complete({ text: '', content: '', admission_id: 'a2', outcome: 'cancelled' })).toMatchObject({ outcome: { kind: 'stopped' }, finalText: null })
  })

  it('leaves the generation empty on a completion stamped with an admission only', () => {
    const cancelled = { type: 'message.complete', session_id: SESSION, seq: 9, replay_epoch: EPOCH, authority_epoch: 1, admission_id: 'a2', payload: { text: '', outcome: 'cancelled' } }
    expect(parseEvent(cancelled)).toMatchObject({ stamp: { generation: null }, event: { type: 'turn.ended' } })
  })

  it('opens a clarify prompt', () => {
    const payload: CanonicalPendingPrompt = { kind: 'clarify', prompt_id: 'q1', execution_generation: 3, question: 'Which folder?', choices: ['a', 'b'], multi_select: false }
    expect(parseEvent(frame({ type: 'clarify.request', payload }))).toMatchObject({
      event: { type: 'prompt.opened', id: 'q1', generation: 3, ask: { kind: 'clarify', question: 'Which folder?', choices: ['a', 'b'], multi: false } }
    })
  })

  it('covers every generated event type as shown, for the window, unshown or app-wide', () => {
    const unlisted = GATEWAY_EVENT_TYPES.filter(type => !(type in SHOWN) && !(type in FOR_WINDOW) && !UNSHOWN.has(type) && !DISPLAY_EVENTS.has(type) && !['app', 'groups', 'skills'].includes(parseEvent({ type }).scope))
    expect(unlisted).toEqual([])
    expect([...Object.keys(SHOWN), ...Object.keys(FOR_WINDOW)].filter(type => UNSHOWN.has(type))).toEqual([])
  })

  it('reads a preview frame as an ask of the window, with a blank label or url as none', () => {
    const asked = (type: string, payload: object) => parseEvent(frame({ type, payload }))
    expect(asked('preview.open', { url: 'http://localhost:5173/', label: 'demo' })).toEqual({
      scope: 'session', sessionId: SESSION, type: 'preview.open', stamp: { epoch: EPOCH, seq: 7, generation: null }, event: null, skipped: 'window',
      ask: { do: 'open', url: 'http://localhost:5173/', label: 'demo' }
    })
    expect(asked('preview.open', { url: '/tmp/site/index.html', label: '' })).toMatchObject({ ask: { do: 'open', url: '/tmp/site/index.html', label: null } })
    expect(asked('preview.close', { url: '' })).toMatchObject({ skipped: 'window', ask: { do: 'close', url: null } })
    expect(asked('preview.close', {})).toMatchObject({ ask: { do: 'close', url: null } })
    expect(asked('preview.close', { url: 'http://localhost:5173/' })).toMatchObject({ ask: { do: 'close', url: 'http://localhost:5173/' } })
    for (const payload of [{ url: '' }, { label: 'demo' }, { url: 7 }]) expect(asked('preview.open', payload)).toMatchObject({ event: null, skipped: 'invalid' })
  })
})

describe('parseRows and when a turn began', () => {
  const user = (text: string, timestamp?: number | null): TranscriptMessage => ({ role: 'user', text, ...(timestamp === undefined ? {} : { timestamp }) })
  const answer = (text: string, timestamp?: number): TranscriptMessage => ({ role: 'assistant', text, ...(timestamp === undefined ? {} : { timestamp }) })

  it('reads a request row\'s timestamp, in seconds, as the turn\'s start on the gateway\'s clock', () => {
    const turn = only(parseRows([user('First', 1_795_251_600.182), answer('Done.', 1_795_251_700)]).turns)
    expect(turn.began).toEqual({ at: 1_795_251_600_182, clock: 'hermes' })
  })

  it('takes the start of the stored errand from its request row', () => {
    expect(only(parseRows(stored).turns).began).toEqual({ at: Math.round((stored[0]?.timestamp as number) * 1000), clock: 'hermes' })
  })

  it.each([[undefined], [null], [0], [-5]])('gives a request row with timestamp %s no start', timestamp => {
    expect(only(parseRows([user('First', timestamp), answer('Done.', 1_795_251_700)]).turns).began).toBeNull()
  })

  it('gives each turn the row id of its own request row', () => {
    const rows: TranscriptMessage[] = [
      { role: 'user', text: 'First', row_id: 4 }, { role: 'assistant', text: 'One.', row_id: 5 },
      { role: 'user', text: 'Second', row_id: 9 }, { role: 'assistant', text: 'Two.', row_id: 10 }
    ]
    expect(parseRows(rows).turns.map(turn => turn.request?.rowId)).toEqual([4, 9])
  })

  it('lists the row ids an unfinished turn has stored so far', () => {
    const { unfinished } = parseRows([
      { role: 'user', text: 'First', row_id: 4 }, { role: 'assistant', text: 'One.', row_id: 5 },
      { role: 'user', text: 'Second', row_id: 9 }, { role: 'tool', name: 'terminal' }, { role: 'user', text: 'and the tests', display_kind: 'steer', row_id: 11 }
    ])
    expect(unfinished?.rows).toEqual([9, 11])
  })

  it('leaves a request with no stored id unaddressed, and a turn that begins with a reply without a request', () => {
    const { turns } = parseRows([answer('The tail of an older turn.'), user('Next'), answer('Done.')])
    expect(turns.map(turn => turn.request?.rowId ?? null)).toEqual([null, null])
  })

  it('gives a turn whose request sits on an older page no start, whatever its other rows say', () => {
    const { turns } = parseRows([answer('The tail of an older turn.', 1_795_251_500), user('Next', 1_795_251_600), answer('Done.', 1_795_251_700)])
    expect(turns.map(turn => turn.began)).toEqual([null, { at: 1_795_251_600_000, clock: 'hermes' }])
  })

  it('carries the start of an unfinished turn', () => {
    const { turns, unfinished } = parseRows([user('First', 1_795_251_600), answer('Done.'), user('Second', 1_795_251_900)])
    expect(turns.map(turn => turn.began)).toEqual([{ at: 1_795_251_600_000, clock: 'hermes' }])
    expect(unfinished?.began).toEqual({ at: 1_795_251_900_000, clock: 'hermes' })
  })

  it('marks a request Hermes put into the chat itself as handed, finished or not, and leaves a typed one unmarked', () => {
    const handed = (text: string): TranscriptMessage => ({ role: 'user', text, display_kind: 'internal_notification' })
    const { turns, unfinished } = parseRows([handed('Draft the report'), answer('Drafted.'), user('Thanks'), answer('Any time.'), handed('Check the build')])
    expect(turns.map(turn => [turn.request?.text, turn.request?.handed])).toEqual([['Draft the report', true], ['Thanks', undefined]])
    expect(unfinished).toMatchObject({ request: 'Check the build', handed: true })
  })

  it('marks a stored report of background agents with its title and body, finished or not', () => {
    const report = (text: string): TranscriptMessage => ({ role: 'user', text, display_kind: 'async_delegation_complete', display_metadata: { display_text: 'Subagent Task Completed: Check' } })
    const { turns, unfinished } = parseRows([user('Check'), answer('Started.'), report('[ASYNC DELEGATION COMPLETE — d1]'), answer('Done.'), report('[ASYNC DELEGATION COMPLETE — d2]')])
    expect(turns.map(turn => turn.request?.report)).toEqual([undefined, { title: 'Subagent Task Completed: Check', body: '[ASYNC DELEGATION COMPLETE — d1]' }])
    expect(turns[1]?.request).not.toHaveProperty('handed')
    expect(unfinished).toMatchObject({ report: { body: '[ASYNC DELEGATION COMPLETE — d2]' } })
  })
})

describe('parseRows on the stored errand', () => {
  it('folds the stored rows into one complete turn that lists every row id', () => {
    const { turns, unfinished } = parseRows(stored)
    expect(unfinished).toBeNull()
    const turn = only(turns)
    expect(turn.request).toEqual({ text: REQUEST, inputId: null, rowId: 1, attachments: [] })
    expect(turn.outcome).toEqual({ kind: 'complete' })
    expect(turn.rows).toEqual(stored.flatMap(row => (typeof row.row_id === 'number' ? [row.row_id] : [])))
    expect(turn.rows).toEqual([1, 2, 6, 10])
  })

  it('makes assistant text and tool rows its items, with done tools and no diffs', () => {
    const turn = only(parseRows(stored).turns)
    expect(turn.items.map(item => (item.kind === 'tool' ? `tool ${item.name}` : item.kind))).toEqual(
      ['text', 'tool write_file', 'tool patch', 'text', 'tool terminal', 'tool terminal', 'text'])
    const tools = turn.items.flatMap(item => (item.kind === 'tool' ? [item] : []))
    for (const tool of tools) expect(tool.status).toMatchObject({ s: 'done', durationS: null, diffs: [] })
    expect(tools[0]).toMatchObject({ id: 'call_4350cc1721e54f21acd552a0', args: { path: '/tmp/hermes-proto-work/notes.md' } })
    expect(tools[2]?.status).toMatchObject({ result: { kind: 'none' } })
    expect(turn.items.at(-1)).toMatchObject({ kind: 'text', sealed: true, markdown: expect.stringMatching(/^Done\. I created `notes\.md`/) })
  })

  it('leaves a last turn without an answer unfinished and an earlier one lost', () => {
    const { turns, unfinished } = parseRows([...stored.slice(0, 4), ...stored, ...stored.slice(0, 3)])
    expect(turns.map(turn => turn.outcome.kind)).toEqual(['lost', 'complete'])
    expect(unfinished).toMatchObject({ request: REQUEST, items: [{ kind: 'text' }, { kind: 'tool', name: 'write_file' }] })
  })
})

function snapshotReply(over: Partial<CanonicalSnapshot> = {}): CanonicalSnapshot {
  return {
    session_id: SESSION,
    stored_session_id: SESSION,
    messages: [],
    display_messages: stored,
    message_count: 10,
    running: false,
    authority_epoch: 1,
    replay_epoch: EPOCH,
    last_sequence: 43,
    subscription_id: 'sub-1',
    revision: 1,
    execution_generation: 1,
    pending: [],
    prompts: [],
    info: { desktop_protocol: 'hermes-gateway-v1', cwd: '/tmp/hermes-proto-work', title: 'Errand' },
    open_requests: [],
    ...over
  }
}

describe('parseSnapshot', () => {
  it('reads a settled session with its history up to the watermark', () => {
    expect(parseSnapshot(snapshotReply())).toMatchObject({
      id: SESSION,
      title: 'Errand',
      cwd: '/tmp/hermes-proto-work',
      running: false,
      generation: 1,
      revision: 1,
      subscriptionId: 'sub-1',
      watermark: { epoch: EPOCH, seq: 43 },
      queue: [],
      prompts: [],
      history: { turns: [{ rows: [1, 2, 6, 10], outcome: { kind: 'complete' } }], unfinished: null, older: null },
      openRequests: []
    })
  })

  it('reads a running session waiting on an approval, with no rows asked for', () => {
    const approval = params.find(({ type }) => type === 'approval.request')?.payload as unknown as CanonicalPendingPrompt
    const snapshot = parseSnapshot(snapshotReply({
      running: true,
      messages_omitted: true,
      display_messages: null,
      prompts: [approval],
      pending: [{
        admission_id: 'e07cb5793e7f497bbcc1c0c8b0cdf20a', ref: { profile_id: '/tmp/hermes-proto-home', session_id: SESSION }, sequence: 1,
        status: 'started', outcome: null, authority_epoch: 1, execution_generation: 1, input_id: 'input_990d3cd8381d422f', text: REQUEST
      }],
      open_requests: [{ id: 'req-1', method: 'sudo', params: { session_id: SESSION, command: 'apt install x' } }]
    }))
    expect(snapshot.history).toBeNull()
    expect(snapshot.prompts).toEqual([{
      id: '3c0eea6699184b1dbee7a16b0a6bf830', generation: 1,
      ask: { kind: 'approval', command: 'rm -rf /tmp/hermes-proto-work/scratch', reason: 'delete in root path', choices: ['once', 'deny', 'session', 'always'] }
    }])
    expect(snapshot.queue).toEqual([{ inputId: 'input_990d3cd8381d422f', admissionId: 'e07cb5793e7f497bbcc1c0c8b0cdf20a', text: REQUEST, state: { s: 'started' } }])
    expect(snapshot.openRequests).toEqual([{ kind: 'card', requestId: 'req-1', method: 'sudo', sessionId: SESSION, waitS: 120, ask: { kind: 'secret', for: { is: 'sudo', command: 'apt install x' } } }])
  })

  it('reads the to-do list Hermes holds, with its entries parsed as a todo.updated frame\'s', () => {
    const todos = [{ id: 1, content: ' Check disk ', status: 'in_progress' }, { id: '1', content: 'Again', status: 'completed' }, { id: '2', content: 'Read the log', status: 'odd' }]
    expect(parseSnapshot(snapshotReply({ todo_state: { todos, revision: 3 } })).plan).toEqual({
      revision: 3, entries: [{ id: '1', text: 'Check disk', status: 'in_progress', parentId: null }, { id: '2', text: 'Read the log', status: 'pending', parentId: null }]
    })
    expect(parseSnapshot(snapshotReply({ todo_state: { todos: [], revision: 2 } })).plan).toEqual({ revision: 2, entries: [] })
  })

  it.each<[string, unknown]>([
    ['missing', undefined], ['null', null], ['Hermes\'s unused store', { todos: [], revision: 0 }], ['a list that is not one', { todos: 'none', revision: 1 }],
    ['no revision', { todos: [{ id: '1', content: 'Check disk' }] }], ['a negative revision', { todos: [], revision: -1 }], ['not an object', 'todos']
  ])('reads no plan from a to-do list that is %s', (_, todoState) => {
    const reply = snapshotReply(todoState === undefined ? {} : { todo_state: todoState as TodoState | null })
    expect(parseSnapshot(reply).plan).toBeNull()
  })

  it('says older rows exist when the first stored row was cut by the byte budget', () => {
    const history = parseSnapshot(snapshotReply({ messages: [{ role: 'user', text: 'old', archived_truncated: true }] })).history
    expect(history?.older).toEqual({ cursor: null })
  })
})

describe('parseReplay', () => {
  it('stamps each replayed frame from its own envelope', () => {
    const tail = params.slice(-3) as unknown as CanonicalEventsResult['events']
    const reply: CanonicalEventsResult = { events: tail, latest_seq: 43, last_sequence: 43, epoch: EPOCH, replay_epoch: EPOCH, truncated: false, snapshot_required: false, count: 3 }
    const replay = parseReplay(reply)
    expect(replay).toMatchObject({ snapshotRequired: false, epoch: EPOCH })
    expect(replay.events.map(({ stamp }) => stamp)).toEqual([41, 42, 43].map(seq => ({ epoch: EPOCH, seq, generation: 1 })))
    expect(replay.events.map(({ event }) => event?.type)).toEqual(['text.delta', 'turn.ended', 'meta'])
  })

  it('marks every replayed frame as seen at no known time', () => {
    const tail = params.slice(-3) as unknown as CanonicalEventsResult['events']
    const replay = parseReplay({ events: tail, latest_seq: 43, last_sequence: 43, epoch: EPOCH, replay_epoch: EPOCH, truncated: false, snapshot_required: false, count: 3 })
    expect(replay.events.map(({ seenAt }) => seenAt)).toEqual([null, null, null])
  })

  it('passes on that the gateway cannot replay', () => {
    const reply: CanonicalEventsResult = { events: [], latest_seq: 90, last_sequence: 90, epoch: 'e2', replay_epoch: 'e2', truncated: true, snapshot_required: true, count: 0 }
    expect(parseReplay(reply)).toEqual({ snapshotRequired: true, epoch: 'e2', events: [] })
  })
})

describe('parseTranscript', () => {
  const page = (rows: readonly TranscriptMessage[], next: string | null): StoredTranscriptResult =>
    ({ session_id: SESSION, rows: rows.map(row => ({ ...row, row_kind: 'message' as const })), next_cursor: next, reset: false })

  it('reads pages newest first into turns oldest first, continuing from the oldest page cursor', () => {
    const newer = stored.map(row => (row.row_id == null ? row : { ...row, row_id: row.row_id + 100 }))
    const compaction = { role: 'system', text: 'Earlier work summarised.', row_id: 50 }
    const oldest = { ...page([...stored, compaction], 'cursor-1') }
    const history = parseTranscript([page(newer, null), { ...oldest, rows: oldest.rows.map(row => (row.row_id === 50 ? { ...row, row_kind: 'compaction' as const } : row)) }])
    expect(history.older).toEqual({ cursor: 'cursor-1' })
    expect(history.turns.map(turn => turn.rows)).toEqual([[1, 2, 6, 10], [101, 102, 106, 110]])
    expect(history.turns.map(turn => turn.outcome.kind)).toEqual(['complete', 'complete'])
    expect(history.turns[0]?.items.at(-1)).toEqual({ kind: 'notice', what: 'said', tone: 'info', text: 'Earlier work summarised.' })
  })

  it('skips a row it cannot use without failing the page', () => {
    expect(parseRows([...stored.slice(0, 2), { role: 'assistant', text: 'x', row_id: -1 }, 'junk', ...stored.slice(2)]).turns[0]?.rows).toEqual([1, 2, 6, 10])
  })
})

describe('parseUserChats and parseServerRequest', () => {
  it('reads the fixture list row with its start time in milliseconds', () => {
    const { sessions } = fixture.header.list as { sessions: CanonicalSessionListRow[] }
    expect(parseUserChats(sessions)).toEqual([{ id: SESSION, title: '', preview: null, lastActiveAt: 1795251600000, pinned: false }])
  })

  it('keeps the pin a picker row carries (gateway/session_picker_fields.py:42)', () => {
    const row = (id: string, pinned?: boolean | null): CanonicalSessionListRow =>
      ({ session_id: id, id, title: id, source: 'gui', started_at: 1795251600, message_count: 2, running: false, ...(pinned === undefined ? {} : { pinned }) })
    expect(parseUserChats([row('a', true), row('b', false), row('c', null), row('d')]).map(listed => listed.pinned)).toEqual([true, false, false, false])
  })

  it('leaves out a chat a scheduled job runs, and keeps one the user talks in', () => {
    const row = (id: string, source: string): CanonicalSessionListRow =>
      ({ session_id: id, id, title: id, source, started_at: 1795251600, message_count: 2, running: false })
    expect(parseUserChats([row('local-job', 'cron'), row('local-chat', 'gui')]).map(listed => listed.id)).toEqual(['local-chat'])
  })

  it('reads an app-level request as a bridge with no session', () => {
    expect(parseServerRequest({ id: 'r2', method: 'theme.apply', params: { session_id: '' } })).toEqual({ kind: 'bridge', requestId: 'r2', method: 'theme.apply', sessionId: null })
  })
})

describe('parseInlineDiff and parseToolResult', () => {
  it('keeps one FileDiff per file header and drops the banner and the omitted summary', () => {
    const raw = ['  ┊ review diff', '\u001b[33ma/a.txt → b/a.txt\u001b[0m', '@@ -1 +1 @@', '-x', '+y', 'a/b.txt → b/b.txt', '@@ -0,0 +1 @@', '+new', '… omitted 4 diff line(s)'].join('\n')
    expect(parseInlineDiff(raw).map(({ path, createsFile, cut, added, removed }): Partial<FileDiff> => ({ path, createsFile, cut, added, removed }))).toEqual([
      { path: 'a.txt', createsFile: false, cut: false, added: 1, removed: 1 },
      { path: 'b.txt', createsFile: true, cut: true, added: 1, removed: 0 }
    ])
  })

  it('marks a file cut when the cap falls between two of its hunks, though every kept hunk is whole', () => {
    const raw = ['a/a.txt → b/a.txt', '@@ -1 +1 @@', '-x', '+y', '… omitted 4 diff line(s)'].join('\n')
    expect(parseInlineDiff(raw).map(diff => diff.cut)).toEqual([true])
  })

  it('marks a file cut when the cap falls inside a hunk', () => {
    const raw = ['a/a.txt → b/a.txt', '@@ -1,90 +1,90 @@', ' one', '-two', '+three'].join('\n')
    expect(parseInlineDiff(raw).map(diff => diff.cut)).toEqual([true])
  })

  it('reads a /dev/null target as a delete', () => {
    const raw = ['a/old.txt → /dev/null', '@@ -1 +0,0 @@', '-gone'].join('\n')
    expect(parseInlineDiff(raw).map(({ path, deletesFile, cut }) => ({ path, deletesFile, cut }))).toEqual([{ path: 'old.txt', deletesFile: true, cut: false }])
  })

  it('leaves whole files uncut when a note sits between them', () => {
    const raw = ['a/a.txt → b/a.txt', '@@ -1 +1 @@', '-x', '+y', '# Moved: a.txt -> b.txt', 'a/c.txt → b/c.txt', '@@ -1 +1 @@', '-p', '+q'].join('\n')
    expect(parseInlineDiff(raw).map(diff => diff.cut)).toEqual([false, false])
  })

  it.each(['# Moved: a.txt -> b.txt', '# Deleted: c.txt'])('leaves a whole file uncut when the patch ends with "%s"', note => {
    const raw = ['a/a.txt → b/a.txt', '@@ -1 +1 @@', '-x', '+y', note].join('\n')
    expect(parseInlineDiff(raw).map(diff => diff.cut)).toEqual([false])
  })

  it('leaves a whole diff uncut', () => {
    const raw = ['  ┊ review diff', 'a/a.txt → b/a.txt', '@@ -1,2 +1,2 @@', ' one', '-two', '+three'].join('\n')
    expect(parseInlineDiff(raw).map(diff => diff.cut)).toEqual([false])
  })

  it('strips ANSI from command output and caps text at 256 kB', () => {
    expect(parseToolResult('{"output": "\\u001b[31mred\\u001b[0m", "exit_code": 1, "error": null}', null, false))
      .toEqual({ kind: 'command', output: 'red', exitCode: 1, clipped: 0 } satisfies ToolResult)
    const long = parseToolResult('x'.repeat(256 * 1024 + 10), null, true)
    expect(long).toMatchObject({ kind: 'text', isError: true, clipped: 10 })
    expect(long.kind === 'text' && long.text.length).toBe(256 * 1024)
  })

  it('pretty-prints other JSON, prefers Hermes\'s own text, and reads nothing as none', () => {
    expect(parseToolResult('{"a":1}', null, false)).toEqual({ kind: 'text', text: '{\n  "a": 1\n}', isError: false, clipped: 0 })
    expect(parseToolResult('{"a":1}', 'a is 1', false)).toMatchObject({ text: 'a is 1' })
    expect(parseToolResult('plain words', null, false)).toMatchObject({ kind: 'text', text: 'plain words' })
    expect(parseToolResult(null, null, false)).toEqual({ kind: 'none' })
  })
})

describe('parseToolResult on a computer-use capture', () => {
  const PNG = 'iVBORw0KGgo'.repeat(4000)
  const SUMMARY = "capture mode=vision 1440x900 app=screen window='Full screen (composited)'\n0 interactable element(s):\n  (shareable screenshot saved to /home/liam/.hermes/cache/images/computer_use_8852.png)"
  const envelope = (extra: object = {}) => JSON.stringify({
    _multimodal: true,
    content: [{ type: 'text', text: SUMMARY }, { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }],
    text_summary: SUMMARY,
    meta: { mode: 'vision', width: 1440, height: 900, screenshot_path: '/home/liam/.hermes/cache/images/computer_use_8852.png' },
    ...extra
  })
  const cutAt = (json: string, length: number) => JSON.stringify({ output: json.slice(0, length), truncated: true })

  it('reads the summary of a whole result and none of its image', () => {
    expect(parseToolResult(envelope(), null, false)).toEqual({ kind: 'text', text: SUMMARY, isError: false, clipped: 0 })
  })

  it('reads the summary from the text items when text_summary is empty', () => {
    expect(parseToolResult(envelope({ text_summary: '' }), null, false)).toEqual({ kind: 'text', text: SUMMARY, isError: false, clipped: 0 })
  })

  it('reads the summary from the text items when the result has no text_summary', () => {
    const bare: { text_summary?: string } = JSON.parse(envelope())
    delete bare.text_summary
    expect(parseToolResult(bare, null, false)).toEqual({ kind: 'text', text: SUMMARY, isError: false, clipped: 0 })
  })

  it('recovers the summary from the 32 KiB prefix the gateway sends past its cap', () => {
    const result = parseToolResult(cutAt(envelope(), 32 * 1024), null, false)
    expect(result).toEqual({ kind: 'text', text: SUMMARY, isError: false, clipped: 0 })
  })

  it('shows no base64 when the prefix ends inside the image', () => {
    const result = parseToolResult(cutAt(envelope(), 32 * 1024), null, false)
    expect(JSON.stringify(result)).not.toContain('iVBOR')
  })

  it('reads nothing from a prefix that ends before its summary does', () => {
    expect(parseToolResult(cutAt(envelope(), 90), null, false)).toEqual({ kind: 'none' })
  })

  it('reads a failure as its message, marked as an error', () => {
    const error = 'capture failed: cua-driver get_desktop_state failed: Capture error: $DISPLAY variable not set'
    expect(parseToolResult(JSON.stringify({ error }), null, true)).toEqual({ kind: 'text', text: error, isError: true, clipped: 0 })
    expect(parseToolResult({ error }, null, false)).toMatchObject({ text: error, isError: true })
  })

  it('prefers Hermes\'s own text to the message of a failure', () => {
    expect(parseToolResult('{"error": "x"}', 'it failed', true)).toMatchObject({ text: 'it failed' })
  })

  it('leaves an object with more than an error to the pretty printer when nothing marks it a failure', () => {
    expect(parseToolResult('{"error": "x", "path": "/a"}', null, false)).toMatchObject({ text: '{\n  "error": "x",\n  "path": "/a"\n}' })
  })

  it('reads a failure that carries more keys as its message, with the hint on its own line', () => {
    const denied = { error: 'denied by user', action: 'click' }
    const human = { ok: false, action: 'capture', code: 'human_has_control', error: 'A person is driving the screen' }
    const hinted = { error: 'no backend', hint: 'Start the screen first' }
    expect(parseToolResult(JSON.stringify(denied), null, true)).toEqual({ kind: 'text', text: 'denied by user', isError: true, clipped: 0 })
    expect(parseToolResult(JSON.stringify(human), null, true)).toMatchObject({ text: 'A person is driving the screen', isError: true })
    expect(parseToolResult(JSON.stringify(hinted), null, true)).toMatchObject({ text: 'no backend\nStart the screen first', isError: true })
    expect(parseToolResult(JSON.stringify({ error: 'x'.repeat(10), truncated: true }), null, true)).toMatchObject({ text: 'xxxxxxxxxx' })
  })

  it('reads a failure from Hermes\'s own text when that is the same JSON', () => {
    const raw = '{"error": "x"}'
    expect(parseToolResult(raw, raw, true)).toEqual({ kind: 'text', text: 'x', isError: true, clipped: 0 })
    const hinted = '{"error": "no backend", "hint": "Start it"}'
    expect(parseToolResult(hinted, hinted, true)).toMatchObject({ text: 'no backend\nStart it', isError: true })
  })

  it('keeps a failure that carries more than a message whole, as a failed execute_code does', () => {
    const failed = JSON.stringify({ status: 'error', output: 'row 2 ok\n--- stderr ---\nTraceback (most recent call last):\nZeroDivisionError: division by zero\n', tool_calls_made: 0, error: 'ZeroDivisionError: division by zero' })
    for (const resultText of [null, failed]) {
      const read = parseToolResult(failed, resultText, true)
      expect(read.kind === 'text' && read.text).toContain('row 2 ok')
      expect(read.kind === 'text' && read.text).toContain('Traceback')
    }
  })

  it('draws no image data from a failure\'s message', () => {
    const read = parseToolResult(JSON.stringify({ error: `refused data:image/png;base64,${PNG}`, truncated: true }), null, true)
    expect(read).toMatchObject({ text: 'refused [image data]', isError: true })
  })

  it('keeps Hermes\'s own text when it is not that JSON', () => {
    expect(parseToolResult('{"error": "x", "action": "click"}', 'it failed', true)).toMatchObject({ text: 'it failed' })
  })

  it('draws no image data from any other result', () => {
    const other = parseToolResult(JSON.stringify({ shot: `data:image/png;base64,${PNG}`, n: 1 }), null, false)
    expect(other.kind === 'text' && other.text).toContain('[image data]')
    expect(JSON.stringify(other)).not.toContain('iVBOR')
  })
})

describe('parseRows and a tool reached through tool search', () => {
  const bridged = (calls: unknown, id = 'call_9a1c') => ({ role: 'tool', name: 'tool_call', context: 'Computer Use', tool_call_id: id, args: { calls } })
  const capture = { action: 'capture', app: 'screen', mode: 'vision' }
  const itemsOf = (...rows: readonly object[]) => only(parseRows([{ role: 'user', text: 'Show me', row_id: 1 }, ...rows, { role: 'assistant', text: 'Here.', row_id: 3 }]).turns).items.filter(item => item.kind === 'tool')

  it('reads the call a wrapper holds as that tool, with the id the row had', () => {
    expect(itemsOf(bridged([{ name: 'computer_use', arguments: capture }]))).toEqual([
      { kind: 'tool', id: 'call_9a1c', name: 'computer_use', args: capture, status: { s: 'done', durationS: null, diffs: [], image: null, result: { kind: 'none' } } }
    ])
  })

  it('reads each call of a wrapper as a step of its own, in order, under ids that stay apart', () => {
    const steps = itemsOf(bridged([{ name: 'computer_use', arguments: capture }, { name: 'terminal', arguments: { command: 'ls' } }]))
    expect(steps.map(step => [step.id, step.name, step.args])).toEqual([
      ['call_9a1c:0', 'computer_use', capture], ['call_9a1c:1', 'terminal', { command: 'ls' }]
    ])
  })

  it('gives no call of a wrapper with several the one result the row holds', () => {
    const steps = itemsOf({ ...bridged([{ name: 'computer_use', arguments: capture }, { name: 'terminal', arguments: {} }]), content: 'both ran' })
    expect(steps.map(step => step.status.s === 'done' && step.status.result)).toEqual([{ kind: 'none' }, { kind: 'none' }])
  })

  it('keeps a wrapper it cannot read as the tool_call it was', () => {
    for (const calls of [[], [{ arguments: capture }], [{ name: 'computer_use', arguments: 'x' }], 'x', null]) {
      expect(itemsOf(bridged(calls)).map(step => step.name)).toEqual(['tool_call'])
    }
  })

  it('reads arguments Hermes sent as a JSON string, and an empty string as none', () => {
    const named = (argumentsText: string) => itemsOf(bridged([{ name: 'computer_use', arguments: argumentsText }])).map(step => [step.name, step.args])
    expect(named(JSON.stringify(capture))).toEqual([['computer_use', capture]])
    expect(named('')).toEqual([['computer_use', {}]])
    expect(named('  ')).toEqual([['computer_use', {}]])
    expect(itemsOf(bridged([{ name: 'list_apps', arguments: null }])).map(step => step.args)).toEqual([{}])
  })

  it('keeps a wrapper whose string arguments are not a JSON object', () => {
    for (const argumentsText of ['x', '[1]', '"x"', '3']) {
      expect(itemsOf(bridged([{ name: 'computer_use', arguments: argumentsText }])).map(step => step.name), argumentsText).toEqual(['tool_call'])
    }
  })

  it('reads every single-call envelope Hermes accepts, with the name trimmed', () => {
    const wrapped = (args: object) => itemsOf({ role: 'tool', name: 'tool_call', tool_call_id: 'c1', args }).map(step => [step.name, step.args])
    const call = { name: 'computer_use', arguments: capture }
    expect(wrapped(call)).toEqual([['computer_use', capture]])
    expect(wrapped({ calls: call })).toEqual([['computer_use', capture]])
    expect(wrapped({ calls: JSON.stringify([call]) })).toEqual([['computer_use', capture]])
    expect(wrapped({ calls: JSON.stringify(call) })).toEqual([['computer_use', capture]])
    expect(wrapped({ calls: [{ ...call, name: ' computer_use ' }] })).toEqual([['computer_use', capture]])
    for (const args of [{ name: ' ', arguments: capture }, { calls: '[' }, { calls: JSON.stringify([]) }, { calls: [{ name: ' ', arguments: capture }] }]) {
      expect(wrapped(args).map(([name]) => name), JSON.stringify(args)).toEqual(['tool_call'])
    }
  })

  it('reads a call with no arguments as one with none', () => {
    expect(itemsOf(bridged([{ name: 'list_apps' }])).map(step => [step.name, step.args])).toEqual([['list_apps', {}]])
  })

  it('leaves a tool row that is no wrapper alone', () => {
    expect(itemsOf({ role: 'tool', name: 'terminal', tool_call_id: 'c1', args: { command: 'ls' } }).map(step => [step.id, step.name])).toEqual([['c1', 'terminal']])
  })
})


describe('usage', () => {
  const frame = (type: string, payload: Record<string, unknown>) => ({ type, session_id: SESSION, seq: 9, replay_epoch: EPOCH, execution_generation: 1, payload })
  const VIEW = {
    model: 'fast-small', input: 1204, output: 380, reasoning: 412, prompt: 2404, completion: 380, total: 2784, calls: 4,
    context_used: 68_000, context_max: 200_000, context_percent: 34, context_source: 'rough_estimate', context_estimated: true,
    cache_read: 900, cache_write: 300, cache_hit_pct: 37, cost_usd: 0.42, cost_status: 'estimated'
  }
  const FILL = { used: 68_000, max: 200_000, percent: 34, estimated: true }

  it('reads the token totals and the context fill off a turn\'s end, and nothing else', () => {
    expect(parseEvent(frame('message.complete', { text: null, status: 'complete', usage: VIEW }))).toMatchObject({
      event: { type: 'turn.ended', usage: { totals: { input: 1204, output: 380, reasoning: 412 }, context: FILL } }
    })
    const parsed = parseEvent(frame('message.complete', { text: null, status: 'complete', usage: VIEW }))
    expect(JSON.stringify(parsed)).not.toMatch(/cache|cost|0\.42/)
  })

  it('reads a view with no context figures as totals only, and one with no counters as a fill only', () => {
    expect(parseEvent(frame('message.complete', { status: 'complete', usage: { input: 9, output: 1 } })))
      .toMatchObject({ event: { usage: { totals: { input: 9, output: 1, reasoning: 0 }, context: null } } })
    expect(parseEvent(frame('message.complete', { status: 'complete', usage: { context_used: 10, context_max: 40 } })))
      .toMatchObject({ event: { usage: { totals: null, context: { used: 10, max: 40, percent: 25, estimated: false } } } })
  })

  it('still ends the turn when the usage is not usable', () => {
    expect(parseEvent(frame('message.complete', { status: 'complete', usage: { input: 'many', output: 1 } })))
      .toMatchObject({ event: { type: 'turn.ended', outcome: { kind: 'complete' }, usage: { totals: null, context: null } } })
  })

  it('reads the context fill off a session.usage tick', () => {
    expect(parseEvent(frame('session.usage', { usage: VIEW, input_tokens: 1204 }))).toMatchObject({ event: { type: 'usage', context: FILL } })
    expect(parseEvent(frame('session.usage', { input_tokens: 1204 }))).toMatchObject({ event: { type: 'usage', context: null } })
  })

  it('reads session.stats the way Hermes builds its view from it', () => {
    const stats = (more: Record<string, unknown>) => parseStats({ input_tokens: 1204, output_tokens: 380, reasoning_tokens: 412, ...more } as unknown as SessionStats)
    expect(stats({ last_prompt_tokens: 68_000, context_length: 200_000, context_source: 'rough_estimate', cache_read_tokens: 900 }))
      .toEqual({ totals: { input: 1204, output: 380, reasoning: 412 }, context: FILL })
    expect(stats({ last_prompt_tokens: 250_000, context_length: 200_000, context_source: 'provider_usage' }).context)
      .toEqual({ used: 200_000, max: 200_000, percent: 100, estimated: false })
    expect(stats({ last_prompt_tokens: 0, context_length: null }).context).toBeNull()
  })

  it('reads a context breakdown, leaving out a category it cannot use and every colour', () => {
    const reply = {
      categories: [{ id: 'system_prompt', label: 'System', tokens: 6000, color: '#888' }, { id: 'broken', tokens: 'lots' }, { id: 'conversation', tokens: 51_000 }],
      context_used: 68_000, context_max: 200_000, context_percent: 34, context_estimated: true, model: 'fast-small', prompt_cache: { tier: '5m' }
    } as unknown as SessionContextBreakdownResult
    expect(parseContextBreakdown(reply)).toEqual({
      model: 'fast-small', used: 68_000, max: 200_000, percent: 34, estimated: true,
      categories: [{ id: 'system_prompt', label: 'System', tokens: 6000 }, { id: 'conversation', label: 'conversation', tokens: 51_000 }]
    })
    expect(parseContextBreakdown({} as SessionContextBreakdownResult)).toEqual({ model: null, used: 0, max: 0, percent: 0, estimated: false, categories: [] })
  })
})

describe('rewrites', () => {
  const receipt = (payload: Record<string, unknown>) => ({ type: 'session.updated', session_id: SESSION, seq: 9, replay_epoch: EPOCH, payload: { session_id: SESSION, revision: 4, execution_generation: 2, ...payload } })

  it.each(['compress', 'reset'])('reads a %s receipt from any client as a rewrite of the stored rows', operation => {
    expect(parseEvent(receipt({ operation }))).toMatchObject({ event: { type: 'meta', revision: 4, generation: 2, rewritten: true } })
  })

  it('reads the other receipts for what they change', () => {
    expect(parseEvent(receipt({ operation: 'rewind', target_message: { id: 7 } }))).toMatchObject({ event: { type: 'meta', cutBefore: 7 } })
    expect(parseEvent(receipt({ operation: 'workspace', cwd: '/work/docs' }))).toMatchObject({ event: { type: 'meta', revision: 4 } })
  })
})

describe('side answers', () => {
  const frame = (type: string, payload: Record<string, unknown>) => ({ type, session_id: SESSION, seq: 9, replay_epoch: EPOCH, payload })

  it('reads a side question\'s answer with its words, and a background answer without', () => {
    expect(parseEvent(frame('btw.complete', { task_id: 'btw_1', question: 'Which file?', text: 'notes.md' }))).toMatchObject({
      stamp: { seq: 9, generation: null }, event: { type: 'side.answered', id: 'btw_1', kind: 'btw', asked: 'Which file?', text: 'notes.md' }
    })
    expect(parseEvent(frame('background.complete', { task_id: 'bg_1', text: 'error: no provider' }))).toMatchObject({
      event: { type: 'side.answered', id: 'bg_1', kind: 'background', asked: null, text: 'error: no provider' }
    })
    expect(parseEvent(frame('btw.complete', { task_id: '', text: 'x' }))).toMatchObject({ event: null, skipped: 'invalid' })
  })
})

describe('the switches Hermes says', () => {
  const frame = (payload: Record<string, unknown>) => ({ type: 'session.info', session_id: SESSION, seq: 9, replay_epoch: EPOCH, payload })

  it('reads the effort, fast, YOLO and folder a session.info names, and nothing it leaves out', () => {
    expect(parseEvent(frame({ yolo: true }))).toMatchObject({ event: { type: 'meta', tuning: { yolo: true } } })
    expect(parseEvent(frame({ service_tier: 'priority', fast: true }))).toMatchObject({ event: { type: 'meta', tuning: { fast: true } } })
    expect(parseEvent(frame({ reasoning_effort: 'high', fast: false, yolo: false, cwd: '/work/docs' }))).toMatchObject({
      event: { type: 'meta', cwd: '/work/docs', tuning: { effort: 'high', fast: false, yolo: false } }
    })
    expect(parseEvent(frame({ reasoning_effort: '' }))).toMatchObject({ event: { tuning: { effort: 'default' } } })
    expect(parseEvent(frame({ reasoning_effort: 'turbo' }))).toMatchObject({ event: { tuning: { effort: null } } })
    expect(parseEvent(frame({ revision: 3 }))).not.toMatchObject({ event: { tuning: expect.anything() } })
    expect(parseEvent(frame({ revision: 3, cwd: '' }))).not.toMatchObject({ event: { cwd: expect.anything() } })
  })

  it('reads them from an attach reply, each null when Hermes sends none', () => {
    const info = { desktop_protocol: 'hermes-gateway-v1', title: 'Errand' } as const
    expect(parseSnapshot(snapshotReply({ info: { ...info, yolo: true, reasoning_effort: 'none', fast: true } })).tuning).toEqual({ effort: 'none', fast: true, yolo: true })
    expect(parseSnapshot(snapshotReply({ info: { ...info, yolo: false } })).tuning).toEqual({ effort: null, fast: null, yolo: false })
    expect(parseSnapshot(snapshotReply({ info })).tuning).toEqual({ effort: null, fast: null, yolo: null })
  })
})

describe('models', () => {
  const frame = (type: string, payload: Record<string, unknown>) => ({ type, session_id: SESSION, seq: 9, replay_epoch: EPOCH, payload })

  it('reads the model Hermes names on session.info and on a committed session.updated', () => {
    expect(parseEvent(frame('session.info', { revision: 3, model: 'careful-large', provider: 'acme' })))
      .toMatchObject({ event: { type: 'meta', revision: 3, model: { id: 'careful-large', provider: 'acme' } } })
    expect(parseEvent(frame('session.updated', { session_id: SESSION, operation: 'model', revision: 3, model: 'careful-large' })))
      .toMatchObject({ event: { type: 'meta', model: { id: 'careful-large', provider: null } } })
    expect(parseEvent(frame('session.updated', { session_id: SESSION, operation: 'model', status: 'deferred', model: 'careful-large' })))
      .toMatchObject({ event: { type: 'meta' } })
    expect(parseEvent(frame('session.updated', { session_id: SESSION, operation: 'model', status: 'deferred', model: 'careful-large' })))
      .not.toMatchObject({ event: { model: expect.anything() } })
  })

  it('settles a pick on a committed or refused receipt, carrying the generation the switch moved to', () => {
    const base = { session_id: SESSION, operation: 'model', revision: 4 }
    expect(parseEvent(frame('session.updated', { ...base, model: 'careful-large', provider: 'acme', execution_generation: 3 })))
      .toMatchObject({ event: { type: 'meta', revision: 4, model: { id: 'careful-large' }, pick: { is: 'settled' }, generation: 3, countsRestart: true } })
    const refused = parseEvent(frame('session.updated', { ...base, status: 'refused', reason: 'model_resolution_failed', target_model: 'careful-large', model: 'fast-small' }))
    expect(refused).toMatchObject({ event: { model: { id: 'fast-small' }, pick: { is: 'settled' } } })
    expect(refused).not.toMatchObject({ event: { countsRestart: expect.anything() } })
    expect(parseEvent(frame('session.updated', { session_id: SESSION, operation: 'rename', revision: 5, title: 'Notes' })))
      .not.toMatchObject({ event: { pick: expect.anything() } })
  })

  it('reads the row a rewind receipt cut before, and no cut from any other receipt', () => {
    const rewind = { session_id: SESSION, operation: 'rewind', revision: 6, execution_generation: 4, rewound_count: 4, target_message: { id: 3, role: 'user', content: 'Add a line' } }
    expect(parseEvent(frame('session.updated', rewind))).toMatchObject({ event: { type: 'meta', revision: 6, generation: 4, cutBefore: 3 } })
    expect(parseEvent(frame('session.updated', { session_id: SESSION, operation: 'rename', revision: 5, title: 'Notes', target_message: { id: 3 } })))
      .not.toMatchObject({ event: { cutBefore: expect.anything() } })
  })

  it('asks for a held pick Hermes wants confirmed at the turn boundary', () => {
    const asked = {
      session_id: SESSION, operation: 'model', status: 'confirmation_required', confirm_required: true, confirm: 'tok',
      confirm_message: 'This model costs more.', payload: { model: 'careful-large', provider: 'acme' }, committed_model: 'fast-small', committed_provider: 'acme'
    }
    expect(parseEvent(frame('session.updated', asked))).toMatchObject({
      event: {
        type: 'meta',
        model: { id: 'fast-small', provider: 'acme' },
        pick: { is: 'asking', ask: { model: { id: 'careful-large', provider: 'acme' }, token: 'tok', message: 'This model costs more.' } }
      }
    })
  })

  it('keeps signed-in providers and their usable models, once each, in Hermes order', () => {
    const menu = parseModelMenu({
      model: 'fast-small',
      provider: 'acme',
      providers: [
        { slug: 'acme', name: 'Acme', models: ['fast-small', 'careful-large', 'retired', 'fast-small'], unavailable_models: ['retired'], authenticated: true },
        { slug: 'signed-out', name: 'Signed out', models: ['locked'], authenticated: false },
        { slug: 'local', name: 'Local', models: ['local-7b'] },
        { name: 'no slug', models: ['lost'] } as never
      ]
    })
    expect(menu).toEqual({
      options: [
        { id: 'fast-small', provider: 'acme', providerName: 'Acme' },
        { id: 'careful-large', provider: 'acme', providerName: 'Acme' },
        { id: 'local-7b', provider: 'local', providerName: 'Local' }
      ],
      fallback: { id: 'fast-small', provider: 'acme' }
    })
    expect(parseModelMenu({ providers: [] })).toEqual({ options: [], fallback: null })
  })

  it('tells a deferred pick and a confirmation apart from a committed one', () => {
    const base = { session_id: SESSION, operation: 'model', revision: 4 }
    expect(parseModelReceipt({ ...base, status: 'deferred', model: 'careful-large', execution_generation: 2 })).toEqual({ status: 'deferred', during: 2 })
    expect(parseModelReceipt({ ...base, status: 'confirmation_required', confirm: 'tok', confirm_message: 'This model costs more.' }))
      .toEqual({ status: 'confirm', confirm: { token: 'tok', message: 'This model costs more.' } })
    expect(parseModelReceipt({ ...base, status: 'applied', model: 'careful-large' })).toEqual({ status: 'committed' })
    expect(parseModelReceipt({ ...base, status: 'deferred' })).toEqual({ status: 'deferred', during: null })
    expect(parseModelReceipt({ ...base, status: 'confirmation_required' }))
      .toEqual({ status: 'confirm-without-token', message: 'Hermes asks you to confirm this model before it switches.' })
    expect(parseModelReceipt({ ...base, status: 'deferred', execution_generation: 'two' })).toEqual({ status: 'committed' })
  })
})

describe('parseEvent on helpers, the plan and reasoning', () => {
  const recorded = loadFixture(fileURLToPath(new URL('../../../fixtures/delegate.jsonl', import.meta.url)))
  const frames = recorded.steps.flatMap(step => ('push' in step ? [(step.push as { params: Params }).params] : []))
  const of = (type: string) => frames.filter(frame => frame.type === type).map(eventOf)
  const frame = (type: string, payload: unknown) => ({ type, session_id: SESSION, seq: 7, replay_epoch: EPOCH, payload })
  const parsed = (type: string, payload: unknown) => {
    const result = parseEvent(frame(type, payload))
    return result.scope === 'session' ? result.event : null
  }
  const GOAL = 'Check the disk'

  it('reads a reasoning delta as a piece of the block and reasoning.available as the whole block', () => {
    expect(of('reasoning.delta')[0]).toEqual({ type: 'reasoning', text: 'The user wants:', whole: false })
    expect(parsed('reasoning.available', { text: 'All of it.' })).toEqual({ type: 'reasoning', text: 'All of it.', whole: true })
    expect(parseEvent(frame('reasoning.delta', {}))).toMatchObject({ event: null, skipped: 'invalid' })
  })

  it('reads the recorded to-do list in Hermes\'s order with its revision', () => {
    expect(of('todo.updated').map(event => event.type === 'plan' && [event.revision, event.entries.map(entry => `${entry.id}:${entry.status}`)])).toEqual([
      [1, ['2:in_progress', '1:pending', '3:pending']],
      [2, ['2:completed', '1:in_progress', '3:pending']],
      [3, ['2:completed', '1:completed', '3:completed']]
    ])
  })

  it('takes a numeric id as its string, skips an entry with no words or no id, and keeps the first of two with one id', () => {
    const todos = [
      { id: 4, content: ' Ship it ', status: 'done-ish', parent: 1 },
      { id: '5', content: '   ', status: 'pending' },
      { content: 'No id', status: 'pending' },
      { id: '6', content: 'Child', status: 'cancelled', parent: '4' },
      { id: '6', content: 'Again', status: 'completed' },
      'not an entry'
    ]
    expect(parsed('todo.updated', { todos, revision: 7 })).toEqual({
      type: 'plan', revision: 7, entries: [
        { id: '4', text: 'Ship it', status: 'pending', parentId: '1' },
        { id: '6', text: 'Child', status: 'cancelled', parentId: '4' }
      ]
    })
  })

  it('cannot use a to-do list without a list or a revision', () => {
    expect(parseEvent(frame('todo.updated', { todos: 'none', revision: 1 }))).toMatchObject({ event: null, skipped: 'invalid' })
    expect(parseEvent(frame('todo.updated', { todos: [] }))).toMatchObject({ event: null, skipped: 'invalid' })
  })

  it('reads Hermes\'s unused store as no plan, and an empty list at a later revision as a cleared one', () => {
    expect(parseEvent(frame('todo.updated', { todos: [], revision: 0 }))).toMatchObject({ event: null, skipped: 'unshown' })
    expect(parsed('todo.updated', { todos: [], revision: 4 })).toEqual({ type: 'plan', revision: 4, entries: [] })
  })

  it('reads each recorded subagent frame as an update of one helper', () => {
    const updates = frames.filter(({ type }) => type.startsWith('subagent.')).map(eventOf)
    for (const update of updates) expect(update).toMatchObject({ type: 'helper', id: 'sa-0-13199361', parentId: null, depth: 0, goal: expect.stringMatching(/^In the folder/) })
    expect(updates.map(update => update.type === 'helper' && update.update)).toEqual([
      { is: 'queued' },
      { is: 'working', doing: null },
      { is: 'working', doing: 'thinking' },
      { is: 'tool', name: 'terminal', preview: 'du -sh /tmp/highwing-backup-work/backups + 1 command' },
      { is: 'working', doing: 'thinking' },
      { is: 'working', doing: 'thinking' },
      { is: 'progress' },
      { is: 'ended', status: 'completed', durationS: 3.27, summary: expect.stringMatching(/^\{"df_output"/) }
    ])
    expect(updates.map(update => update.type === 'helper' && update.toolCount)).toEqual([0, 0, 0, 1, 1, 1, 1, 1])
  })

  it('names a helper Hermes sent no id for by its delegation and task index, and defaults its depth', () => {
    expect(parsed('subagent.start', { goal: GOAL, task_count: 2, task_index: 1, delegation_id: 'deleg_1' })).toMatchObject({ id: 'deleg_1:1', depth: 0 })
    expect(parsed('subagent.start', { goal: GOAL, task_count: 1, task_index: 0 })).toMatchObject({ id: 'task:0' })
    expect(parsed('subagent.start', { goal: GOAL, task_count: 1, task_index: 0, subagent_id: 'sa-2', parent_id: 'sa-1', depth: 1 }))
      .toMatchObject({ id: 'sa-2', parentId: 'sa-1', depth: 1 })
    expect(parseEvent(frame('subagent.start', { task_count: 1, task_index: 0, subagent_id: 'sa-1' }))).toMatchObject({ event: null, skipped: 'invalid' })
  })

  it('falls back to the frame text for a tool preview, and to "tool" for a nameless tool', () => {
    expect(parsed('subagent.tool', { goal: GOAL, task_count: 1, task_index: 0, subagent_id: 'sa-1', text: 'ls' }))
      .toMatchObject({ update: { is: 'tool', name: 'tool', preview: 'ls' } })
    expect(parsed('subagent.tool', { goal: GOAL, task_count: 1, task_index: 0, subagent_id: 'sa-1', tool_name: 'read_file' }))
      .toMatchObject({ update: { is: 'tool', name: 'read_file', preview: null } })
  })

  it.each([
    [undefined, 'completed'], ['completed', 'completed'], ['failed', 'failed'], ['error', 'failed'],
    ['timeout', 'timeout'], ['interrupted', 'interrupted'], ['running', 'failed']
  ])('ends a helper whose status is %s as %s', (status, end) => {
    expect(parsed('subagent.complete', { goal: GOAL, task_count: 1, task_index: 0, subagent_id: 'sa-1', ...(status === undefined ? {} : { status }) }))
      .toMatchObject({ update: { is: 'ended', status: end, durationS: null, summary: null } })
  })

  it('strips ANSI from a helper summary and drops a blank one', () => {
    const ended = (summary: string) => parsed('subagent.complete', { goal: GOAL, task_count: 1, task_index: 0, subagent_id: 'sa-1', summary })
    expect(ended('\u001b[32mAll good\u001b[0m')).toMatchObject({ update: { summary: 'All good' } })
    expect(ended('\u001b[0m  \n')).toMatchObject({ update: { summary: null } })
  })
})

describe('parseRows and reasoning', () => {
  const recorded = loadFixture(fileURLToPath(new URL('../../../fixtures/delegate.jsonl', import.meta.url)))
  const rows = recorded.steps.flatMap(step => ('stored' in step ? [step.stored as TranscriptMessage[]] : [])).at(-1) ?? []
  const user = (text: string): TranscriptMessage => ({ role: 'user', text })
  const assistant = (text: string, reasoning?: string): TranscriptMessage => ({ role: 'assistant', text, ...(reasoning === undefined ? {} : { reasoning }) })

  it('puts an assistant row\'s reasoning above its text, sealed and with no times', () => {
    expect(only(parseRows([user('Why?'), assistant('Because.', 'Let me think.')]).turns).items).toEqual([
      { kind: 'reasoning', text: 'Let me think.', sealed: true, startedAt: null, endedAt: null },
      { kind: 'text', markdown: 'Because.', sealed: true }
    ])
  })

  it('keeps a row that holds only reasoning, and drops blank reasoning', () => {
    expect(only(parseRows([user('Why?'), assistant('', 'Thinking first.'), assistant('Because.', ' \n')]).turns).items.map(item => item.kind))
      .toEqual(['reasoning', 'text'])
  })

  it('counts a turn whose answer is followed by reasoning as answered', () => {
    const { turns, unfinished } = parseRows([user('Why?'), assistant('Because.'), assistant('', 'An afterthought.')])
    expect(unfinished).toBeNull()
    expect(only(turns).outcome).toEqual({ kind: 'complete' })
  })

  it('reads the stored delegating errand with each turn\'s reasoning blocks', () => {
    const { turns } = parseRows(rows)
    expect(turns.map(turn => turn.items.filter(item => item.kind === 'reasoning').length)).toEqual([2, 2])
    expect(turns.map(turn => turn.outcome.kind)).toEqual(['complete', 'complete'])
  })
})

describe('the chat a branch made', () => {
  it('is the session the receipt names, and none when it names none', () => {
    const receipt = { session_id: 's1', operation: 'branch', revision: 2, copied_messages: 4 }
    expect(parseBranched({ ...receipt, branched_session_id: 'child' })).toBe('child')
    expect(parseBranched(receipt)).toBeNull()
    expect(parseBranched({ ...receipt, branched_session_id: ' ' })).toBeNull()
    expect(parseBranched({ ...receipt, branched_session_id: 7 })).toBeNull()
  })
})

describe('parsePathMatches', () => {
  it('keeps the files and folders, relative as Hermes spells them, and drops every other row', () => {
    expect(parsePathMatches({
      items: [
        { text: '@sam', display: '@sam' },
        { text: '@file:archive/notes-2024.md', display: 'notes-2024.md', meta: 'archive' },
        { text: '@folder:notebooks/', display: 'notebooks/', meta: 'dir' },
        { text: '@file:My Notes.md' },
        { text: '@diff' },
        { text: '@file:' },
        { text: 7 },
        null
      ]
    } as unknown as CompletionItemsResult)).toEqual([
      { path: 'archive/notes-2024.md', folder: false },
      { path: 'notebooks/', folder: true },
      { path: 'My Notes.md', folder: false }
    ])
  })

  it('lists nothing for a reply it cannot read', () => {
    expect(parsePathMatches({} as CompletionItemsResult)).toEqual([])
    expect(parsePathMatches({ items: 'no' } as unknown as CompletionItemsResult)).toEqual([])
  })
})

describe('what Hermes says, parsed', () => {
  const said = (type: string, payload: Record<string, unknown>) => {
    const parsed = parseEvent({ type, session_id: SESSION, seq: 4, replay_epoch: EPOCH, payload })
    if (parsed.scope !== 'session') throw new Error(`${type} did not reach the session`)
    return parsed.event === null ? parsed.skipped : parsed.event
  }

  it('reads the four MoA events as steps of a round, as Hermes publishes them', () => {
    expect(said('moa.progress', { label: 'a', refs_done: 1, refs_total: 3 })).toEqual({ type: 'moa', step: { is: 'progress', done: 1, total: 3 } })
    expect(said('moa.reference', { label: 'a', text: '\u001b[1mUse rm.\u001b[0m', index: 1, count: 3 })).toEqual({ type: 'moa', step: { is: 'reference', label: 'a', text: 'Use rm.' } })
    expect(said('moa.phase', { phase: 'aggregator', aggregator: 'judge', refs_done: 3, refs_total: 3 })).toEqual({ type: 'moa', step: { is: 'aggregating', by: 'judge' } })
    expect(said('moa.aggregating', { aggregator: '' })).toEqual({ type: 'moa', step: { is: 'aggregating', by: null } })
    expect(said('moa.phase', { phase: 'references' })).toBe('invalid')
  })

  it('splits status.update by kind, and reads a process line as the signal to list the processes again', () => {
    expect(said('status.update', { kind: 'compacting', text: 'Compacting…' })).toEqual({ type: 'status', about: 'compacting', text: 'Compacting…' })
    expect(said('status.update', { kind: 'compacted', text: 'Done.' })).toEqual({ type: 'status', about: 'compacted', text: 'Done.' })
    expect(said('status.update', { kind: 'goal', text: 'Goal met.' })).toEqual({ type: 'status', about: 'goal', text: 'Goal met.' })
    expect(said('status.update', { kind: 'warn', text: 'Memory is off.' })).toEqual({ type: 'status', about: 'warning', text: 'Memory is off.' })
    expect(said('status.update', { kind: 'lifecycle', text: 'Retrying.' })).toEqual({ type: 'status', about: 'other', text: 'Retrying.' })
    expect(said('status.update', { kind: 'process', text: '[IMPORTANT: npm test printed ERROR]' })).toEqual({ type: 'processes.changed' })
    expect(said('agent.print', { text: '\u001b[2mSubagent done.\u001b[0m' })).toEqual({ type: 'status', about: 'print', text: 'Subagent done.' })
  })

  it('reads a message.start that carries a process_complete card as a turn a background process\'s end started', () => {
    expect(said('message.start', { display_kind: 'process_complete', display_text: 'Background Process Failed (exit ?)', text: '[IMPORTANT: Background process proc_1 exited]' }))
      .toEqual({ type: 'turn.started', turnId: null, admissionId: null, requestText: 'Background Process Failed (exit ?)', processEnd: 'Background Process Failed (exit ?)' })
    expect(said('message.start', { display_kind: 'async_result', display_text: 'Subagent Task Completed' })).not.toHaveProperty('processEnd')
  })

  it('reads a message.start that carries an async_delegation_complete card as a turn that opens with a report', () => {
    expect(said('message.start', { display_kind: 'async_delegation_complete', display_text: 'Subagent Task Completed: Check', text: '[ASYNC DELEGATION COMPLETE — d1]' }))
      .toEqual({ type: 'turn.started', turnId: null, admissionId: null, requestText: 'Subagent Task Completed: Check', report: { title: 'Subagent Task Completed: Check', body: '[ASYNC DELEGATION COMPLETE — d1]' } })
    expect(said('message.start', { display_kind: 'async_delegation_complete', text: 'body' })).toMatchObject({ report: { title: null, body: 'body' } })
    expect(said('message.start', { display_text: 'Subagent Task Completed: Check' }), 'a title with no card is no report').not.toHaveProperty('report')
    expect(said('message.start', { display_text: 'Background Process Finished: npm test' }), 'a title with no card is no end').not.toHaveProperty('processEnd')
  })

  it('reads the titles Hermes gives a background process\'s end as ends, and every other process line as a change to the list', () => {
    const ends = [
      'Background Process Finished: npm test', 'Background Process Failed (exit 2): npm run build', 'Background Process Terminated: sleep 60',
      'Background Process Lost: ./serve', 'Background Process Finished', '3 Background Processes Finished'
    ]
    for (const text of ends) expect(said('status.update', { kind: 'process', text })).toEqual({ type: 'processes.ended', text })
    expect(said('status.update', { kind: 'process', text: '\u001b[1mBackground Process Finished: make\u001b[0m' })).toEqual({ type: 'processes.ended', text: 'Background Process Finished: make' })
    const others = [
      '[IMPORTANT: Background process proc_1 matched "ready"]', 'Background Process Output after 5m: npm run dev', 'Subagent Task Completed: write the notes',
      'Kanban task t_1 moved to done', '3 Background Processes Finished early', ''
    ]
    for (const text of others) expect(said('status.update', { kind: 'process', text })).toEqual({ type: 'processes.changed' })
    expect(said('status.update', { kind: 'process' })).toEqual({ type: 'processes.changed' })
  })

  it('keys a notice by its key, then its id, then its words, and keeps a time to live only for a ttl notice', () => {
    expect(said('notification.show', { text: 'Credits are low.', level: 'warn', kind: 'sticky', key: 'credits', id: 'n1', ttl_ms: null }))
      .toEqual({ type: 'notice.shown', notice: { key: 'credits', level: 'warn', text: 'Credits are low.', detail: null, ttlMs: null } })
    expect(said('notification.show', { text: 'Saved.', level: 'success', kind: 'ttl', id: 'n2', ttl_ms: 4000, detail: 'All of it.' }))
      .toEqual({ type: 'notice.shown', notice: { key: 'n2', level: 'success', text: 'Saved.', detail: 'All of it.', ttlMs: 4000 } })
    expect(said('notification.show', { text: 'Odd.', level: 'loud', kind: 'sticky', ttl_ms: 4000 }))
      .toEqual({ type: 'notice.shown', notice: { key: 'Odd.', level: 'info', text: 'Odd.', detail: null, ttlMs: null } })
    expect(said('notification.clear', { key: 'credits' })).toEqual({ type: 'notice.cleared', key: 'credits' })
  })

  it('reads a prompt\'s timeout', () => {
    const prompt: CanonicalPendingPrompt = { kind: 'approval', prompt_id: 'p1', execution_generation: 2, command: 'rm x', choices: ['once'], timeout_s: 60 }
    expect(said('approval.request', { ...prompt })).toMatchObject({ type: 'prompt.opened', timeoutS: 60 })
    expect(said('approval.request', { ...prompt, timeout_s: null })).toMatchObject({ type: 'prompt.opened', timeoutS: null })
  })

  it('reads the show_reasoning control', () => {
    expect([parseShown({ value: '1' }), parseShown({ value: '0' }), parseShown({ value: 'on' }), parseShown({})]).toEqual([true, false, null, null])
  })
})

describe('what Hermes asks, parsed', () => {
  const frame = (method: string, params: Record<string, unknown>) => parseServerRequest({ id: 'srq-1', method, params: { session_id: SESSION, ...params } })
  const envelope = (type: string, payload: Record<string, unknown>) => ({ type, session_id: SESSION, replay_epoch: 'e', seq: 4, payload })
  const TARGET = { name: 'github', kind: 'connector', action: 'connect', state: 'initiated', connect_url: 'https://example.com/oauth', detail: 'Waiting for sign-in' }
  const CARD = { op_id: 'op1', seq: 2, deadline_at: 1_795_251_900, targets: [TARGET] }

  it.each([
    ['sudo', { command: 'sudo apt install jq' }, 120, { is: 'sudo', command: 'sudo apt install jq' }],
    ['secret', { env_var: 'TENOR_API_KEY', prompt: 'Tenor API key' }, 120, { is: 'env', name: 'TENOR_API_KEY', prompt: 'Tenor API key' }],
    ['vault.unlock_prompt', { backend: 'bitwarden', display_name: 'Bitwarden' }, 120, { is: 'vault', backend: 'bitwarden', name: 'Bitwarden' }],
    ['vault.save_login', { origin: 'https://example.com', site: 'Example' }, 180, { is: 'login', site: 'Example', origin: 'https://example.com' }],
    ['vault.code', { site: 'Example', hint: null }, 180, { is: 'code', site: 'Example', hint: null }]
  ])('reads %s as a masked prompt with the wait Hermes gives it', (method, params, waitS, asks) => {
    expect(frame(method, params)).toEqual({ kind: 'card', requestId: 'srq-1', sessionId: SESSION, method, waitS, ask: { kind: 'secret', for: asks } })
  })

  it('reads a clarify request as a batch, with the locks a reconnect lists, and no wait of its own', () => {
    const questions = [{ qid: 'q0', question: 'Which env?', choices: ['staging', 'prod'] }, { qid: 'q1', question: 'Regions?', choices: ['eu', 'us'], multi_select: true }, { qid: 'q2', question: 'Why?' }]
    expect(frame('clarify', { questions, answers: { q0: 'prod', q1: '["eu","us"]', q2: null } })).toMatchObject({
      kind: 'card', waitS: null,
      ask: {
        kind: 'questions',
        questions: [{ id: 'q0', text: 'Which env?', choices: ['staging', 'prod'], multi: false }, { id: 'q1', text: 'Regions?', choices: ['eu', 'us'], multi: true }, { id: 'q2', text: 'Why?', choices: [], multi: false }],
        answers: { q0: ['prod'], q1: ['eu', 'us'], q2: null }
      }
    })
  })

  it('reads a typed answer to a several-pick question as one line', () => {
    expect(frame('clarify', { questions: [{ qid: 'q0', question: 'Regions?', choices: ['eu'], multi_select: true }], answers: { q0: 'neither' } })).toMatchObject({ ask: { answers: { q0: ['neither'] } } })
  })

  it.each(['preview.read', 'preview.act', 'window.read', 'terminal.read', 'theme.apply', 'theme.pick', 'tour', 'setup_beat', 'approval', 'not.a.method'])('reads %s as a bridge: no card', method => {
    expect(frame(method, {})).toEqual({ kind: 'bridge', requestId: 'srq-1', sessionId: SESSION, method })
  })

  it('reads a card method whose params it cannot use, or that names no session, as unusable', () => {
    expect(frame('secret', { prompt: 'no variable' })).toEqual({ kind: 'unusable', requestId: 'srq-1', method: 'secret' })
    expect(frame('clarify', { questions: [] })).toEqual({ kind: 'unusable', requestId: 'srq-1', method: 'clarify' })
    expect(parseServerRequest({ id: 'srq-1', method: 'sudo', params: { session_id: '' } })).toEqual({ kind: 'unusable', requestId: 'srq-1', method: 'sudo' })
  })

  it.each([
    ['resolved', 'resolved'], ['timeout', 'timeout'], ['interrupted', 'interrupted'], ['shutdown', 'withdrawn'], ['session_closed', 'withdrawn'], ['the user closed the tab', 'withdrawn']
  ])('reads request.cancel with reason %s as %s', (reason, why) => {
    expect(parseEvent(envelope('request.cancel', { id: 'srq-1', method: 'sudo', reason }))).toMatchObject({ event: { type: 'request.cancelled', id: 'srq-1', why } })
  })

  it('reads connection.request as the card opening, with its wait and only a web link kept', () => {
    const payload = { ...CARD, timeout_seconds: 300, targets: [TARGET, { ...TARGET, name: 'notes', connect_url: 'file:///etc/passwd', state: 'not_connected' }] }
    expect(parseEvent(envelope('connection.request', payload))).toMatchObject({
      event: {
        type: 'connect', settled: null,
        card: {
          kind: 'card', requestId: 'op1', sessionId: SESSION, method: 'connection.request', waitS: 300,
          ask: { kind: 'connect', rev: 2, suggested: [], targets: [{ name: 'github', state: 'started', url: 'https://example.com/oauth', resolved: false }, { name: 'notes', state: 'not-connected', url: null }] }
        }
      }
    })
  })

  it.each([['all_resolved', 'done'], ['continue', 'done'], ['deadline', 'timeout'], ['interrupt', 'interrupted'], [null, 'withdrawn']])('reads a settled connection.update (%s) as the card closing: %s', (by, why) => {
    const payload = { ...CARD, owner: { type: 'session', session_id: SESSION }, settled: true, settled_by: by }
    expect(parseEvent(envelope('connection.update', payload))).toMatchObject({ event: { type: 'connect', settled: why, card: { requestId: 'op1' } } })
  })

  it('reads an unsettled connection.update as the card as it is now, and leaves out an operation of the account', () => {
    const update = { ...CARD, seq: 3, owner: { type: 'session', session_id: SESSION }, settled: false, target: 'github', from: 'pending', to: 'initiated' }
    expect(parseEvent(envelope('connection.update', update))).toMatchObject({ event: { type: 'connect', settled: null, card: { waitS: null, ask: { rev: 3 } } } })
    expect(parseEvent(envelope('connection.update', { ...update, owner: { type: 'account' } }))).toMatchObject({ event: null, skipped: 'unshown' })
  })

  it('lists the snapshot\'s open connector card with its open requests', () => {
    const { header } = fixture
    const snapshot = parseSnapshot({
      session_id: SESSION, stored_session_id: SESSION, messages: [], message_count: 0, running: true, authority_epoch: 1, replay_epoch: 'e', last_sequence: 4,
      subscription_id: 's', revision: 1, execution_generation: 1, pending: [], prompts: [], info: { desktop_protocol: 'hermes-gateway-v1' }, display_messages: header.stored as never,
      open_requests: [{ id: 'srq-9', method: 'theme.pick', params: { session_id: SESSION, picker: 'accent' } }],
      pending_connection: { ...CARD, timeout_seconds: 300 } as never
    })
    expect(snapshot.openRequests).toMatchObject([
      { kind: 'bridge', requestId: 'srq-9', method: 'theme.pick' },
      { kind: 'card', requestId: 'op1', method: 'connection.request', sessionId: SESSION, ask: { kind: 'connect', rev: 2 } }
    ])
  })
})

describe('group chats, parsed', () => {
  const room = (more: object = {}) => ({
    room_id: 'launch-plan', name: ' Launch plan ', authority_gateway_id: 'gw', authority_epoch: 1, revision: 1, created_at: 1, updated_at: 2, latest_seq: 0,
    members: [
      { member_id: 'default', profile: 'default', handle: 'ada', target: { kind: 'local', profile: 'default' } },
      { member_id: 'sam', profile: 'sam', handle: 'sam', display_name: 'Sam the fixer', target: { kind: 'local', profile: 'sam' } }
    ],
    ...more
  })

  it('reads a room as its id, its name and its seats in the order they answer', () => {
    expect(parseGroupList({ rooms: [room()], next_offset: null })).toEqual([{
      id: 'launch-plan', name: 'Launch plan', latestSeq: 0, epoch: 1,
      members: [{ id: 'default', bot: 'default', handle: 'ada', name: 'ada' }, { id: 'sam', bot: 'sam', handle: 'sam', name: 'Sam the fixer' }]
    }])
    expect(parseGroupMade({ room: room() })?.id).toBe('launch-plan')
  })

  it.each([
    ['an id Hermes would not mint', room({ room_id: 'has space' })],
    ['a blank name', room({ name: '  ' })],
    ['no roster', room({ members: undefined })],
    ['a seat with no handle, from before Hermes normalised rosters', room({ members: [{ member_id: 'default', profile: 'default' }] })],
    ['a seat that is not an object', room({ members: ['default'] })]
  ])('leaves out a room with %s and keeps the rest', (_, bad) => {
    expect(parseGroupList({ rooms: [bad, room({ room_id: 'other' })] }).map(group => group.id)).toEqual(['other'])
  })

  it('reads a list that is no list as no groups, and a create reply with no room as none', () => {
    expect(parseGroupList(null as never)).toEqual([])
    expect(parseGroupList({ rooms: 'none' } as never)).toEqual([])
    expect(parseGroupMade({} as never)).toBeNull()
  })

  it('reads who is answering from the driver, a tool as working, and nothing it cannot use', () => {
    const activity = [
      { member_id: 'sam', status: 'running', thread_id: 'main', progress_at: 99 }, { member_id: 'juno', status: 'running', tool: 'terminal' },
      { member_id: 'ada', status: 'queued' }, { member_id: 'mia', status: 'stopping' }, { member_id: 'kit', status: 'parked' }, { status: 'running' }
    ]
    expect(parseGroupState({ room: room(), change_events: true, driver_status: { member_activity: activity } as never })).toEqual({
      facts: expect.objectContaining({ id: 'launch-plan', latestSeq: 0, epoch: 1 }), pushes: true,
      answering: [
        { member: 'sam', doing: 'thinking', tool: null }, { member: 'juno', doing: 'working', tool: 'terminal' },
        { member: 'ada', doing: 'waiting', tool: null }, { member: 'mia', doing: 'stopping', tool: null }
      ]
    })
    expect(parseGroupState({ room: room() }), 'no driver, and a Hermes that does not push').toMatchObject({ answering: [], pushes: false })
    expect(parseGroupState({ room: room({ room_id: 'has space' }) })).toBeNull()
  })

  it('reads a log page as the lines the thread draws, the cursor past every line, and the authority epoch', () => {
    const turn = { member_id: 'sam', discussion_event_id: 'user:1' }
    const event = (seq: number, kind: string, payload: { readonly [key: string]: unknown }) => ({ room_id: 'launch-plan', seq, event_id: `e${seq}`, kind, actor: { kind: 'user', id: 'user' }, payload, created_at: 10 + seq })
    expect(parseGroupPage({
      cursor: 7, latest_seq: 9, has_more: true, authority: { gateway_id: 'gw', epoch: 2 },
      events: [
        event(1, 'message.user', { text: 'Ship it?', thread_id: 'main' }), event(2, 'message.member', { ...turn, text: 'Close.\u001b[0m' }), event(3, 'turn.settled', { ...turn, passed: false }),
        event(4, 'turn.failed', { ...turn, error: 'No model is set up.' }), event(5, 'turn.cancelled', { ...turn, reason: 'superseded_by_newer_user_event' }),
        event(6, 'turn.cancelled', { ...turn, reason: 'member turn cancelled' }), event(7, 'message.member', { text: 'no seat' })
      ]
    })).toEqual({
      cursor: 7, more: true, epoch: 2,
      events: [
        { kind: 'said', seq: 1, at: 11_000, id: 'e1', text: 'Ship it?' },
        { kind: 'reply', seq: 2, at: 12_000, member: 'sam', about: 'user:1', text: 'Close.' },
        { kind: 'silent', seq: 4, at: 14_000, member: 'sam', about: 'user:1', why: 'failed', detail: 'No model is set up.' },
        { kind: 'silent', seq: 5, at: 15_000, member: 'sam', about: 'user:1', why: 'superseded', detail: null },
        { kind: 'silent', seq: 6, at: 16_000, member: 'sam', about: 'user:1', why: 'stopped', detail: null }
      ]
    })
    expect(parseGroupPage({ events: [] } as never), 'no cursor').toBeNull()
  })

  it('routes groups.changed by the rooms it names, and every room when it names none', () => {
    expect(parseEvent({ type: 'groups.changed', payload: { room_ids: ['launch-plan', 'not an id'], broadcast_id: 'p:1' } })).toEqual({ scope: 'groups', rooms: ['launch-plan'] })
    expect(parseEvent({ type: 'groups.changed', payload: { broadcast_id: 'p:2' } })).toEqual({ scope: 'groups', rooms: 'all' })
  })

  it('reads what Hermes can do with groups, and offers every bot when it does not name the seatable ones', () => {
    const answer = { protocol_version: 1, driver: true, persistent_process: true, authority_gateway_id: 'gw', room_link: {} as never, features: [], methods: [], max_log_limit: 500 }
    expect(parseGroupSupport({ ...answer, seatable_profiles: ['default', 'sam'] })).toEqual({ is: 'able', driver: true, seatable: ['default', 'sam'] })
    expect(parseGroupSupport({ ...answer, driver: false })).toEqual({ is: 'able', driver: false, seatable: null })
    expect(parseGroupSupport({ ...answer, seatable_profiles: [1] as never })).toEqual({ is: 'able', driver: true, seatable: null })
  })
})

describe('parseJobs', () => {
  it('reads when each job last ran and whether that run failed', () => {
    expect(parseJobs({ jobs: [
      { job_id: 'digest', name: 'Morning digest', last_run_at: '2026-11-26T08:00:00', last_status: 'ok' },
      { job_id: 'sync', last_run_at: '2026-11-26T09:00:00', last_status: 'delivery_failed', last_error: 'Telegram refused' },
      { job_id: 'new', name: 'Weekly report', last_run_at: null, last_status: null }
    ] })).toEqual([
      { id: 'digest', name: 'Morning digest', ranAt: '2026-11-26T08:00:00', failed: false, error: null },
      { id: 'sync', name: 'sync', ranAt: '2026-11-26T09:00:00', failed: true, error: 'Telegram refused' },
      { id: 'new', name: 'Weekly report', ranAt: null, failed: false, error: null }
    ])
  })

  it('leaves out a row with no id, and reads a failed list as no list at all', () => {
    expect(parseJobs({ jobs: [{ name: 'Nameless' }, 'digest'] as never })).toEqual([])
    expect(parseJobs({ success: false, error: 'cron is off' })).toBeNull()
  })
})

describe('parseProcesses', () => {
  const ID = 'e8ceb5e238a0'
  const line = (kind: string, said: string, id = ID) => `__HERMES_${kind}_${id}__${said}__HERMES_${kind}_${id}__`
  const tailOf = (output_tail: string) => parseProcesses({ processes: [{ session_id: 'proc_1', command: 'sleep 45 && echo SLEEP-DONE', status: 'exited', output_tail }] })[0]?.tail

  it('leaves out the lines Hermes\'s shell wrapper prints around a command, with the newline it put before each', () => {
    expect(tailOf(`SLEEP-DONE\n\n${line('PIPE', '0')}\n\n${line('CWD', '/home/liam')}\n`)).toBe('SLEEP-DONE\n')
    expect(tailOf(`no newline\n${line('PIPE', '0 1')}\n\n${line('CWD', '/tmp/a dir ')}\n`)).toBe('no newline')
    expect(tailOf(`\n${line('CWDFB', '/home/liam')}\nran from home\n`)).toBe('ran from home\n')
  })

  it('keeps text that only looks like those lines, as the command printed it', () => {
    const kept = [
      `say ${line('CWD', '/tmp')}\n`,
      `__HERMES_PIPE_${ID}__\n`,
      `__HERMES_PIPE_${ID}__0__HERMES_CWD_${ID}__\n`,
      `${line('PIPE', '0', 'abcdefabcdef')}__HERMES_PIPE_${ID}__\n`,
      `${line('CWD', '/tmp', 'not-hex')}\n`
    ]
    expect(kept.map(tailOf)).toEqual(kept)
  })
})
