import type { Feed, Hermes } from '@highwing/hermes'
import type { Command, GroupId, Job, JobId, OpenChat, Outcome, Session, SessionId, SettledTurn } from '@highwing/hermes/domain'
import { loadFixture, play } from '@highwing/hermes/testing'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DUE, OFF, type Intro } from '../src/intro'
import { NOTICE_KINDS, type NoticeKind, type Notices, type Setup, type Sounds, type Toast } from '../src/ipc-contract'
import type { ConnectionOwner } from '../src/main/connection'
import { live } from './support/live'
import { asksOf, creditsOf, jobNotices, noticeOf, notify, processNotice, routeOf, testNotice, toastShelf, type Notice } from '../src/main/notify'

const fixture = loadFixture('fixtures/errand.jsonl')
const STORY = fixture.header.sessionId as SessionId
const OTHER = 'other-chat' as SessionId

let moments: readonly Session[] = []
let running: Session
let ended: Session
let asking: Session

beforeAll(async () => {
  const sessions: Session[] = []
  for await (const { session } of play(fixture)) sessions.push(session)
  moments = sessions
  const at = sessions.findIndex((session, index) => index > 0 && session.run.state === 'idle' && sessions[index - 1]!.run.state === 'running')
  running = sessions[at - 1]!
  ended = sessions[at]!
  asking = sessions.find(session => asksOf(session).length > 0)!
})

const endingAs = (outcome: Outcome): Session => {
  const last = ended.history.at(-1)!
  return { ...ended, history: [...ended.history.slice(0, -1), { ...last, outcome } as SettledTurn] }
}

const clarifyingOf = (session: Session): Session => {
  if (session.run.state !== 'running') throw new Error('the approval is asked in a running turn')
  const items = session.run.turn.items.map(item => (item.kind === 'prompt' ? { ...item, ask: { kind: 'clarify' as const, question: 'Which folder?', choices: [], multi: false } } : item))
  return { ...session, run: { ...session.run, turn: { ...session.run.turn, items } } }
}
let clarifying: Session
beforeAll(() => {
  clarifying = clarifyingOf(asking)
})

const processEnded = (session: Session, count: number, text = 'Background Process Finished: npm test'): Session => ({ ...session, processEnds: { count, last: { text, at: 1_000 + count } } })

const credit = (key: string, seenAt: number | null, state: 'shown' | 'cleared' = 'shown') =>
  ({ kind: 'status', what: 'notice', key, level: 'warn', text: '✕ Credit access paused · run /topup to top up', detail: null, ttlMs: null, seenAt, state }) as const

describe('noticeOf', () => {
  it('says Hermes finished, with the start of the reply, once over the whole errand', () => {
    const notices = moments.slice(1).flatMap((after, index) => noticeOf(moments[index]!, after) ?? [])
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ kind: 'reply', key: `${STORY} ${ended.history.at(-1)!.id}`, opens: STORY, title: 'Hermes finished' })
    expect(notices[0]!.body).toMatch(/^Done\. I created/)
    expect(notices[0]!.body.length).toBeLessThanOrEqual(140)
  })

  it('says Message complete when the turn ends with no reply after its last step', () => {
    const last = ended.history.at(-1)!
    const silent: Session = { ...ended, history: [...ended.history.slice(0, -1), { ...last, items: last.items.filter(item => item.kind !== 'text') }] }
    expect(noticeOf(running, silent)).toMatchObject({ title: 'Hermes finished', body: 'Message complete.' })
  })

  it('says the turn failed in the words the thread shows', () => {
    const failed = (code: string | null) => endingAs({ kind: 'failed', message: 'HTTP 401 from provider', code, retryable: false })
    expect(noticeOf(running, failed('auth_permanent'))).toMatchObject({
      kind: 'failed', title: 'Turn failed', body: "Hermes couldn't sign in to its model provider. Check the provider's key or sign-in in Hermes."
    })
    expect(noticeOf(running, failed(null))).toMatchObject({ title: 'Turn failed', body: 'HTTP 401 from provider' })
  })

  it('says Hermes finished for a stopped turn, as Hermes Desktop does', () => {
    expect(noticeOf(running, endingAs({ kind: 'stopped' }))).toMatchObject({ title: 'Hermes finished' })
  })

  it('reads a reply to a message the user typed as a reply, whatever the message says', () => {
    const last = ended.history.at(-1)!
    const typed: Session = { ...ended, history: [...ended.history.slice(0, -1), { ...last, request: { text: 'Background Process Finished: npm test', inputId: null, rowId: null, attachments: [] } } as SettledTurn] }
    expect(noticeOf(running, typed)).toMatchObject({ kind: 'reply', title: 'Hermes finished' })
  })

  it('stays quiet for a turn that ended while Highwing was away', () => {
    expect(noticeOf(running, endingAs({ kind: 'lost' }))).toBeNull()
  })

  it.each(['catching-up', 'rebuilding', 'offline', 'opening'] as const)('stays quiet for an end heard while %s', state => {
    expect(noticeOf({ ...running, sync: { state } }, ended)).toBeNull()
  })

  it('stays quiet for history loaded at open', () => {
    expect(noticeOf({ ...ended, sync: { state: 'opening' }, history: [] }, ended)).toBeNull()
    expect(noticeOf(ended, ended)).toBeNull()
  })
})

