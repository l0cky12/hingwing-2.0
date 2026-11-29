import { describe, expect, it } from 'vitest'
import type { Upload } from '../src/actor'
import { offeredBy, type Admission } from '../src/domain/queue'
import type { SessionEvent } from '../src/domain/reduce'
import type { AdmissionId, AttachmentId, BusyMode, Generation, InputId, PromptId, QueuedAction, Session } from '../src/domain/session'
import type { SessionCommand } from '../src/session-commands'
import { settle } from '../src/testing/clock'
import { ID, refusal, stage, started } from './support/actor'

const ADMISSION = 'a1' as AdmissionId

const SHOT: Upload = { id: 'f1' as AttachmentId, name: 'error.png', kind: 'image', size: 3, mime: 'image/png', bytes: Uint8Array.from([1, 2, 3]) }
const STAGED_SHOT = { attached: true, path: '/h/cache/images/upload-1.png', mime: 'image/png' }
const UPLOADS = { hub: { uploads: { read: async (id: AttachmentId) => (id === SHOT.id ? SHOT : null) } } }
const row = (state: Admission['state'], admissionId = ADMISSION): Admission => ({ admissionId, inputId: `in-${admissionId}` as InputId, text: 'tidy the notes', state })
const asked: SessionEvent = { type: 'prompt.opened', id: 'p1' as PromptId, generation: 1 as Generation, ask: { kind: 'approval', command: 'rm -rf x', reason: null, choices: ['once', 'deny'] }, timeoutS: null }
const ack = (status: string, more: Record<string, unknown> = {}) => ({ status, text: 'x', execution_generation: 1, authority_epoch: 1, ...more })

const promptState = (session: Session) => (session.run.state === 'running' ? session.run.turn.items.find(item => item.kind === 'prompt')?.state : undefined)

