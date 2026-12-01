import type { CommandOutcome } from '@highwing/hermes/domain'
import type { LinkPreview } from '../../ipc-contract'

export const SHOW_AFTER_MS = 350
export const HIDE_AFTER_MS = 150

export type Drawn = Exclude<LinkPreview, { s: 'off' }>

export type CardIntent =
  | { readonly phase: 'rest' | 'waiting' | 'asking' | 'dismissed'; readonly over: boolean; readonly focused: boolean }
  | { readonly phase: 'shown'; readonly over: boolean; readonly focused: boolean; readonly drawn: Drawn }
  | { readonly phase: 'leaving'; readonly over: false; readonly focused: false; readonly drawn: Drawn }

export type CardPhase = CardIntent['phase']
/** `retarget` is the link's URL changing under the card, as a bare URL does while its reply streams. `over` says whether the pointer is on the link now, since one on the old card went with it. */
export type CardEvent = 'enter' | 'leave' | 'focus' | 'blur' | 'elapsed' | 'dismiss' | { readonly answer: LinkPreview } | { readonly retarget: { readonly over: boolean } }

export const AT_REST: CardIntent = { phase: 'rest', over: false, focused: false }

export function cardStep(held: CardIntent, event: CardEvent): CardIntent {
  if (typeof event === 'object') {
    if ('retarget' in event) {
      if (held.phase !== 'asking' && held.phase !== 'shown' && held.phase !== 'leaving') return held
      const { over } = event.retarget
      return over || held.focused ? { phase: 'waiting', over, focused: held.focused } : AT_REST
    }
    if (held.phase !== 'asking') return held
    const { over, focused } = held
    return event.answer.s === 'off' ? { phase: 'dismissed', over, focused } : { phase: 'shown', over, focused, drawn: event.answer }
  }
  if (event === 'elapsed') {
    if (held.phase === 'waiting') return { ...held, phase: 'asking' }
    return held.phase === 'leaving' ? AT_REST : held
  }
  if (event === 'dismiss') return held.over || held.focused ? { phase: 'dismissed', over: held.over, focused: held.focused } : AT_REST
  const over = event === 'enter' || (event !== 'leave' && held.over)
  const focused = event === 'focus' || (event !== 'blur' && held.focused)
  if (over === held.over && focused === held.focused) return held
  const on = over || focused
  switch (held.phase) {
    case 'rest': return { phase: 'waiting', over, focused }
    case 'waiting':
    case 'asking':
    case 'dismissed': return on ? { phase: held.phase, over, focused } : AT_REST
    case 'shown':
    case 'leaving': return on ? { phase: 'shown', over, focused, drawn: held.drawn } : { phase: 'leaving', over: false, focused: false, drawn: held.drawn }
  }
}

export const waitOf = (phase: CardPhase): number | null => (phase === 'waiting' ? SHOW_AFTER_MS : phase === 'leaving' ? HIDE_AFTER_MS : null)

interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

/** Whether any of the link's box is inside the window. A card whose link has scrolled out of it would only sit clamped at the window's edge. */
export const linkInView = (link: Box, view: { readonly width: number; readonly height: number }): boolean => link.bottom > 0 && link.top < view.height && link.right > 0 && link.left < view.width

export const drawnOf = (intent: CardIntent): Drawn | null => ('drawn' in intent ? intent.drawn : null)

export async function askPreview(href: string, ask: (url: string) => Promise<CommandOutcome<LinkPreview>>): Promise<LinkPreview> {
  try {
    const outcome = await ask(href)
    return outcome.ok ? outcome.value : { s: 'failed' }
  } catch {
    return { s: 'failed' }
  }
}