function changing<T>(initial: T): Feed<T> & { set(next: T): void } {
  let value = initial
  const listeners = new Set<(value: T) => void>()
  return {
    get: () => value,
    subscribe: listener => (listeners.add(listener), () => void listeners.delete(listener)),
    set: next => {
      value = next
      for (const listener of [...listeners]) listener(next)
    }
  }
}

const showing = (sessionId: SessionId | null): OpenChat => ({ shown: sessionId === null ? null : { kind: 'chat', bot: null, sessionId }, opening: null, missing: null })

function stubHermes(shown: SessionId | null = STORY) {
  const open = changing(showing(shown))
  const jobs = changing<readonly Job[] | null>(null)
  const listeners = new Set<(session: Session, previous: Session) => void>()
  const held = new Map<SessionId, Session>()
  const hermes = {
    open,
    jobs,
    changes: (listener: (session: Session, previous: Session) => void) => (listeners.add(listener), () => void listeners.delete(listener))
  } as unknown as Hermes
  const publish = (session: Session) => {
    const previous = held.get(session.id) ?? session
    held.set(session.id, session)
    for (const listener of [...listeners]) listener(session, previous)
  }
  return { hermes, open, jobs, publish }
}

const ON: Notices = { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }
const LOUD: Sounds = { muted: false, cue: 'chime' }

function observe(hermes: Hermes, focused = false, notices: Notices = ON, at: Intro = OFF, sounds: Sounds = LOUD) {
  const shown: { notice: Notice; click: () => void }[] = []
  const toasts: Pick<Toast, 'title' | 'body' | 'opens'>[] = []
  const cues: string[] = []
  const raise = vi.fn()
  const setup = changing<Setup>({ at: 'pinned' })
  const intro = changing(at)
  const ran: Command[] = []
  let covered = false
  const owner = { setup, hermes: hermes as Hermes | null, run: (async (command: Command) => (ran.push(command), { ok: true, value: undefined })) as ConnectionOwner['run'] }
  const stop = notify(owner, intro, {
    notifier: { show: (notice, click) => shown.push({ notice, click }) },
    toasts: { add: toast => void toasts.push(toast), clear: () => void toasts.splice(0) },
    focused: () => focused, chatCovered: () => covered, raise, notices: () => notices, sounds: () => sounds, cue: cue => void cues.push(cue)
  })
  return { shown, toasts, cues, raise, stop, owner, setup, ran, cover: (next: boolean) => { covered = next } }
}

const titles = (shown: readonly { notice: Notice }[]) => shown.map(({ notice }) => notice.title)

const job = (ranAt: string | null, failed = false): Job => ({ id: 'digest' as JobId, name: 'Morning digest', ranAt, failed, error: failed ? 'Model timed out' : null })

describe('asksOf', () => {
  it('names the approval the running turn waits on', () => {
    expect(asksOf(asking)).toEqual([expect.objectContaining({ kind: 'approval', opens: STORY, title: 'Approval needed' })])
  })

  it('names a question the running turn waits on as input', () => {
    expect(asksOf(clarifying)).toEqual([expect.objectContaining({ kind: 'input', opens: STORY, title: 'Input needed', body: 'Which folder?' })])
  })

  it('is empty once the turn has settled', () => {
    expect(asksOf(ended)).toEqual([])
  })
})