describe('queued', () => {
  const act = (action: Exclude<QueuedAction, 'edit'>): SessionCommand => ({ do: 'queued', sessionId: ID, admissionId: ADMISSION, action })
  const edit: SessionCommand = { do: 'queued', sessionId: ID, admissionId: ADMISSION, action: 'edit', text: 'tidy the notes and the todo list' }
  const QUEUED = row({ s: 'queued', can: ['sendNow', 'edit'] })

  it.each([
    ['cancel', act('cancel'), 'prompt.cancel', { session_id: ID, admission_id: ADMISSION }],
    ['sendNow', act('sendNow'), 'prompt.steer_queued', { session_id: ID, admission_id: ADMISSION }]
  ] as const)('%s names the row, and leaves the queue to Hermes\'s next list', async (_, command, method, params) => {
    const { actor, command: run, list, sent, answer } = await stage()
    list(QUEUED)
    const done = run(command)
    expect(sent()).toEqual([[method, params]])
    await answer(method, { admission_id: ADMISSION, status: 'terminal' })
    expect(await done).toEqual({ ok: true, value: undefined })
    expect(actor.session.queue, 'only a list changes the queue').toHaveLength(1)
  })

  it('edit replaces the row with a new message, which waits in the outbox until Hermes lists it', async () => {
    const { actor, command, list, sent, answer } = await stage()
    list(QUEUED)
    const done = command(edit)
    expect(sent()).toEqual([['prompt.replace_queued', { session_id: ID, admission_id: ADMISSION, submission_id: 'id-1', text: 'tidy the notes and the todo list' }]])
    expect(actor.session.outbox).toEqual([{ inputId: 'id-1', text: 'tidy the notes and the todo list', attachments: [], replaces: ADMISSION, state: { s: 'sending' } }])
    await answer('prompt.replace_queued', { admission_id: 'a2', status: 'queued' })
    expect(await done).toEqual({ ok: true, value: undefined })
    list({ admissionId: 'a2' as AdmissionId, inputId: 'id-1' as InputId, text: 'tidy the notes and the todo list', state: QUEUED.state })
    expect(actor.session.outbox).toEqual([])
    expect(actor.session.queue).toMatchObject([{ admissionId: 'a2', from: 'here', text: 'tidy the notes and the todo list' }])
  })

  it('edit that Hermes refuses leaves the row as it was and nothing in the outbox', async () => {
    const { actor, command, list, answer } = await stage()
    list(QUEUED)
    const done = command(edit)
    await answer('prompt.replace_queued', refusal('admission_started'))
    expect(await done).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(actor.session.outbox).toEqual([])
    expect(actor.session.queue).toHaveLength(1)
  })

  describe('edit whose reply the socket lost', () => {
    const REPLACE = ['prompt.replace_queued', { session_id: ID, admission_id: ADMISSION, submission_id: 'id-1', text: 'tidy the notes and the todo list' }] as const
    const STILL_QUEUED = { pending: [{ admission_id: ADMISSION, input_id: `in-${ADMISSION}`, text: 'tidy the notes', status: 'queued', controls: ['steer', 'replace'] }] }
    const interrupted = async () => {
      const held = await stage()
      held.list(QUEUED)
      const done = held.command(edit)
      await held.redial(STILL_QUEUED)
      expect(await done).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
      return held
    }

    it('is sent again as the same replacement of the same row, never as a new message', async () => {
      const { actor, list, sent, answer } = await interrupted()
      expect(sent(), 'a submit here would queue the edit beside the message it replaces').toEqual([REPLACE])
      await answer('prompt.replace_queued', { admission_id: 'a2', status: 'queued' })
      list({ admissionId: 'a2' as AdmissionId, inputId: 'id-1' as InputId, text: 'tidy the notes and the todo list', state: QUEUED.state })
      expect(actor.session.outbox).toEqual([])
      expect(actor.session.queue).toMatchObject([{ admissionId: 'a2', from: 'here', text: 'tidy the notes and the todo list' }])
    })

    it.each([
      ['the edit already ran, which no list will name', { admission_id: 'a2', status: 'terminal' }],
      ['the row started before the edit reached Hermes', refusal('admission_started')]
    ])('leaves the outbox when Hermes answers that %s', async (_, reply) => {
      const { actor, sent, answer } = await interrupted()
      await answer('prompt.replace_queued', reply)
      expect(actor.session.outbox).toEqual([])
      expect(sent()).toEqual([])
    })
  })

  it('release answers for a lost row with the generation that row ran as', async () => {
    const { command, list, sent, answer } = await stage()
    list(row({ s: 'lost', generation: 7 as Generation }))
    const done = command(act('release'))
    expect(sent()).toEqual([['prompt.resolve_unknown', { session_id: ID, admission_id: ADMISSION, execution_generation: 7 }]])
    await answer('prompt.resolve_unknown', { admission_id: ADMISSION, status: 'terminal' })
    expect(await done).toEqual({ ok: true, value: undefined })
  })

  it.each<[string, Admission['state'], SessionCommand]>([
    ['cancel of a row on its way into the turn', { s: 'steering' }, act('cancel')],
    ['send-now of a row on its way into the turn', { s: 'steering' }, act('sendNow')],
    ['send-now of a row Hermes offers none for', { s: 'queued', can: ['edit'] }, act('sendNow')],
    ['edit of a row Hermes offers none for', { s: 'queued', can: [] }, edit],
    ['release of a row that is not lost', { s: 'queued', can: ['sendNow', 'edit'] }, act('release')],
    ['cancel of a lost row', { s: 'lost', generation: 7 as Generation }, act('cancel')]
  ])('refuses %s, and sends nothing', async (_, state, command) => {
    const { actor, command: run, list, sent } = await stage()
    list(row(state))
    expect(await run(command)).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes doesn't offer that for this message." } })
    expect(sent()).toEqual([])
    expect(actor.session.outbox).toEqual([])
  })

  it('offers only cancel for this client\'s message with attachments, whose row Hermes lists with no steer or replace', async () => {
    const { actor, command, list, sent, answer } = await stage(UPLOADS)
    const done = command({ do: 'send', sessionId: ID, text: 'what is this', attachments: [SHOT.id] })
    await settle()
    await answer('image.attach_bytes', STAGED_SHOT)
    await answer('prompt.submit', { admission_id: ADMISSION, status: 'queued' })
    await done
    // Hermes serves the queued controls only for a payload of text alone (gateway/session_queued_controls.py:51-60).
    list({ admissionId: ADMISSION, inputId: 'id-1' as InputId, text: 'what is this', state: { s: 'queued', can: [] } })
    const [queued] = actor.session.queue
    expect(queued).toMatchObject({ from: 'here', attachments: [{ id: SHOT.id, name: 'error.png', kind: 'image', size: 3 }] })
    expect(offeredBy(queued!.state)).toEqual(['cancel'])
    for (const offered of [act('sendNow'), edit]) {
      expect(await command(offered)).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes doesn't offer that for this message." } })
    }
    expect(sent()).toEqual([])
  })

  it('refuses a row that is no longer listed, and sends nothing', async () => {
    const { command, sent } = await stage()
    expect(await command(act('cancel'))).toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(sent()).toEqual([])
  })
})

