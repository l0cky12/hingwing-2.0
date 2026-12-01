import type { Feed, Hermes } from '@highwing/hermes'
import { homeBotOf, shownChat, statusIn, type BotId, type Command, type HermesRequest, type Job, type PromptId, type PromptItem, type Session, type SessionId, type SettledTurn } from '@highwing/hermes/domain'
import { failureWords } from '@highwing/thread'
import { appendFile } from 'node:fs/promises'
import type { Cue, NoticeKind, Notices, Sounds, Toast } from '../ipc-contract'
import { introInFront, type Intro } from '../intro'
import { feed, type ConnectionOwner } from './connection'

type AnswerPrompt = Extract<Command, { readonly do: 'answer'; readonly promptId: PromptId }>

export interface NoticeButton {
  readonly label: string
  readonly does: AnswerPrompt
}

export interface Notice {
  /** `test`: the one Settings sends to try the desktop's notifications. `quick`: where a task sent from quick entry went. */
  readonly kind: NoticeKind | 'test' | 'quick'
  /** Names what the notice is about, so it is shown once: a chat's request or turn, or a job's run. */
  readonly key: string
  /** The chat a click opens. null: Hermes names none, so a click only raises the window. */
  readonly opens: SessionId | null
  readonly title: string
  readonly body: string
  readonly buttons: readonly NoticeButton[]
}
type News = Notice & { readonly kind: NoticeKind }

export interface NoticeHandlers {
  click(): void
  press(button: NoticeButton): void
}

export interface Notifier {
  show(notice: Notice, on: NoticeHandlers): void
}

/** Where a notice goes at its first sight. */
export type Route = 'toast' | 'alert' | 'none'

/**
 * A notice about what is on screen goes nowhere. A focused window shows the rest as toasts, and the desktop alerts while
 * Highwing is in the background, so the two never show one notice twice.
 */
export function routeOf(kind: NoticeKind, { onScreen, focused, notices }: { readonly onScreen: boolean; readonly focused: boolean; readonly notices: Notices }): Route {
  if (onScreen) return 'none'
  if (focused) return notices.toasts ? 'toast' : 'none'
  return notices.enabled && notices[kind] ? 'alert' : 'none'
}

export interface NotifyDeps {
  readonly notifier: Notifier
  readonly toasts: Pick<ToastShelf, 'add' | 'clear'>
  /** Whether the main window has focus. */
  focused(): boolean
  chatCovered(): boolean
  /** The chat whose own window has focus. null: none has. */
  focusedChat(): SessionId | null
  raise(): void
  notices(): Notices
  sounds(): Sounds
  /** Plays the completion cue in every window. */
  cue(cue: Cue): void
}

const BODY_MAX = 140
const DONE_BODY = 'Message complete.'
const PROCESS_TITLE = 'Background task finished'
const WAITING_BODY = 'Hermes is waiting for your response.'

const clipped = (text: string) => text.slice(0, BODY_MAX)

const replyOf = (turn: SettledTurn): string => {
  const tail = turn.items.slice(turn.items.findLastIndex(item => item.kind !== 'text' && item.kind !== 'helper') + 1)
  return tail.flatMap(item => (item.kind === 'text' ? [item.markdown] : [])).join('\n\n').trim()
}

const endOf = (turn: SettledTurn): Pick<News, 'kind' | 'title' | 'body'> | null => {
  switch (turn.outcome.kind) {
    case 'failed':
      return { kind: 'failed', title: 'Turn failed', body: failureWords(turn.outcome) }
    // Hermes Desktop says a stopped turn finished too: both end in its `message.complete`.
    case 'complete':
    case 'stopped':
      return { kind: 'reply', title: 'Hermes finished', body: clipped(replyOf(turn) || DONE_BODY) }
    // What Hermes says between turns is no turn the user waited on.
    case 'lost':
    case 'interlude':
      return null
  }
}

export function noticeOf(before: Session, after: Session): News | null {
  if (before.sync.state !== 'live' || after.sync.state !== 'live' || before.run.state !== 'running') return null
  const ended = after.history.at(-1)
  if (ended?.id !== before.run.turn.id) return null
  const end = endOf(ended)
  return end === null ? null : { key: `${after.id} ${ended.id}`, opens: after.id, ...end, buttons: [] }
}