describe('jobNotices', () => {
  it('counts runs from the first list, so a job that ran before Highwing listed it says nothing', () => {
    expect(jobNotices(null, [job('2026-11-26T08:00:00')])).toEqual([])
  })

  it('says a job finished once for each new run, and opens no chat', () => {
    expect(jobNotices([job(null)], [job('2026-11-26T08:00:00')])).toEqual([
      { kind: 'job', key: 'digest 2026-11-26T08:00:00', opens: null, title: 'Scheduled job finished', body: 'Morning digest' }
    ])
    expect(jobNotices([job('2026-11-26T08:00:00')], [job('2026-11-26T08:00:00')])).toEqual([])
  })

  it('says a job failed, with what went wrong', () => {
    expect(jobNotices([job(null)], [job('2026-11-26T08:00:00', true)])).toMatchObject([{ title: 'Scheduled job failed', body: 'Morning digest: Model timed out' }])
  })

  it('says a job new since the last list ran', () => {
    expect(jobNotices([], [job('2026-11-26T08:00:00')])).toHaveLength(1)
  })
})

describe('notify', () => {
  it('notifies once when the shown chat ends a turn while no window has focus', () => {
    const stub = stubHermes()
    const { shown } = observe(stub.hermes)
    stub.publish(running)
    stub.publish(ended)
    expect(titles(shown)).toEqual(['Hermes finished'])
  })

  it('stays quiet for the shown chat while a window has focus', () => {
    const stub = stubHermes()
    const { shown } = observe(stub.hermes, true)
    stub.publish(running)
    stub.publish(ended)
    expect(shown).toEqual([])
  })

  it('toasts the shown chat while Settings covers it in a focused window', () => {
    const stub = stubHermes()
    const { shown, toasts, setup } = observe(stub.hermes, true)
    setup.set({ at: 'form', live: live({ kind: 'local' }, 1), notice: null })
    stub.publish(asking)
    stub.publish(ended)
    expect(toasts.map(toast => toast.title)).toEqual(['Approval needed', 'Hermes finished'])
    expect(shown).toEqual([])
  })

  it('toasts the shown chat while a view the window draws covers it, and goes quiet once it is drawn again', () => {
    const stub = stubHermes()
    const { shown, toasts, cover } = observe(stub.hermes, true)
    cover(true)
    stub.publish(asking)
    expect(toasts.map(toast => toast.title)).toEqual(['Approval needed'])
    cover(false)
    stub.publish(ended)
    expect(toasts.map(toast => toast.title)).toEqual(['Approval needed'])
    expect(shown).toEqual([])
  })

  it('toasts a turn ending in a chat that is not shown while a window has focus, and alerts the desktop for none', () => {
    const stub = stubHermes(OTHER)
    const { shown, toasts } = observe(stub.hermes, true)
    stub.publish(running)
    stub.publish(ended)
    expect(toasts).toEqual([{ kind: 'reply', key: `${STORY} ${ended.history.at(-1)!.id}`, opens: STORY, title: 'Hermes finished', body: expect.stringMatching(/^Done\./) }])
    expect(shown).toEqual([])
  })

  it('alerts the desktop for a turn ending in a chat that is not shown while no window has focus, and toasts none', () => {
    const stub = stubHermes(OTHER)
    const { shown, toasts } = observe(stub.hermes, false)
    stub.publish(running)
    stub.publish(ended)
    expect(shown.map(({ notice }) => notice.opens)).toEqual([STORY])
    expect(toasts).toEqual([])
  })

  it('shows nothing for a chat that is not shown while a window has focus and toasts are off', () => {
    const stub = stubHermes(OTHER)
    const { shown, toasts } = observe(stub.hermes, true, { ...ON, toasts: false })
    stub.publish(running)
    stub.publish(ended)
    expect([shown, toasts]).toEqual([[], []])
  })

  it('toasts a turn ending in a chat a group chat covers, since that chat is not on screen', () => {
    const stub = stubHermes()
    const { toasts } = observe(stub.hermes, true)
    stub.open.set({ shown: { kind: 'group', group: 'launch-plan' as GroupId, over: null }, opening: null, missing: null })
    stub.publish(running)
    stub.publish(ended)
    expect(toasts.map(toast => toast.title)).toEqual(['Hermes finished'])
  })

  it('notifies once for a turn id it already told about', () => {
    const stub = stubHermes()
    const { shown } = observe(stub.hermes)
    stub.publish(running)
    stub.publish(ended)
    stub.publish(running)
    stub.publish(ended)
    expect(shown).toHaveLength(1)
  })

  it('notifies an approval in a chat that is not on screen once, however often the chat changes', () => {
    const stub = stubHermes(OTHER)
    const { shown } = observe(stub.hermes)
    stub.publish(asking)
    stub.publish({ ...asking })
    stub.publish({ ...asking })
    expect(titles(shown)).toEqual(['Approval needed'])
  })

  it('never notifies an approval first seen on screen, even after the user looks away', () => {
    const stub = stubHermes()
    const { shown, toasts } = observe(stub.hermes, true)
    stub.publish(asking)
    stub.open.set(showing(OTHER))
    stub.publish({ ...asking })
    expect([shown, toasts]).toEqual([[], []])
  })

  it.each([
    ['approval', 'Approval needed', () => asking], ['input', 'Input needed', () => clarifying], ['reply', 'Hermes finished', () => ended],
    ['failed', 'Turn failed', () => endingAs({ kind: 'failed', message: 'HTTP 500', code: null, retryable: true })], ['process', 'Background task finished', () => processEnded(running, 1)]
  ] as const)('shows one %s alert while its switch is on, and none while it is off', (kind, title, after) => {
    for (const on of [true, false]) {
      const stub = stubHermes(OTHER)
      const { shown } = observe(stub.hermes, false, { ...ON, [kind]: on })
      stub.publish(running)
      stub.publish(after())
      expect(titles(shown), `${kind} ${on ? 'on' : 'off'}`).toEqual(on ? [title] : [])
    }
  })

  it('shows no alert of any kind while notifications are off, and a toast still shows while the window has focus', () => {
    const stub = stubHermes(OTHER)
    const { shown } = observe(stub.hermes, false, { ...ON, enabled: false })
    stub.jobs.set([job(null)])
    stub.publish(running)
    stub.publish(asking)
    stub.publish(processEnded(ended, 1))
    stub.jobs.set([job('2026-11-26T08:00:00')])
    expect(shown).toEqual([])
    const focusedStub = stubHermes(OTHER)
    const { toasts } = observe(focusedStub.hermes, true, { ...ON, enabled: false })
    focusedStub.publish(running)
    focusedStub.publish(ended)
    expect(toasts.map(toast => toast.title)).toEqual(['Hermes finished'])
  })

  it('a kind switched on after its notice was first seen stays quiet for that notice', () => {
    const stub = stubHermes(OTHER)
    let notices: Notices = { ...ON, approval: false }
    const shown: Notice[] = []
    notify({ setup: changing<Setup>({ at: 'pinned' }), hermes: stub.hermes, run: (async () => ({ ok: true, value: undefined })) as ConnectionOwner['run'] }, changing<Intro>(OFF), {
      notifier: { show: notice => void shown.push(notice) }, toasts: { add: () => {}, clear: () => {} },
      focused: () => false, chatCovered: () => false, raise: () => {}, notices: () => notices, sounds: () => LOUD, cue: () => {}
    })
    stub.publish(asking)
    notices = ON
    stub.publish({ ...asking })
    expect(shown).toEqual([])
  })

  it('plays the completion cue for every finished reply, on screen or not, and none for a failed turn or while muted', () => {
    const onScreen = stubHermes()
    const heard = observe(onScreen.hermes, true)
    onScreen.publish(running)
    onScreen.publish(ended)
    expect(heard.cues).toEqual(['chime'])
    expect(heard.toasts).toEqual([])

    const failing = stubHermes(OTHER)
    const failed = observe(failing.hermes)
    failing.publish(running)
    failing.publish(endingAs({ kind: 'failed', message: 'HTTP 500', code: null, retryable: true }))
    expect(failed.cues).toEqual([])

    const muting = stubHermes(OTHER)
    const muted = observe(muting.hermes, false, ON, OFF, { muted: true, cue: 'chime' })
    muting.publish(running)
    muting.publish(ended)
    expect(muted.cues).toEqual([])
    expect(titles(muted.shown), 'mute leaves the alert').toEqual(['Hermes finished'])
  })

  it('plays the picked cue', () => {
    const stub = stubHermes(OTHER)
    const { cues } = observe(stub.hermes, false, ON, OFF, { muted: false, cue: 'bell' })
    stub.publish(running)
    stub.publish(ended)
    expect(cues).toEqual(['bell'])
  })

  it('alerts once for each rise in the background processes that ended, in the words Hermes gave the newest', () => {
    const stub = stubHermes(OTHER)
    const { shown } = observe(stub.hermes)
    stub.publish(ended)
    stub.publish(processEnded(ended, 1))
    stub.publish({ ...processEnded(ended, 1) })
    stub.publish(processEnded(ended, 3, '2 Background Processes Finished'))
    expect(shown.map(({ notice }) => [notice.kind, notice.title, notice.body, notice.opens])).toEqual([
      ['process', 'Background task finished', 'Background Process Finished: npm test', STORY],
      ['process', 'Background task finished', '2 Background Processes Finished', STORY]
    ])
  })

  it('alerts a credit notice heard live once', () => {
    const stub = stubHermes(OTHER)
    const { shown } = observe(stub.hermes)
    const warned: Session = { ...ended, interlude: [credit('credits.depleted', 5_000)] }
    stub.publish(ended)
    stub.publish(warned)
    stub.publish({ ...warned })
    expect(shown.map(({ notice }) => [notice.kind, notice.title, notice.opens])).toEqual([['credits', 'Credit alert', STORY]])
  })

  it('drops the toasts of a connection that was replaced', () => {
    const old = stubHermes(OTHER)
    const { toasts, owner, setup } = observe(old.hermes, true)
    old.publish(running)
    old.publish(ended)
    expect(toasts).toHaveLength(1)
    owner.hermes = stubHermes(null).hermes
    setup.set({ at: 'pinned' })
    expect(toasts).toEqual([])
  })

  it('notifies a scheduled job that ran after the first list, whatever is on screen, and a click only raises the window', () => {
    const stub = stubHermes()
    const { shown, raise, ran } = observe(stub.hermes)
    stub.jobs.set([job(null)])
    stub.jobs.set([job('2026-11-26T08:00:00')])
    stub.jobs.set([job('2026-11-26T08:00:00')])
    expect(titles(shown)).toEqual(['Scheduled job finished'])
    shown[0]!.click()
    expect(raise).toHaveBeenCalledOnce()
    expect(ran).toEqual([])
  })

  it('stays quiet for scheduled jobs while their switch is off', () => {
    const stub = stubHermes()
    const { shown } = observe(stub.hermes, false, { ...ON, job: false })
    stub.jobs.set([job(null)])
    stub.jobs.set([job('2026-11-26T08:00:00')])
    expect(shown).toEqual([])
  })

  it('follows a new connection to its Hermes', () => {
    const old = stubHermes(null)
    const { shown, owner, setup } = observe(old.hermes)
    const next = stubHermes(null)
    owner.hermes = next.hermes
    setup.set({ at: 'pinned' })
    old.publish(running)
    old.publish(ended)
    next.publish({ ...running, id: OTHER })
    next.publish({ ...ended, id: OTHER })
    expect(shown.map(({ notice }) => notice.opens)).toEqual([OTHER])
  })

  it('raises the window on a click and leaves the launch chat while the intro covers it', () => {
    const stub = stubHermes()
    const { shown, raise, ran, setup } = observe(stub.hermes, false, ON, DUE)
    stub.publish(running)
    stub.publish(ended)
    setup.set({ at: 'chat', live: live({ kind: 'local' }, 1) })
    shown[0]!.click()
    expect(raise).toHaveBeenCalledOnce()
    expect(ran).toEqual([])
  })

  it('raises the window on a click and opens the chat even while it is shown, so a pending switch to another bot gives way', () => {
    const stub = stubHermes()
    const { shown, raise, ran } = observe(stub.hermes)
    stub.publish(running)
    stub.publish(ended)
    shown[0]!.click()
    expect(raise).toHaveBeenCalledOnce()
    expect(ran).toEqual([{ do: 'open', ref: { kind: 'chat', sessionId: STORY } }])
  })

  it('raises the window and opens nothing on a click from a connection that was replaced', () => {
    const old = stubHermes()
    const { shown, raise, owner, setup, ran } = observe(old.hermes)
    old.publish(running)
    old.publish(ended)
    const next = stubHermes()
    owner.hermes = next.hermes
    setup.set({ at: 'pinned' })
    shown[0]!.click()
    expect(raise).toHaveBeenCalledOnce()
    expect(ran).toEqual([])
  })

  it('stops when told to', () => {
    const stub = stubHermes()
    const { shown, stop } = observe(stub.hermes)
    stop()
    stub.publish(running)
    stub.publish(ended)
    stub.jobs.set([job(null)])
    stub.jobs.set([job('2026-11-26T08:00:00')])
    expect(shown).toEqual([])
  })
})