describe('send while a turn runs', () => {
  const sending = async (busy: BusyMode) => {
    const held = await stage()
    held.event(started)
    held.tune(busy)
    return { ...held, done: held.command({ do: 'send', sessionId: ID, text: 'use the staging db' }) }
  }

  it('queues it as a new message while the busy mode is queue', async () => {
    const { sent } = await sending('queue')
    await settle()
    expect(sent()).toEqual([['prompt.submit', { session_id: ID, text: 'use the staging db', input_id: 'id-1' }]])
  })

  it.each([['steer', 'session.steer', 'queued'], ['interrupt', 'session.redirect', 'redirected']] as const)(
    'hands it to the turn in %s mode, and files it in the turn once Hermes took it', async (busy, method, status) => {
      const { actor, done, sent, answer, items } = await sending(busy)
      await settle()
      expect(sent()).toEqual([[method, { session_id: ID, text: 'use the staging db', execution_generation: 1 }]])
      expect(items()).toEqual([])
      await answer(method, ack(status))
      expect(await done).toEqual({ ok: true, value: null })
      expect(items()).toEqual([{ kind: 'steer', text: 'use the staging db', by: busy === 'steer' ? 'steer' : 'redirect' }])
      expect(actor.session.outbox).toEqual([])
    })

  it.each([['steer', 'session.steer', 'queued'], ['interrupt', 'session.redirect', 'redirected']] as const)(
    'hands one message to the turn as %s when picked for it, and leaves the chat in queue mode', async (busy, method, status) => {
      const { actor, event, tune, command, sent, answer, items } = await stage()
      event(started)
      tune('queue')
      const done = command({ do: 'send', sessionId: ID, text: 'skip the tag', busy })
      await settle()
      expect(sent()).toEqual([[method, { session_id: ID, text: 'skip the tag', execution_generation: 1 }]])
      await answer(method, ack(status))
      expect(await done).toEqual({ ok: true, value: null })
      expect(items()).toEqual([{ kind: 'steer', text: 'skip the tag', by: busy === 'steer' ? 'steer' : 'redirect' }])
      expect(actor.session.tuning.busy).toBe('queue')
      void command({ do: 'send', sessionId: ID, text: 'then tag it' })
      await settle()
      expect(sent(), 'the next message goes as the chat says').toEqual([['prompt.submit', { session_id: ID, text: 'then tag it', input_id: 'id-1' }]])
    })

  it.each([['queue', 'prompt.submit'], ['steer', 'session.steer'], ['interrupt', 'session.redirect']] as const)(
    'sends the next message as the chat\'s mode once a tune sets it to %s, as Settings and /busy do', async (to, method) => {
      const { actor, event, command, sent, answer } = await stage()
      event(started)
      const tuned = command({ do: 'tune', sessionId: ID, set: 'busy', to })
      await settle()
      expect(sent()).toEqual([['config.set', { session_id: ID, key: 'busy', value: to }]])
      await answer('config.set', { key: 'busy', value: to, scope: 'session' })
      expect(await tuned).toEqual({ ok: true, value: undefined })
      expect(actor.session.tuning.busy).toBe(to)
      void command({ do: 'send', sessionId: ID, text: 'use the staging db' })
      await settle()
      expect(sent()).toMatchObject([[method, { session_id: ID, text: 'use the staging db' }]])
    })

  it.each<BusyMode>(['steer', 'interrupt'])('queues a message with attachments whole in %s mode, and hands nothing to the turn', async busy => {
    const { event, tune, command, sent, answer, items } = await stage(UPLOADS)
    event(started)
    tune(busy)
    const done = command({ do: 'send', sessionId: ID, text: 'what is this', attachments: [SHOT.id] })
    await settle()
    await answer('image.attach_bytes', STAGED_SHOT)
    expect(sent()).toEqual([['prompt.submit', { session_id: ID, text: 'what is this', input_id: 'id-1', attachments: [{ path: STAGED_SHOT.path, mime: 'image/png' }] }]])
    await answer('prompt.submit', { admission_id: 'a9', status: 'queued' })
    expect(await done).toEqual({ ok: true, value: null })
    expect(items()).toEqual([])
  })

  it('submits it as the next message when no agent saw the steer', async () => {
    const { actor, done, sent, answer, items } = await sending('steer')
    await settle()
    await answer('session.steer', ack('rejected', { delivered: false }))
    expect(sent()).toEqual([['prompt.submit', { session_id: ID, text: 'use the staging db', input_id: 'id-1' }]])
    await answer('prompt.submit', { admission_id: 'a9', status: 'queued' })
    expect(await done).toEqual({ ok: true, value: null })
    expect(items()).toEqual([])
    expect(actor.session.outbox).toMatchObject([{ text: 'use the staging db', state: { s: 'sending' } }])
  })

  it('submits it when the turn it was meant for has ended', async () => {
    const { done, sent, answer } = await sending('steer')
    await settle()
    await answer('session.steer', refusal('stale_generation'))
    expect(sent().map(([method]) => method)).toEqual(['prompt.submit'])
    await answer('prompt.submit', { admission_id: 'a9', status: 'queued' })
    expect(await done).toEqual({ ok: true, value: null })
  })

  it('refuses, and never sends it again, when Hermes rejects a steer it may have read', async () => {
    const { actor, done, sent, answer, items } = await sending('steer')
    await settle()
    await answer('session.steer', ack('rejected'))
    expect(await done).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes didn't confirm it took that. It may have read it, so Highwing hasn't sent it again." } })
    expect(sent()).toEqual([])
    expect(items()).toEqual([])
    expect(actor.session.outbox).toEqual([])
  })

  it.each([['steer', 'session.steer'], ['interrupt', 'session.redirect']] as const)(
    'says Hermes may have read it, and keeps nothing to send again, when the socket drops before Hermes answers in %s mode', async (busy, method) => {
      const { actor, done, sent, drop } = await sending(busy)
      await settle()
      expect(sent()).toEqual([[method, { session_id: ID, text: 'use the staging db', execution_generation: 1 }]])
      drop()
      expect(await done).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes didn't confirm it took that. It may have read it, so Highwing hasn't sent it again." } })
      expect(actor.session.outbox).toEqual([])
    })

  it('answers Hermes\'s own refusal of a steer, and sends nothing more', async () => {
    const { done, sent, answer } = await sending('steer')
    await settle()
    await answer('session.steer', refusal('unsupported_control'))
    expect(await done).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(sent()).toEqual([])
  })
})

