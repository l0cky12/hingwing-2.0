import { slashLineOf, type BusyMode, type SendPlan, type SlashCatalog } from '@highwing/hermes/domain'
import type { Editing } from './edit'

/** How a send would reach Hermes now. `idle`: no turn runs, so the message starts one. */
export type Plan = SendPlan['by'] | 'idle'

const BUSY_WORDS = {
  idle: null,
  submit: 'Hermes is working. This waits until it finishes.',
  steer: 'Hermes is working. It reads this after its current step.',
  redirect: 'Hermes is working. It stops this step to read this.'
} as const satisfies Record<Plan, string | null>

/** An edit never reaches the running turn, so it gets no hint. */
export const busyHint = (plan: Plan, draft: string, catalog: SlashCatalog, editing: Editing | null): string | null =>
  editing === null && slashLineOf(draft, catalog) === null ? BUSY_WORDS[plan] : null

/** How the opposite send key sends one message while Hermes works: a queue steers, and a steer or an interrupt queues. */
export const oppositeOf = (mode: BusyMode): BusyMode => (mode === 'queue' ? 'steer' : 'queue')