describe('routeOf', () => {
  const blurred = { onScreen: false, focused: false, notices: ON }

  it.each(NOTICE_KINDS)('alerts %s while no window has focus, only while its own switch is on', kind => {
    expect(routeOf(kind, blurred)).toBe('alert')
    for (const other of NOTICE_KINDS) expect(routeOf(other, { ...blurred, notices: { ...ON, [kind]: false } }), `${kind} off, ${other}`).toBe(other === kind ? 'none' : 'alert')
  })

  it('alerts no kind while notifications are off', () => {
    expect(NOTICE_KINDS.map(kind => routeOf(kind, { ...blurred, notices: { ...ON, enabled: false } }))).toEqual(NOTICE_KINDS.map(() => 'none'))
  })

  it('toasts every kind while a window has focus and toasts are on, whatever the desktop alerts say', () => {
    const quiet: Notices = { ...ON, enabled: false, ...Object.fromEntries(NOTICE_KINDS.map(kind => [kind, false])) }
    expect(NOTICE_KINDS.map(kind => routeOf(kind, { onScreen: false, focused: true, notices: quiet }))).toEqual(NOTICE_KINDS.map(() => 'toast'))
    expect(routeOf('reply', { onScreen: false, focused: true, notices: { ...ON, toasts: false } })).toBe('none')
  })

  it('shows nothing about what is on screen', () => {
    expect(NOTICE_KINDS.map((kind: NoticeKind) => routeOf(kind, { onScreen: true, focused: true, notices: ON }))).toEqual(NOTICE_KINDS.map(() => 'none'))
  })
})