const promptWords = ({ ask }: PromptItem): Pick<Notice, 'title' | 'body'> =>
  ask.kind === 'approval' ? { title: 'Approval needed', body: clipped(ask.command) } : { title: 'Input needed', body: clipped(ask.question) }

const requestWords = ({ ask }: HermesRequest): Pick<Notice, 'title' | 'body'> => {
  if (ask.kind === 'questions') return { title: 'Input needed', body: clipped(ask.questions[0]?.text || WAITING_BODY) }
  if (ask.kind === 'secret' && ask.for.is === 'env') return { title: 'Input needed', body: clipped(ask.for.prompt || ask.for.name) }
  return { title: 'Input needed', body: WAITING_BODY }
}

const NOTICE_CHOICES = [['once', 'Approve once'], ['deny', 'Deny']] as const

const buttonsOf = (sessionId: SessionId, { id, ask }: PromptItem): readonly NoticeButton[] =>
  ask.kind === 'approval'
    ? NOTICE_CHOICES.flatMap(([value, label]): NoticeButton[] => (ask.choices.includes(value) ? [{ label, does: { do: 'answer', sessionId, promptId: id, reply: { kind: 'choice', value } } }] : []))
    : []

const answeredElsewhere = (session: Session | null, promptId: PromptId): boolean =>
  session !== null && [...(session.run.state === 'running' ? session.run.turn.items : []), ...(session.history.at(-1)?.items ?? [])]
    .some(item => item.kind === 'prompt' && item.id === promptId && item.state.s === 'answered' && item.state.reply === null)

/** Everything the chat waits on the user for now: the running turn's approvals and questions, and Hermes's requests. */
export function asksOf(session: Session): readonly News[] {
  const prompts = session.run.state === 'running'
    ? session.run.turn.items.flatMap(item => (item.kind === 'prompt' && item.state.s === 'waiting' ? [item] : []))
    : []
  return [
    ...prompts.map((item): News => ({ kind: item.ask.kind === 'approval' ? 'approval' : 'input', key: `${session.id} ${item.id}`, opens: session.id, ...promptWords(item), buttons: buttonsOf(session.id, item) })),
    ...session.requests.filter(request => request.state.s === 'waiting')
      .map((request): News => ({ kind: 'input', key: `${session.id} ${request.id}`, opens: session.id, ...requestWords(request), buttons: [] }))
  ]
}

/** One notice for the background processes that ended since `before`, in the words Hermes gave the newest end. */
export function processNotice(before: Session, after: Session): News | null {
  const { count, last } = after.processEnds
  if (count <= before.processEnds.count || last === null) return null
  return { kind: 'process', key: `${after.id} process ${count} ${last.at}`, opens: after.id, title: PROCESS_TITLE, body: clipped(last.text), buttons: [] }
}

const CREDITS = 'credits.'

/** The credit notices Hermes shows in the chat now, each as it was heard live: a low balance, a paused account, a limit reached. */
export function creditsOf(session: Session): readonly News[] {
  const items = [...(session.run.state === 'running' ? session.run.turn.items : []), ...session.interlude]
  return items.flatMap(item => (item.kind === 'status' && item.what === 'notice' && item.key.startsWith(CREDITS) && item.state === 'shown' && item.seenAt !== null
    ? [{ kind: 'credits' as const, key: `${session.id} ${item.key} ${item.seenAt}`, opens: session.id, title: 'Credit alert', body: clipped(item.text), buttons: [] }]
    : []))
}

/** A notice for each job that ran since `before`. A first list (`before` null) is where runs are counted from, so it has none. */
export function jobNotices(before: readonly Job[] | null, after: readonly Job[]): readonly News[] {
  if (before === null) return []
  const ran = new Map(before.map(job => [job.id, job.ranAt]))
  return after.flatMap(job => (job.ranAt === null || ran.get(job.id) === job.ranAt ? [] : [{
    kind: 'job' as const,
    key: `${job.id} ${job.ranAt}`,
    opens: null,
    title: job.failed ? 'Scheduled job failed' : 'Scheduled job finished',
    body: clipped(job.failed && job.error !== null ? `${job.name}: ${job.error}` : job.name),
    buttons: []
  }]))
}

