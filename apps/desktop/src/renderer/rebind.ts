import type { Binding, KeyBindings, Mod, ShortcutId } from '../ipc-contract'
import { bound, chordOf, matches, onPlatform, rowOf, shortcutOf, SHORTCUTS, type Press, type Shortcut } from './shortcuts'

/** What one key press does while Settings records a shortcut. */
export type Recorded =
  /** A modifier on its own. Recording goes on. */
  | { readonly kind: 'wait' }
  | { readonly kind: 'cancel' }
  /** A chord Highwing will not take. Recording goes on. */
  | { readonly kind: 'reject'; readonly reason: string }
  | { readonly kind: 'conflict'; readonly binding: Binding; readonly others: readonly ShortcutId[] }
  | { readonly kind: 'bind'; readonly binding: Binding }

const WAIT: Recorded = { kind: 'wait' }
const CANCEL: Recorded = { kind: 'cancel' }
const reject = (reason: string): Recorded => ({ kind: 'reject', reason })

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper', 'Fn', 'CapsLock'])
const UNUSABLE_KEYS = new Set(['Dead', 'Unidentified', 'Process'])
const LETTER = /^[a-z]$/
const BOT_DIGIT = /^[1-9]$/

/** What each chord the system or a text field needs is kept for, by mod, Shift and key. */
const KEPT: { readonly [chord: string]: string } = {
  'command c': 'copy', 'command v': 'paste', 'command shift v': 'pasting as plain text', 'command x': 'cut', 'command z': 'undo', 'command shift z': 'redo',
  'command y': 'redo', 'command a': 'select all', 'command Insert': 'copy'
}
const KEPT_ON: { readonly [Platform in 'mac' | 'other']: { readonly [chord: string]: string } } = {
  mac: { 'command q': 'quitting', 'command w': 'closing the window', 'command h': 'hiding Highwing' },
  other: { 'alt F4': 'closing the window' }
}
/** With any modifier these move through or delete text, by word or line, and Alt with an arrow moves between attachments. */
const TEXT_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete', 'Home', 'End'])
const keptFor = ({ mod, shift, key }: Binding, mac: boolean): string | undefined => {
  if (TEXT_KEYS.has(key)) return 'moving through and deleting text'
  const chord = `${mod}${shift ? ' shift' : ''} ${key}`
  return KEPT[chord] ?? KEPT_ON[mac ? 'mac' : 'other'][chord]
}

/** The send shortcut with Shift turned around, which sends one message the other way while a bot works. It is no row of its own. */
const twinOf = (send: Shortcut): Shortcut | null => (send.shift === 'any' || send.keys.length === 0 ? null : { ...send, shift: !send.shift })

const keptOf = ({ mod, shift, keys }: Shortcut, mac: boolean): string | undefined =>
  keys.map(key => keptFor({ mod, shift: shift === true, key }, mac)).find(reason => reason !== undefined)

/**
 * Why `candidate` cannot be the keys of `id`, whether recorded or a reset: a chord the system or a text field keeps, or one the send
 * keys' Shift twin needs. A clash with another row is no refusal; the person may replace that one.
 */
export function refusal(id: ShortcutId, candidate: Shortcut, table: readonly Shortcut[], mac: boolean): string | undefined {
  const kept = keptOf(candidate, mac)
  if (kept !== undefined) return `${chordOf(candidate, mac)?.shown} is kept for ${kept}. Try another.`
  if (id === 'send') {
    const twin = twinOf(candidate)
    if (twin === null) return undefined
    const twinKept = keptOf(twin, mac)
    const taken = twinKept === undefined ? clashes(id, twin, table, mac)[0] : undefined
    const owner = twinKept === undefined ? (taken === undefined ? undefined : `already ${rowOf(table, taken).label}`) : `kept for ${twinKept}`
    return owner === undefined ? undefined : `${chordOf(twin, mac)?.shown} would send one message the other way, but it is ${owner}. Try another.`
  }
  const twin = twinOf(rowOf(table, 'send'))
  return twin !== null && pressesOf(candidate, mac).some(press => matches(twin, press, mac)) ? `${chordOf(candidate, mac)?.shown} sends one message the other way while a bot works. Try another.` : undefined
}

/** The modifier a press holds, null for none, or `unnamed` for a mix no shortcut can name. */
function modOf({ ctrlKey, metaKey, altKey }: Press, mac: boolean): Mod | null | 'unnamed' {
  if (metaKey) return mac && !ctrlKey && !altKey ? 'command' : 'unnamed'
  if (ctrlKey) return altKey ? 'ctrlAlt' : mac ? 'ctrl' : 'command'
  return altKey ? 'alt' : null
}

