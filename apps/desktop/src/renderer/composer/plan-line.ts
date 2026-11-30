import type { SessionId } from '@highwing/hermes/domain'
import type { PlanEntryView, PlanView, ThreadView } from '@highwing/thread'
import { useEffect, useReducer, useSyncExternalStore } from 'react'
import { useWakeAt } from '../chat/wake'

/** How long a finished plan stays on its line after its turn settles. */
export const LEAVES_AFTER_MS = 60_000

/** A chat's newest plan, as the thread draws it. `running`: the turn that holds it has not settled. */
export interface PlanSource {
  readonly plan: PlanView
  readonly running: boolean
}

/**
 * One chat's plan line above the message box.
 * - `none`: nothing to show. No plan, an empty one, or a finished plan whose turn had already settled when this window saw it.
 * - `shown`: a plan with work left, or a finished one while its turn runs.
 * - `leaving`: a finished plan whose turn settled. It goes at `at`, this window's clock.
 * - `hidden`: the user pressed Hide on the plan whose entries `entries` names. A plan with other entries shows again.
 */
export type PlanLine =
  | { readonly is: 'none' }
  | { readonly is: 'shown'; readonly open: boolean }
  | { readonly is: 'leaving'; readonly open: boolean; readonly at: number }
  | { readonly is: 'hidden'; readonly entries: string }

export type PlanLineEvent =
  | { readonly do: 'see'; readonly source: PlanSource | null; readonly now: number }
  | { readonly do: 'toggle' }
  | { readonly do: 'hide'; readonly source: PlanSource }
  /** The window shows another chat. */
  | { readonly do: 'leave' }

const NONE = { is: 'none' } as const satisfies PlanLine

/** What Hide remembers: the entries themselves, so a status that moves on keeps the line hidden. */
const entriesOf = ({ plan }: PlanSource): string => JSON.stringify(plan.entries.map(entry => [entry.key, entry.text]))

const finished = ({ plan }: PlanSource): boolean => plan.done === plan.total

export function step(line: PlanLine, event: PlanLineEvent): PlanLine {
  switch (event.do) {
    case 'toggle':
      return line.is === 'shown' || line.is === 'leaving' ? { ...line, open: !line.open } : line
    case 'hide':
      return { is: 'hidden', entries: entriesOf(event.source) }
    case 'leave':
      return (line.is === 'shown' || line.is === 'leaving') && line.open ? { ...line, open: false } : line
    case 'see':
      return see(line, event.source, event.now)
  }
}

function see(line: PlanLine, source: PlanSource | null, now: number): PlanLine {
  if (source === null || source.plan.entries.length === 0) return NONE
  if (line.is === 'hidden' && line.entries === entriesOf(source)) return line
  const held = line.is === 'hidden' ? NONE : line
  if (!finished(source) || source.running) {
    if (held.is === 'shown') return held
    return { is: 'shown', open: held.is === 'leaving' && held.open }
  }
  switch (held.is) {
    case 'shown':
      return { is: 'leaving', open: held.open, at: now + LEAVES_AFTER_MS }
    case 'leaving':
      return now >= held.at ? NONE : held
    case 'none':
      return NONE
  }
}

/** The newest plan in the thread, which is the one Hermes holds now. undefined while the thread is not read yet, which changes no line. */
export function newestPlan(view: ThreadView | null): PlanSource | null | undefined {
  if (view?.state !== 'ready') return undefined
  for (const turn of view.turns.toReversed()) {
    const node = turn.nodes.findLast(node => node.kind === 'plan')
    if (node?.kind === 'plan') return { plan: node.plan, running: node.plan.openByDefault }
  }
  return null
}

/** The entry the bot works on now: the first in progress. */
export const doingNow = (plan: PlanView): PlanEntryView | null => plan.entries.find(entry => entry.state === 'doing') ?? null

const lines = new Map<SessionId, PlanLine>()
const listeners = new Set<() => void>()

function dispatch(chat: SessionId, event: PlanLineEvent) {
  const held = lines.get(chat) ?? NONE
  const next = step(held, event)
  if (next === held) return
  lines.set(chat, next)
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/**
 * The chat's plan line, kept per chat for as long as the window runs. A finished plan's line goes when its time is up; the one
 * timer for that is here. Unmounting closes the line, so the chat shows its plan closed when the window comes back to it.
 */
export function usePlanLine(chat: SessionId, source: PlanSource | null | undefined) {
  const read = () => lines.get(chat) ?? NONE
  const stored = useSyncExternalStore(subscribe, read, read)
  const [tick, wake] = useReducer((count: number) => count + 1, 0)
  const line = source === undefined ? NONE : see(stored, source, Date.now())

  useEffect(() => {
    if (source !== undefined) dispatch(chat, { do: 'see', source, now: Date.now() })
  }, [chat, source, tick])
  useEffect(() => () => dispatch(chat, { do: 'leave' }), [chat])
  useWakeAt(line.is === 'leaving' ? line.at : null, tick, wake)

  return {
    line,
    toggle: () => dispatch(chat, { do: 'toggle' }),
    hide: () => { if (source) dispatch(chat, { do: 'hide', source }) }
  }
}
