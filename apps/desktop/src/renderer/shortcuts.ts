import type { Binding, KeyBindings, Mod, ShortcutId } from '../ipc-contract'

/** What a shortcut acts on, in the order the sheet and Settings list them. */
export const SECTIONS = ['Go to', 'Composer', 'Chat', 'Sidebar and panels', 'Windows', 'Zoom'] as const
export type Section = (typeof SECTIONS)[number]

/** Where a shortcut works, as the sheet and Settings word it. */
export const WHEN = { anywhere: 'Anywhere', chat: 'In a chat', botChat: 'In a bot chat', messageBox: 'In the message box', botMessageBox: 'In a bot chat’s message box', botMode: 'In bot mode', outsideSettings: 'Outside Settings' } as const
export type When = keyof typeof WHEN

export interface Shortcut {
  readonly id: ShortcutId
  readonly section: Section
  readonly label: string
  readonly mod: Mod
  readonly shift: boolean | 'any'
  /** The `KeyboardEvent.key` values it matches, letters in lowercase. None for a shortcut whose keys another one took. */
  readonly keys: readonly string[]
  /** The key cap the sheet draws after the modifiers. */
  readonly shown: string
  readonly when: When
  /** The keys on macOS when they differ, as where Option+letter types a character. */
  readonly mac: Pick<Shortcut, 'mod' | 'shift' | 'keys' | 'shown'> | null
}

const row = (id: ShortcutId, section: Section, label: string, mod: Mod, keys: string, shown: string, more: { shift?: boolean | 'any'; when?: When; mac?: Shortcut['mac'] } = {}): Shortcut =>
  ({ id, section, label, mod, shift: more.shift ?? false, keys: keys.split(' '), shown, when: more.when ?? 'anywhere', mac: more.mac ?? null })

export const SHORTCUTS: readonly Shortcut[] = [
  row('palette', 'Go to', 'Command palette', 'command', 'k', 'K'),
  row('bot', 'Go to', 'Open bot 1 to 9', 'command', '1 2 3 4 5 6 7 8 9', '1–9'),
  row('previousBot', 'Go to', 'Previous bot', 'alt', 'ArrowUp', '↑'),
  row('nextBot', 'Go to', 'Next bot', 'alt', 'ArrowDown', '↓'),
  row('cycleBot', 'Go to', 'Next bot, wrapping', 'ctrl', 'Tab', 'Tab'),
  row('cycleBotBack', 'Go to', 'Previous bot, wrapping', 'ctrl', 'Tab', 'Tab', { shift: true }),
  row('back', 'Go to', 'Back to the chat before', 'command', '[', '['),
  row('forward', 'Go to', 'Forward to the chat after', 'command', ']', ']'),
  row('focusComposer', 'Composer', 'Focus the message box', 'command', 'i', 'I', { when: 'chat' }),
  row('addSelection', 'Composer', 'Quote the selected text in the message box', 'command', 'l', 'L', { when: 'chat' }),
  row('send', 'Composer', 'Send the message, even when Enter adds a line', 'command', 'Enter', 'Enter', { when: 'messageBox' }),
  row('dictate', 'Composer', 'Start or stop dictation, or hold to talk', 'command', 'd', 'D', { when: 'botMessageBox' }),
  row('newChat', 'Chat', 'New chat', 'command', 'n', 'N', { when: 'chat' }),
  row('newGroup', 'Chat', 'New group chat', 'command', 'n', 'N', { shift: true, when: 'botMode' }),
  row('find', 'Chat', 'Find in chat', 'command', 'f', 'F', { when: 'chat' }),
  row('details', 'Sidebar and panels', 'Bot details', 'ctrlAlt', 'b', 'B', { when: 'botChat', mac: { mod: 'command', shift: true, keys: ['i'], shown: 'I' } }),
  row('compactSidebar', 'Sidebar and panels', 'Compact sidebar', 'command', 'b', 'B', { when: 'botMode' }),
  row('sidePanel', 'Sidebar and panels', 'Side panel', 'command', 'b', 'B', { shift: true, when: 'chat' }),
  row('settings', 'Windows', 'Settings', 'command', ',', ',', { when: 'outsideSettings' }),
  row('apps', 'Windows', 'Connectors', 'command', 'm', 'M', { shift: true, when: 'outsideSettings' }),
  row('tasks', 'Windows', 'Tasks', 'command', 't', 'T', { shift: true, when: 'outsideSettings' }),
  row('sheet', 'Windows', 'Keyboard shortcuts', 'command', '/', '/'),
  row('zoomIn', 'Zoom', 'Zoom in', 'command', '= +', '=', { shift: 'any' }),
  row('zoomOut', 'Zoom', 'Zoom out', 'command', '-', '-'),
  row('zoomReset', 'Zoom', 'Actual size', 'command', '0', '0')
]

export type Press = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

const LETTER = /^[a-z]$/
const DIGIT = /^[0-9]$/

/** The key of a digit or the comma by its place, for a layout where it types something else, as AZERTY's digit row does. */
const codeOf = (key: string): string | null => (DIGIT.test(key) ? `Digit${key}` : key === ',' ? 'Comma' : null)

/** `byPlace` also reads a key by its place, which `shortcutOf` tries only after no row takes the key as typed. */
function keyMatches({ keys }: Shortcut, { key, code }: Press, byPlace: boolean): boolean {
  const typed = key.length === 1 ? key.toLowerCase() : key
  if (keys.includes(typed)) return true
  if (!byPlace) return false
  const letter = keys.find(held => LETTER.test(held))
  // A layout whose key types no Latin letter is read by the key's place.
  if (letter !== undefined) return !LETTER.test(typed) && code === `Key${letter.toUpperCase()}`
  return keys.some(held => codeOf(held) === code)
}