describe('deny and tell', () => {
  const deny = (tell = 'use trash-put instead'): SessionCommand => ({ do: 'answer', sessionId: ID, promptId: 'p1' as PromptId, reply: { kind: 'deny', tell } })
  const denying = async () => {
    const held = await stage()
    held.event(started)
    held.event(asked)
    return { ...held, done: held.command(deny()) }
  }
  const STEER = ['session.steer', { session_id: ID, text: 'use trash-put instead', execution_generation: 1 }] as const
  const DENY = ['approval.respond', { session_id: ID, execution_generation: 1, prompt_id: 'p1', choice: 'deny' }] as const

  it('steers the words into the held turn first, then denies', async () => {
    const { actor, done, sent, answer, items } = await denying()
    expect(sent()).toEqual([STEER])
    expect(promptState(actor.session)).toEqual({ s: 'sending', reply: { kind: 'deny', tell: 'use trash-put instead' } })
    await answer('session.steer', ack('queued'))
    expect(sent()).toEqual([DENY])
    await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
    expect(await done).toEqual({ ok: true, value: 'turn' })
    expect(items().map(item => item.kind)).toEqual(['prompt', 'steer'])
    expect(promptState(actor.session)).toEqual({ s: 'answered', reply: { kind: 'deny', tell: 'use trash-put instead' } })
  })

  it('denies, then sends the words as the next message, when the turn could not take them', async () => {
    const { done, sent, answer, items } = await denying()
    await answer('session.steer', ack('rejected', { delivered: false }))
    expect(sent(), 'the denial goes before the message').toEqual([DENY])
    await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
    expect(sent()).toEqual([['prompt.submit', { session_id: ID, text: 'use trash-put instead', input_id: 'id-1' }]])
    await answer('prompt.submit', { admission_id: 'a9', status: 'queued' })
    expect(await done).toEqual({ ok: true, value: 'next' })
    expect(items().map(item => item.kind)).toEqual(['prompt'])
  })

  describe('whose words the turn could not take, and Hermes then gets no next message', () => {
    const unread = async () => {
      const held = await denying()
      await held.answer('session.steer', ack('rejected', { delivered: false }))
      return held
    }

    it('answers Hermes\'s refusal of that message, and keeps the words in the outbox as failed', async () => {
      const { actor, done, answer } = await unread()
      await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
      await answer('prompt.submit', refusal('runtime_draining'))
      expect(await done).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes is restarting. Try again in a moment.' } })
      expect(actor.session.outbox).toEqual([{ inputId: 'id-1', text: 'use trash-put instead', attachments: [], state: { s: 'failed', message: 'Hermes is restarting. Try again in a moment.' } }])
      expect(promptState(actor.session), 'the denial stands').toMatchObject({ s: 'answered' })
    })

    it('answers that the chat is not connected when the socket drops after the denial, and keeps the words as failed', async () => {
      const { actor, done, calls, drop, sent } = await unread()
      calls.find(call => call.method === 'approval.respond')?.resolve({ status: 'resolved', prompt_id: 'p1' })
      drop()
      expect(await done).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing isn't connected to this chat right now." } })
      expect(actor.session.outbox).toEqual([{ inputId: 'id-1', text: 'use trash-put instead', attachments: [], state: { s: 'failed', message: "Highwing isn't connected to this chat right now." } }])
      expect(promptState(actor.session), 'the denial stands').toMatchObject({ s: 'answered' })
      expect(sent()).toEqual([])
    })
  })

  it('denies and says it is unsure when Hermes rejects words it may have read', async () => {
    const { done, sent, answer } = await denying()
    await answer('session.steer', ack('rejected'))
    await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
    expect(await done).toEqual({ ok: true, value: 'unsure' })
    expect(sent()).toEqual([])
  })

  it('puts the card back when the steer is refused, and denies nothing', async () => {
    const { actor, done, sent, answer } = await denying()
    await answer('session.steer', refusal('unsupported_control'))
    expect(await done).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(sent()).toEqual([])
    expect(promptState(actor.session)).toMatchObject({ s: 'waiting' })
  })

  describe('tried again after the socket dropped', () => {
    const STILL_ASKING = { running: true, execution_generation: 1, prompts: [{ kind: 'approval', prompt_id: 'p1', execution_generation: 1, command: 'rm -rf x', description: '', choices: ['once', 'deny'] }] }
    const steers = (items: ReturnType<Awaited<ReturnType<typeof stage>>['items']>) => items.filter(item => item.kind === 'steer')

    it.each([
      ['the turn took', ack('queued'), 'kept', 'turn'],
      ['the turn took, in a chat read again whole', ack('queued'), 'lost', 'turn'],
      ['Hermes may have read', ack('rejected'), 'kept', 'unsure']
    ] as const)('only denies, and never sends again the words %s', async (_, verdict, replay, told) => {
      const { actor, done, command, sent, answer, redial } = await denying()
      await answer('session.steer', verdict)
      await redial(STILL_ASKING, replay)
      expect(await done, 'the denial got no answer').toMatchObject({ ok: false, refusal: { kind: 'offline' } })
      expect(promptState(actor.session)).toMatchObject({ s: 'waiting' })
      const again = command(deny())
      await settle()
      expect(sent(), 'the words are not steered twice').toEqual([DENY])
      await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
      expect(await again).toEqual({ ok: true, value: told })
    })

    it('only denies, and says it is unsure, when the socket dropped before Hermes said what it did with the words', async () => {
      const { done, command, sent, answer, redial, items } = await denying()
      await redial(STILL_ASKING)
      expect(await done).toMatchObject({ ok: false, refusal: { kind: 'offline' } })
      const again = command(deny())
      await settle()
      expect(sent()).toEqual([DENY])
      await answer('approval.respond', { status: 'resolved', prompt_id: 'p1' })
      expect(await again).toEqual({ ok: true, value: 'unsure' })
      expect(steers(items())).toEqual([])
    })

    it('never steers twice any words an earlier try handed over, though other words came between', async () => {
      const { command, sent, answer, redial } = await denying()
      await answer('session.steer', ack('queued'))
      await redial(STILL_ASKING)
      void command(deny('move it to the trash'))
      await settle()
      await answer('session.steer', ack('queued'))
      await redial(STILL_ASKING)
      void command(deny())
      await settle()
      expect(sent(), 'only the denial: these words went on the first try').toEqual([DENY])
    })

    it.each(['constructor', 'toString', '__proto__'])('steers words that match an object property name, %s, as new words', async words => {
      const { command, sent, answer, redial } = await denying()
      await answer('session.steer', ack('queued'))
      await redial(STILL_ASKING)
      void command(deny(words))
      await settle()
      expect(sent()).toEqual([['session.steer', { session_id: ID, text: words, execution_generation: 1 }]])
    })

    it('steers again words that no agent saw, and words the first try did not carry', async () => {
      const unseen = await denying()
      await unseen.answer('session.steer', ack('rejected', { delivered: false }))
      await unseen.redial(STILL_ASKING)
      void unseen.command(deny())
      await settle()
      expect(unseen.sent()).toEqual([STEER])

      const reworded = await denying()
      await reworded.answer('session.steer', ack('queued'))
      await reworded.redial(STILL_ASKING)
      void reworded.command(deny('move it to the trash'))
      await settle()
      expect(reworded.sent()).toEqual([['session.steer', { session_id: ID, text: 'move it to the trash', execution_generation: 1 }]])
    })
  })

  it('refuses words for a clarify question and blank words, with no call', async () => {
    const held = await stage()
    held.event(started)
    held.event(asked)
    expect(await held.command({ do: 'answer', sessionId: ID, promptId: 'p1' as PromptId, reply: { kind: 'deny', tell: '  ' } })).toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(held.sent()).toEqual([])
  })
})