/**
 * Shows each notice once, at its first sight, where `routeOf` sends it. A chat is on screen when its own window has focus, or when the
 * focused main window shows it with no Settings, setup screen, first-run intro or view the window draws over it. A notice first seen on
 * screen is not shown later, and one of a kind switched off is not shown when it is switched on. Every finished reply plays the completion
 * cue, wherever it is. A muted bot's notices show nowhere and play nothing, and one first seen while it was muted stays quiet after it is
 * unmuted. A button press answers on the Hermes that raised the notice and leaves the window alone. A press Hermes refuses, or one from a
 * connection that was replaced, does what a click does.
 */
export function notify(owner: Pick<ConnectionOwner, 'setup' | 'hermes' | 'run'>, intro: Feed<Intro>, deps: NotifyDeps): () => void {
  const told = new Set<string>()

  const serve = (hermes: Hermes) => {
    const onScreen = (id: SessionId) => {
      if (deps.focusedChat() === id) return true
      const setup = owner.setup.get()
      return deps.focused() && (setup.at === 'chat' || setup.at === 'pinned') && !introInFront(setup, intro.get()) && shownChat(hermes.open.get())?.sessionId === id && !deps.chatCovered()
    }

    const muted = (bot: BotId | null) => bot !== null && statusIn(hermes.activity.get(), bot).muted

    const tell = (notice: News, bot: BotId | null) => {
      if (told.has(notice.key)) return
      told.add(notice.key)
      if (muted(bot)) return
      const sounds = deps.sounds()
      if (notice.kind === 'reply' && !sounds.muted) deps.cue(sounds.cue)
      const route = routeOf(notice.kind, { onScreen: notice.opens !== null && onScreen(notice.opens), focused: deps.focused(), notices: deps.notices() })
      if (route === 'toast') deps.toasts.add(notice)
      if (route !== 'alert') return
      const open = () => {
        deps.raise()
        // A chat of a connection that was replaced is not this Hermes's to open.
        if (notice.opens === null || owner.hermes !== hermes || introInFront(owner.setup.get(), intro.get())) return
        // Opening the shown chat again keeps it and drops a switch to another bot still waiting on its lookup.
        void owner.run({ do: 'open', ref: { kind: 'chat', sessionId: notice.opens } })
      }
      deps.notifier.show(notice, {
        click: open,
        press: button => {
          if (owner.hermes !== hermes) return open()
          const { sessionId, promptId } = button.does
          let after: Session | null = null
          const stopWatching = hermes.changes(session => {
            if (session.id === sessionId) after = session
          })
          void owner.run(button.does).then(outcome => {
            stopWatching()
            // Hermes takes an answer to an approval another client answered first, so the outcome alone cannot tell.
            if (!outcome.ok || answeredElsewhere(after, promptId)) open()
          })
        }
      })
    }

    const stopChanges = hermes.changes((session, previous) => {
      const bot = hermes.botOf(session.id)
      for (const notice of [...asksOf(session), ...creditsOf(session)]) tell(notice, bot)
      for (const notice of [noticeOf(previous, session), processNotice(previous, session)]) if (notice !== null) tell(notice, bot)
    })
    let jobs = hermes.jobs.get()
    const stopJobs = hermes.jobs.subscribe(next => {
      if (next === null) return
      for (const notice of jobNotices(jobs, next)) tell(notice, homeBotOf(hermes.bots.get()))
      jobs = next
    })
    return () => {
      stopChanges()
      stopJobs()
    }
  }

  let hermes = owner.hermes
  let stop = hermes === null ? () => {} : serve(hermes)
  const unsubscribe = owner.setup.subscribe(() => {
    if (owner.hermes === hermes) return
    stop()
    // A toast's chat belongs to the connection that was replaced.
    deps.toasts.clear()
    hermes = owner.hermes
    stop = hermes === null ? () => {} : serve(hermes)
  })
  return () => {
    unsubscribe()
    stop()
  }
}

const TEST_NOTICE: Notice = { kind: 'test', key: 'test', opens: null, title: 'Test notification', body: 'Highwing can show notifications on this desktop.', buttons: [] }