describe('processNotice', () => {
  it('says nothing while the count holds or falls, as after a rebuild', () => {
    expect(processNotice(ended, ended)).toBeNull()
    expect(processNotice(processEnded(ended, 2), { ...ended, processEnds: { count: 0, last: null } })).toBeNull()
  })
})

describe('creditsOf', () => {
  it('names each credit notice heard live and still shown, in the interlude or the running turn', () => {
    const between: Session = { ...ended, interlude: [credit('credits.depleted', 5_000), credit('credits.usage', null), credit('credits.restored', 6_000, 'cleared'), { ...credit('sign-in', 7_000) }] }
    expect(creditsOf(between)).toEqual([{ kind: 'credits', key: `${STORY} credits.depleted 5000`, opens: STORY, title: 'Credit alert', body: '✕ Credit access paused · run /topup to top up' }])
    if (running.run.state !== 'running') throw new Error('running')
    const during: Session = { ...running, run: { ...running.run, turn: { ...running.run.turn, items: [...running.run.turn.items, credit('credits.window.weekly', 8_000)] } } }
    expect(creditsOf(during).map(notice => notice.key)).toEqual([`${STORY} credits.window.weekly 8000`])
  })
})

describe('testNotice', () => {
  it('shows one desktop alert through the notifier, and its click raises the window', () => {
    const shown: { notice: Notice; click: () => void }[] = []
    const raise = vi.fn()
    testNotice({ notifier: { show: (notice, click) => shown.push({ notice, click }) }, raise })
    expect(shown.map(({ notice }) => notice)).toEqual([{ kind: 'test', key: 'test', opens: null, title: 'Test notification', body: expect.any(String) }])
    shown[0]!.click()
    expect(raise).toHaveBeenCalledOnce()
  })
})

describe('toastShelf', () => {
  afterEach(() => vi.useRealTimers())
  const toast = (title: string) => ({ title, body: '', opens: null })

  it('keeps the newest three, drops each after six seconds, and drops one the user closed', () => {
    vi.useFakeTimers()
    const shelf = toastShelf()
    const seen: (readonly Toast[])[] = []
    shelf.subscribe(toasts => void seen.push(toasts))
    for (const title of ['a', 'b', 'c', 'd']) shelf.add(toast(title))
    expect(shelf.get().map(held => held.title)).toEqual(['b', 'c', 'd'])
    shelf.dismiss(shelf.get()[1]!.id)
    expect(shelf.get().map(held => held.title)).toEqual(['b', 'd'])
    const count = seen.length
    shelf.dismiss(1)
    expect(seen, 'a toast already gone changes nothing').toHaveLength(count)
    vi.advanceTimersByTime(5_999)
    expect(shelf.get()).toHaveLength(2)
    vi.advanceTimersByTime(1)
    expect(shelf.get()).toEqual([])
  })
})