describe('the busy mode', () => {
  it('is read with the reasoning switch once the chat is live and watched', async () => {
    const { actor, sent, answer } = await stage({ watched: true })
    expect(sent()).toEqual([
      ['config.get', { session_id: ID, key: 'show_reasoning' }], ['config.get', { session_id: ID, key: 'busy' }], ['config.get', { session_id: ID, key: 'approval_mode' }]
    ])
    await answer('config.get', { key: 'show_reasoning', value: '0', scope: 'session' })
    await answer('config.get', { key: 'busy', value: 'steer', scope: 'session' })
    await answer('config.get', { value: 'smart' })
    expect(actor.session.tuning).toEqual({ reasoning: false, busy: 'steer', effort: null, fast: null, yolo: null, approvals: 'smart' })
  })

  it('stays unknown on a Hermes that refuses the read, so a message sent during a turn queues', async () => {
    const { actor, answer, event, command, sent } = await stage({ watched: true })
    await answer('config.get', { key: 'show_reasoning', value: '1', scope: 'session' })
    await answer('config.get', refusal('invalid_params'))
    await answer('config.get', refusal('invalid_params'))
    expect(actor.session.tuning).toEqual({ reasoning: true, busy: null, effort: null, fast: null, yolo: null, approvals: null })
    event(started)
    void command({ do: 'send', sessionId: ID, text: 'hello' })
    await settle()
    expect(sent().map(([method]) => method)).toEqual(['prompt.submit'])
  })

  it('is set for every client of the chat, and takes the value Hermes answers', async () => {
    const { actor, command, sent, answer } = await stage()
    const set = command({ do: 'tune', sessionId: ID, set: 'busy', to: 'interrupt' })
    expect(sent()).toEqual([['config.set', { session_id: ID, key: 'busy', value: 'interrupt' }]])
    await answer('config.set', { key: 'busy', value: 'interrupt', scope: 'session' })
    expect(await set).toEqual({ ok: true, value: undefined })
    expect(actor.session.tuning.busy).toBe('interrupt')
  })
})

