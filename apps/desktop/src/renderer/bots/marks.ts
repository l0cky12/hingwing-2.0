import type { BotId, BotMark, Bots } from '@highwing/hermes/domain'
import { fallbackOf, type FocusTarget } from './focus'
import { rowsIn, type SidebarView } from './sidebar-view'

/** A change to the roster that a command made, held until the roster that shows it arrives. */
export interface PendingRun {
  readonly id: number
  /** The roster's edition when the run began. */
  readonly since: number
  /** The edition that holds the change. null: the command has not answered. */
  readonly edition: number | null
}

export interface MarkRun extends PendingRun {
  readonly bot: BotId
  readonly name: string
  readonly mark: BotMark
  readonly rows: readonly BotId[]
}

export const SAID: { readonly [M in BotMark]: (name: string) => string } = {
  pin: name => `Pinned ${name}.`,
  unpin: name => `Unpinned ${name}.`,
  hide: name => `Hid ${name}. It's under Hidden.`,
  show: name => `${name} is back in the list.`
}

export const busyIn = (runs: readonly MarkRun[]): ReadonlySet<BotId> => new Set(runs.map(run => run.bot))

export function runsAt<R extends PendingRun>(runs: readonly R[], bots: Bots | undefined): { readonly landed: readonly R[]; readonly waiting: readonly R[] } {
  if (bots?.state !== 'listed') return { landed: [], waiting: [] }
  const live = runs.filter(run => bots.edition >= run.since)
  return {
    landed: live.filter(run => run.edition !== null && bots.edition >= run.edition),
    waiting: live.filter(run => run.edition === null || bots.edition < run.edition)
  }
}

export function focusAfter(run: MarkRun, view: SidebarView): readonly FocusTarget[] {
  if (run.mark !== 'hide') return fallbackOf({ to: 'row', bot: run.bot }, view)
  const shown = new Set(rowsIn(view).filter(row => row.place !== 'hidden').map(row => row.bot.id))
  const at = run.rows.indexOf(run.bot)
  const next = run.rows.slice(at + 1).find(bot => shown.has(bot)) ?? run.rows.slice(0, Math.max(at, 0)).reverse().find(bot => shown.has(bot))
  return next === undefined ? [{ to: 'hidden' }, { to: 'search' }] : [{ to: 'row', bot: next }]
}