/** One desktop alert straight to the desktop, whatever the switches say and wherever the user is looking. */
export function testNotice({ notifier, raise }: Pick<NotifyDeps, 'notifier' | 'raise'>): void {
  notifier.show(TEST_NOTICE, { click: raise, press: raise })
}

const TOAST_MS = 6_000
const TOASTS_KEPT = 3

export interface ToastShelf extends Feed<readonly Toast[]> {
  add(notice: Pick<Toast, 'title' | 'body' | 'opens'>): void
  dismiss(id: number): void
  clear(): void
}

/** The toasts a window shows. Each goes after a few seconds, and the oldest goes first when there are too many. */
export function toastShelf(): ToastShelf {
  const shown = feed<readonly Toast[]>([])
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let next = 1
  const keep = (toasts: readonly Toast[]) => {
    for (const [id, timer] of timers) {
      if (toasts.some(toast => toast.id === id)) continue
      clearTimeout(timer)
      timers.delete(id)
    }
    shown.set(toasts)
  }
  const dismiss = (id: number) => {
    if (timers.has(id)) keep(shown.get().filter(toast => toast.id !== id))
  }
  return {
    get: shown.get,
    subscribe: shown.subscribe,
    add({ title, body, opens }) {
      const id = next++
      timers.set(id, setTimeout(() => dismiss(id), TOAST_MS))
      keep([...shown.get(), { id, title, body, opens }].slice(-TOASTS_KEPT))
    },
    dismiss,
    clear: () => keep([])
  }
}

const NOTICES_HELD = 16

export function desktopNotifier(Notification: typeof Electron.Notification, muted: () => boolean): Notifier {
  // A notification nothing holds can be garbage-collected while on screen, and its click then reaches nobody.
  // `close` is not a release point: Windows fires it on a timeout while the notice stays clickable in Action
  // Center, and it is not guaranteed at all, so the newest few are kept instead.
  const held: Electron.Notification[] = []
  return {
    show({ title, body, buttons }, on) {
      if (!Notification.isSupported()) return
      // A desktop that cannot show buttons drops the actions and shows the notice as it would without them.
      const shown = new Notification({ title, body, silent: muted(), actions: buttons.map(({ label }) => ({ type: 'button', text: label })) })
      held.push(shown)
      if (held.length > NOTICES_HELD) held.shift()
      const release = () => {
        const at = held.indexOf(shown)
        if (at !== -1) held.splice(at, 1)
      }
      shown.on('click', () => {
        release()
        on.click()
      })
      shown.on('action', ({ actionIndex }) => {
        const button = buttons[actionIndex]
        if (button === undefined) return
        release()
        on.press(button)
      })
      shown.show()
    }
  }
}

export const NOTICE_PRESS = 'highwing-verify:press-notice'
export const NOTICE_CLICK = 'highwing-verify:click-notice'
export type PressNotice = (title: string, label: string) => void

export function recordingNotifier(logFile: string): Notifier & { readonly press: PressNotice; click(title: string): void } {
  const newest = new Map<string, { readonly buttons: readonly NoticeButton[]; readonly on: NoticeHandlers }>()
  return {
    click: title => {
      const notice = newest.get(title)
      if (notice === undefined) throw new Error(`main recorded no notification titled "${title}"`)
      notice.on.click()
    },
    press: (title, label) => {
      const notice = newest.get(title)
      if (notice === undefined) throw new Error(`main recorded no notification titled "${title}"`)
      const button = notice.buttons.find(held => held.label === label)
      if (button === undefined) throw new Error(`the notification "${title}" has no button "${label}"`)
      notice.on.press(button)
    },
    show: ({ kind, key, opens, title, body, buttons }, on) => {
      newest.set(title, { buttons, on })
      void appendFile(logFile, `${JSON.stringify({ kind, key, opens, title, body, buttons: buttons.map(({ label }) => label) })}\n`)
    }
  }
}

/** Records each completion cue beside the notices, since a verify run cannot hear it. */
export const recordingCue = (logFile: string) => (cue: Cue): void => void appendFile(logFile, `${JSON.stringify({ kind: 'cue', cue })}\n`)