describe('the bot\'s approval mode', () => {
  const smart = async () => {
    const staged = await stage({ watched: true })
    await staged.answer('config.get', refusal('invalid_params'))
    await staged.answer('config.get', refusal('invalid_params'))
    await staged.answer('config.get', { value: 'smart' })
    return staged
  }

  it('changes only when Hermes answers, and to the mode Hermes names', async () => {
    const { actor, command, sent, answer } = await smart()
    const set = command({ do: 'tune', sessionId: ID, set: 'approvals', to: 'off' })
    expect(sent()).toEqual([['config.set', { session_id: ID, key: 'approval_mode', value: 'off' }]])
    expect(actor.session.tuning.approvals).toBe('smart')
    await answer('config.set', { key: 'approvals.mode', value: 'manual' })
    expect(await set).toEqual({ ok: true, value: undefined })
    expect(actor.session.tuning.approvals).toBe('manual')
  })

  it('keeps the mode Hermes last said when its answer names none', async () => {
    const { actor, command, answer } = await smart()
    const set = command({ do: 'tune', sessionId: ID, set: 'approvals', to: 'off' })
    await answer('config.set', { key: 'approvals.mode' })
    expect(await set).toEqual({ ok: true, value: undefined })
    expect(actor.session.tuning.approvals).toBe('smart')
  })
})