/**
 * The key as a binding names it: a letter by its place when the layout types no letter there, as Option does on macOS. A digit is read
 * by its place only for Open bot, which keeps its digits. Elsewhere the key as typed wins, as `shortcutOf` matches it, so on AZERTY
 * Ctrl+- is `-` and not the 6 it sits on.
 */
function keyOf({ key, code }: Press, digitByPlace: boolean): string {
  const letter = /^Key([A-Z])$/.exec(code)?.[1]
  if (letter !== undefined && !LETTER.test(key.toLowerCase())) return letter.toLowerCase()
  const digit = /^Digit([0-9])$/.exec(code)?.[1]
  if (digit !== undefined && digitByPlace) return digit
  return key.length === 1 ? key.toLowerCase() : key
}

const defaultOf = (id: ShortcutId, mac: boolean): Shortcut => ({ ...onPlatform(rowOf(SHORTCUTS, id), mac), mac: null })

/** The presses a shortcut answers to, one for each key, and both with and without Shift where Shift does not matter. */
const pressesOf = ({ mod, shift, keys }: Shortcut, mac: boolean): readonly Press[] =>
  keys.flatMap(key => (shift === 'any' ? [false, true] : [shift]).map(shiftKey => ({
    key, code: '', shiftKey,
    ctrlKey: mod === 'ctrl' || mod === 'ctrlAlt' || (mod === 'command' && !mac), metaKey: mod === 'command' && mac, altKey: mod === 'alt' || mod === 'ctrlAlt'
  })))

/** The shortcuts of `table` other than `id` that a press of `candidate` would set off. */
export const clashes = (id: ShortcutId, candidate: Shortcut, table: readonly Shortcut[], mac: boolean): readonly ShortcutId[] =>
  table.filter(row => row.id !== id && pressesOf(candidate, mac).some(press => matches(row, press, mac))).map(row => row.id)

/** The row of `id` with `next` in place of its default keys. */
export const withBinding = (id: ShortcutId, next: Binding | 'default', mac: boolean): Shortcut => (next === 'default' ? defaultOf(id, mac) : bound(defaultOf(id, mac), next))

export function recordPress(id: ShortcutId, press: Press, table: readonly Shortcut[], mac: boolean): Recorded {
  if (MODIFIER_KEYS.has(press.key)) return WAIT
  if (press.key === 'Escape') return CANCEL
  if (UNUSABLE_KEYS.has(press.key)) return reject('That key can’t be part of a shortcut. Try another.')
  const mod = modOf(press, mac)
  if (mod === null) return reject(mac ? 'Hold ⌘, Control or Option too. A key on its own types text.' : 'Hold Ctrl or Alt too. A key on its own types text.')
  if (mod === 'unnamed') return reject(mac ? 'Use ⌘ on its own, or Control and Option without ⌘.' : 'The Windows or Super key belongs to the system. Use Ctrl or Alt.')
  const binding: Binding = { mod, shift: press.shiftKey, key: keyOf(press, id === 'bot') }
  if (id === 'bot' && !BOT_DIGIT.test(binding.key)) return reject('Open bot 1 to 9 keeps its digits. Hold the new modifiers and press a digit from 1 to 9.')
  const candidate = withBinding(id, binding, mac)
  const refused = refusal(id, candidate, table, mac)
  if (refused !== undefined) return reject(refused)
  // And the row the press itself sets off today: by the key's place, as Ctrl+& does Open bot 1 on AZERTY, which no typed key shows.
  const fired = shortcutOf(press, table.filter(row => row.id !== id), mac)?.id
  const hit = new Set([...clashes(id, candidate, table, mac), ...(fired === undefined ? [] : [fired])])
  const others = table.map(row => row.id).filter(other => hit.has(other))
  return others.length === 0 ? { kind: 'bind', binding } : { kind: 'conflict', binding, others }
}

/**
 * The bindings after `id` takes `next`, with each of `replacing` left with no keys. A binding that presses the same as the default is
 * stored as no binding, so Ctrl+= recorded for zoom in keeps the + its default also answers to.
 */
export function rebound(bindings: KeyBindings, id: ShortcutId, next: Binding | 'default', replacing: readonly ShortcutId[], mac: boolean): KeyBindings {
  const own = defaultOf(id, mac)
  const isDefault = next === 'default' || pressesOf(bound(own, next), mac).every(press => matches(own, press, mac))
  const kept = Object.entries(bindings).filter(([held]) => held !== id)
  return Object.fromEntries([...kept, ...(isDefault ? [] : [[id, next]]), ...replacing.map(other => [other, null])]) as KeyBindings
}
