/**
 * What a person can do to a routine through Hermes's cron REST routes (hermes_cli/web_routers/cron.py): run it now, or
 * give it another schedule. Hermes does both, and Highwing only asks. Plain JSON data only, like `session.ts`, because
 * these values cross Electron IPC.
 */
import type { BotId } from './bots'
import type { Routine, RoutineId } from './routines'

/** `run`: `POST .../trigger`, which runs the whole job inside the request. `reschedule`: `PUT` of the schedule alone, which keeps the job's id, skills, model, delivery and history. */
export type RoutineEdit = { readonly do: 'run' } | { readonly do: 'reschedule'; readonly schedule: string }

/** How the run Hermes just did went, as it stamps the job's `last_status` and `last_error` (cron/jobs.py:2371-2373). */
export type Ran =
  | { readonly is: 'succeeded' }
  | { readonly is: 'failed'; readonly why: string | null }
  /** The job ran, and its result didn't reach where it goes. */
  | { readonly is: 'undelivered' }
  | { readonly is: 'cancelled' }

/** The routine as Hermes holds it after an edit, and for a run how it went. `ran` null: a schedule change, or a status Highwing doesn't know. */
export interface Edited { readonly routine: Routine; readonly ran: Ran | null }

const RAN: { readonly [status: string]: (error: string | null) => Ran } = {
  ok: () => ({ is: 'succeeded' }),
  error: why => ({ is: 'failed', why }),
  delivery_failed: () => ({ is: 'undelivered' }),
  cancelled: () => ({ is: 'cancelled' })
}

/** How a run went, from the raw job record Hermes answers a trigger with. */
export function ranOf(job: unknown): Ran | null {
  if (job === null || typeof job !== 'object' || Array.isArray(job)) return null
  const { last_status: status, last_error: error } = job as { readonly last_status?: unknown; readonly last_error?: unknown }
  const verdict = typeof status === 'string' && Object.hasOwn(RAN, status) ? RAN[status] : undefined
  return verdict === undefined ? null : verdict(typeof error === 'string' && error.trim() !== '' ? error.trim() : null)
}

/** Hermes answers a trigger only once the job has run, and its own desktop app waits up to a day for it (apps/desktop/src/api/cron.ts:20-24). */
export const RUN_NOW_MS = 24 * 60 * 60 * 1000
export const EDIT_MS = 30_000
/** What the schedule field takes. Hermes's own forms are far shorter, and the cap only keeps a paste from crossing IPC. */
export const SCHEDULE_MAX = 200

/** Each is asked for the routine's bot, whose name the call adds as `?profile=`, where the cron routes read it. */
export const jobPath = (routine: RoutineId): string => `/api/cron/jobs/${encodeURIComponent(routine)}`
export const triggerPath = (routine: RoutineId): string => `${jobPath(routine)}/trigger`

/**
 * The body of the one PUT Highwing sends. Hermes merges `updates` over the stored job, so a body with the schedule alone
 * leaves every other field of the job as it is. Hermes reads the text itself, and nothing here knows a schedule's forms.
 */
export const rescheduleBody = (schedule: string): { readonly updates: { readonly schedule: string } } => ({ updates: { schedule } })

/** The request that carries `edit` for `bot`. Shaped as the transport's `HermesAsk`, which the domain doesn't import. */
export function requestOf(edit: RoutineEdit, routine: RoutineId, bot: BotId): {
  readonly method: 'POST' | 'PUT'; readonly path: string; readonly profile: BotId; readonly profileIn: 'query'; readonly json?: Readonly<Record<string, unknown>>; readonly ms: number
} {
  return edit.do === 'run'
    ? { method: 'POST', path: triggerPath(routine), profile: bot, profileIn: 'query', ms: RUN_NOW_MS }
    : { method: 'PUT', path: jobPath(routine), profile: bot, profileIn: 'query', json: rescheduleBody(edit.schedule), ms: EDIT_MS }
}
