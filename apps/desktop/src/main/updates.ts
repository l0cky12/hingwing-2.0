import type { Feed } from '@highwing/hermes'
import { isWebPage, type UpdateCheck, type UpdateStatus } from '../ipc-contract'
import { feed } from './connection'

export const RELEASE_FEED = 'https://api.github.com/repos/l0cky12/hingwing-2.0/releases/latest'
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000
export const CHECK_TIMEOUT_MS = 15_000
const MAX_NOTES = 20_000

interface Version { readonly core: readonly [number, number, number]; readonly pre: readonly string[] }

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z][0-9A-Za-z-]*(?:\.[0-9A-Za-z-]+)*))?$/

export function parseVersion(text: string): Version | null {
  const found = VERSION.exec(text.startsWith('v') ? text.slice(1) : text)
  if (found === null) return null
  const core = [Number(found[1]), Number(found[2]), Number(found[3])] as const
  return core.every(Number.isSafeInteger) ? { core, pre: found[4]?.split('.') ?? [] } : null
}

const NUMERIC = /^\d+$/

function comparePart(a: string, b: string): number {
  const [x, y] = [NUMERIC.test(a), NUMERIC.test(b)]
  if (x && y) return Math.sign(Number(a) - Number(b))
  if (x !== y) return x ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

/** Semver precedence: negative when `a` is older than `b`. A release outranks its own prerelease. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return Math.sign(a.core[i]! - b.core[i]!)
  if (a.pre.length === 0 || b.pre.length === 0) return a.pre.length === b.pre.length ? 0 : a.pre.length === 0 ? 1 : -1
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const order = comparePart(a.pre[i]!, b.pre[i]!)
    if (order !== 0) return order
  }
  return Math.sign(a.pre.length - b.pre.length)
}

interface Release { readonly version: string; readonly notes: string; readonly url: string }

/** The release a GitHub `releases/latest` reply describes, or null for any reply that is not a published release with a version tag. */
export function parseRelease(raw: unknown): Release | null {
  if (raw === null || typeof raw !== 'object') return null
  const { tag_name: tag, body, html_url: url, draft, prerelease } = raw as { readonly [key: string]: unknown }
  if (typeof tag !== 'string' || typeof url !== 'string' || !isWebPage(url) || draft !== false || prerelease !== false) return null
  if (parseVersion(tag) === null) return null
  return { version: tag.replace(/^v/, ''), notes: typeof body === 'string' ? body.slice(0, MAX_NOTES) : '', url }
}

export interface UpdateReply {
  readonly status: number
  readonly headers: { get(name: string): string | null }
  json(): Promise<unknown>
}

export interface UpdateClock {
  now(): number
  /** Runs `run` once after `ms`. The returned function cancels it. */
  after(ms: number, run: () => void): () => void
}

export interface UpdateDeps {
  readonly running: string
  readonly feedUrl: string
  readonly fetch: (url: string, init: { readonly headers: { readonly [name: string]: string }; readonly signal: AbortSignal }) => Promise<UpdateReply>
  readonly enabled: Pick<Feed<boolean>, 'get' | 'subscribe'>
  readonly clock: UpdateClock
}

export interface UpdateChecker extends Feed<UpdateStatus> {
  /** Looks again now. Joins a look already under way, and does nothing while the check is off. */
  check(): Promise<void>
  dispose(): void
}

type Outcome = { readonly kind: 'checked'; readonly check: (checkedAt: number) => UpdateCheck } | { readonly kind: 'failed'; readonly problem: 'offline' | 'rate-limited' | 'unreadable' }

const failed = (problem: 'offline' | 'rate-limited' | 'unreadable'): Outcome => ({ kind: 'failed', problem })

export function updateChecker({ running, feedUrl, fetch, enabled, clock }: UpdateDeps): UpdateChecker {
  const status = feed<UpdateStatus>({ running, check: { state: 'off' } })
  const show = (check: UpdateCheck) => status.set({ running, check })
  const mine = parseVersion(running)
  let epoch = 0
  let inFlight: Promise<void> | null = null
  let abort: AbortController | null = null
  let cancelNext = () => {}

  const read = async (signal: AbortSignal): Promise<Outcome> => {
    let reply: UpdateReply
    let raw: unknown
    try {
      reply = await fetch(feedUrl, { headers: { Accept: 'application/vnd.github+json' }, signal })
    } catch {
      return failed('offline')
    }
    const { status: code } = reply
    if (code === 404) return { kind: 'checked', check: checkedAt => ({ state: 'current', version: running, checkedAt }) }
    if (code === 429 || (code === 403 && reply.headers.get('x-ratelimit-remaining') === '0')) return failed('rate-limited')
    if (code !== 200 || mine === null) return failed('unreadable')
    try {
      raw = await reply.json()
    } catch {
      return failed(signal.aborted ? 'offline' : 'unreadable')
    }
    const release = parseRelease(raw)
    if (release === null) return failed('unreadable')
    return {
      kind: 'checked',
      check: checkedAt => compareVersions(parseVersion(release.version)!, mine) > 0
        ? { state: 'available', version: release.version, notes: release.notes, url: release.url, checkedAt }
        : { state: 'current', version: running, checkedAt }
    }
  }

  const look = async (): Promise<void> => {
    const mineEpoch = epoch
    const controller = (abort = new AbortController())
    const stopTimeout = clock.after(CHECK_TIMEOUT_MS, () => controller.abort())
    const outcome = await read(controller.signal)
    stopTimeout()
    if (mineEpoch !== epoch) return
    inFlight = null
    abort = null
    const checkedAt = clock.now()
    show(outcome.kind === 'checked' ? outcome.check(checkedAt) : { state: 'failed', problem: outcome.problem, checkedAt })
    schedule()
  }

  const schedule = () => {
    cancelNext()
    cancelNext = clock.after(CHECK_EVERY_MS, () => void begin(false))
  }

  // A repeat look stays silent while the shown answer is a good one, so a notice does not blink away for each look.
  const begin = (announce: boolean): Promise<void> => {
    if (!enabled.get()) return Promise.resolve()
    if (inFlight !== null) return inFlight
    const { state } = status.get().check
    if (announce || (state !== 'current' && state !== 'available')) show({ state: 'checking' })
    return (inFlight = look())
  }

  const stop = () => {
    epoch++
    inFlight = null
    abort?.abort()
    abort = null
    cancelNext()
    cancelNext = () => {}
  }

  const settle = (on: boolean) => {
    stop()
    if (on) void begin(true)
    else show({ state: 'off' })
  }
  settle(enabled.get())
  let wasOn = enabled.get()
  const unsubscribe = enabled.subscribe(on => {
    if (on === wasOn) return
    wasOn = on
    settle(on)
  })

  return { get: status.get, subscribe: status.subscribe, check: () => begin(true), dispose: () => { unsubscribe(); stop() } }
}
