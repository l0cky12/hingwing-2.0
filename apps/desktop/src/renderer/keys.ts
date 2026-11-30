import { useSyncExternalStore } from 'react'
import type { Bridge, KeyBindings, SendKey, ShortcutId } from '../ipc-contract'
import { chordOf, matches, rowOf, shortcutOf, shortcutsFor, type Chord, type Press, type Shortcut } from './shortcuts'

export const MAC = navigator.userAgent.includes('Mac')

interface Live { readonly bindings: KeyBindings; readonly table: readonly Shortcut[] }

let live: Live = { bindings: {}, table: shortcutsFor({}, MAC) }
const listeners = new Set<() => void>()

/**
 * Follows main's key bindings for the life of the window. One copy, so a keydown listener outside render and a component that draws a
 * shortcut never disagree. Until the first push the window has the defaults.
 */
export const watchKeyBindings = (watch: Bridge['watch']): (() => void) =>
  watch('keyBindings', push => {
    live = { bindings: push.full, table: shortcutsFor(push.full, MAC) }
    for (const listener of listeners) listener()
  })

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const liveNow = () => live

/** The shortcuts as this window matches them, for a keydown listener. */
export const liveShortcuts = (): readonly Shortcut[] => live.table

/** The shortcuts and the bindings they came from, drawn again whenever a binding changes. */
export const useKeyBindings = (): Live => useSyncExternalStore(subscribe, liveNow, liveNow)
export const useShortcuts = (): readonly Shortcut[] => useKeyBindings().table
/** Null while the shortcut has no keys. */
export const useChord = (id: ShortcutId): Chord | null => chordOf(rowOf(useShortcuts(), id), MAC)

export const isShortcut = (event: Press, id: ShortcutId) => shortcutOf(event, live.table, MAC)?.id === id

/** `label` with its keys after it, as a tooltip names them. */
export const titled = (label: string, chord: Chord | null) => (chord === null ? label : `${label} (${chord.shown})`)

/** The settings chord, once per press and never mid-composition. */
export const isSettingsChord = (event: KeyboardEvent) => !event.repeat && !event.isComposing && isShortcut(event, 'settings')

/** The shortcut that sends one message the other way while Hermes works: the send shortcut where Enter sends, and that with Shift turned around where it is the send key. */
const oppositeRow = (table: readonly Shortcut[], sendKey: SendKey): Shortcut => {
  const send = rowOf(table, 'send')
  return sendKey === 'enter' || send.shift === 'any' ? send : { ...send, shift: !send.shift }
}

/** Whether this keydown sends the message. The send shortcut always sends. Plain Enter sends unless `sendKey` leaves it to add a line. */
export const sendsMessage = (event: Press, sendKey: SendKey) =>
  (sendKey === 'enter' && event.key === 'Enter' && !event.shiftKey) || matches(rowOf(live.table, 'send'), event, MAC)

export const sendsOpposite = (event: Press, sendKey: SendKey) => matches(oppositeRow(live.table, sendKey), event, MAC)

/** The keys that send one message the other way while Hermes works, or null with no send shortcut. */
export const useOppositeChord = (sendKey: SendKey): Chord | null => chordOf(oppositeRow(useShortcuts(), sendKey), MAC)

/** The keys that send, as the Send button's tooltip names them. */
export const useSendKeyLabel = (sendKey: SendKey): string | null => {
  const send = useChord('send')
  return sendKey === 'enter' ? 'Enter' : send?.shown ?? null
}