/** The shortcut as it is pressed on this platform. */
export const onPlatform = (shortcut: Shortcut, mac: boolean): Shortcut => (mac && shortcut.mac !== null ? { ...shortcut, ...shortcut.mac } : shortcut)

export function matches(row: Shortcut, press: Press, mac: boolean, byPlace = true): boolean {
  const shortcut = onPlatform(row, mac)
  const { mod, shift } = shortcut
  if (press.altKey !== (mod === 'alt' || mod === 'ctrlAlt') || (shift !== 'any' && press.shiftKey !== shift)) return false
  const [held, other] = mod === 'command' && mac ? [press.metaKey, press.ctrlKey] : [press.ctrlKey, press.metaKey]
  return (mod === 'alt' ? !held : held) && !other && keyMatches(shortcut, press, byPlace)
}

const digitOf = ({ key, code }: Press): number => Number(DIGIT.test(key) ? key : code.slice('Digit'.length))

/** The shortcut a key press is in `table`, with the digit it names for `bot`. */
export function shortcutOf(press: Press, table: readonly Shortcut[], mac: boolean): { readonly id: ShortcutId; readonly digit: number | null } | null {
  // On AZERTY, Ctrl+- types `-` on the 6 key: zoom out takes it before Open bot reads the 6 by its place.
  const hit = table.find(shortcut => matches(shortcut, press, mac, false)) ?? table.find(shortcut => matches(shortcut, press, mac))
  return hit === undefined ? null : { id: hit.id, digit: hit.id === 'bot' ? digitOf(press) : null }
}

export const rowOf = (table: readonly Shortcut[], id: ShortcutId): Shortcut => table.find(shortcut => shortcut.id === id)!

const CAPS: { readonly [key: string]: string } = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', ' ': 'Space' }
const capOf = (key: string): string => CAPS[key] ?? (key.length === 1 ? key.toUpperCase() : key)

export function bound(row: Shortcut, binding: Binding | null | undefined): Shortcut {
  if (binding === undefined) return row
  if (binding === null) return { ...row, keys: [] }
  const { mod, shift, key } = binding
  return row.id === 'bot' ? { ...row, mod, shift } : { ...row, mod, shift, keys: [key], shown: capOf(key) }
}

/** The shortcuts as they are pressed on this platform, with the person's own bindings over the defaults. */
export const shortcutsFor = (bindings: KeyBindings, mac: boolean): readonly Shortcut[] =>
  SHORTCUTS.map(shortcut => bound({ ...onPlatform(shortcut, mac), mac: null }, bindings[shortcut.id]))

/** None for a shortcut with no keys. */
export function capsOf(row: Shortcut, mac: boolean): readonly string[] {
  const { mod, shift, keys, shown } = onPlatform(row, mac)
  if (keys.length === 0) return []
  const alt = mac ? '⌥' : 'Alt'
  const modifiers = mod === 'alt' ? [alt] : mod === 'ctrlAlt' ? ['Ctrl', alt] : [mod === 'command' && mac ? '⌘' : 'Ctrl']
  return [...modifiers, ...(shift === true ? [mac ? '⇧' : 'Shift'] : []), shown]
}

/** How a shortcut reads in a tooltip, and in `aria-keyshortcuts`. */
export interface Chord { readonly shown: string; readonly aria: string }

const SYMBOLS = new Set(['⌘', '⇧', '⌥'])
const ARIA_KEYS: { readonly [key: string]: string } = { '+': 'Plus', ' ': 'Space' }
const ariaOf = (key: string): string => ARIA_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key)

/** Null for a shortcut with no keys. */
export function chordOf(row: Shortcut, mac: boolean): Chord | null {
  const caps = capsOf(row, mac)
  if (caps.length === 0) return null
  const { mod, shift, keys } = onPlatform(row, mac)
  const held = [...(mod === 'alt' ? [] : [mod === 'command' && mac ? 'Meta' : 'Control']), ...(mod === 'alt' || mod === 'ctrlAlt' ? ['Alt'] : []), ...(shift === true ? ['Shift'] : [])]
  return {
    shown: caps.map((cap, at) => (at === 0 || (mac && SYMBOLS.has(caps[at - 1]!)) ? cap : `+${cap}`)).join(''),
    aria: keys.map(key => [...held, ariaOf(key)].join('+')).join(' ')
  }
}

/** The item `by` places from `current` in sidebar order. With none current, forward is the first and back the last. */
export function botBeside<T>(order: readonly T[], current: T | null, by: -1 | 1, wrap: boolean): T | null {
  const at = current === null ? -1 : order.indexOf(current)
  if (at === -1) return order.at(by === 1 ? 0 : -1) ?? null
  const next = at + by
  return order[wrap ? (next + order.length) % order.length : next] ?? null
}

/** While a modal dialog is open it owns the keyboard, and Escape is its own. */
export const modalOpen = (): boolean => document.querySelector('dialog:modal') !== null

/** Shown, and not under Settings, which keeps the window drawn and inert beneath it. A key the element listens for means nothing there. */
export const inFront = (element: Element | null | undefined): boolean => element?.checkVisibility() === true && element.closest('[inert]') === null
