import { isAccelerator } from '../../ipc-contract'
import type { Press } from '../shortcuts'

/** What one key press does while Settings records the quick entry shortcut. */
export type QuickRecorded =
  | { readonly kind: 'wait' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'reject'; readonly reason: string }
  | { readonly kind: 'take'; readonly accelerator: string }

const NAMED: { readonly [code: string]: string } = {
  Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete'
}
const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper'])

/** The key by its place on the keyboard, as the desktop registers it, so a layout that types another letter there still matches. */
function keyOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code)?.[1]
  if (letter !== undefined) return letter
  const digit = /^Digit(\d)$/.exec(code)?.[1]
  if (digit !== undefined) return digit
  if (/^F(?:[1-9]|1\d|2[0-4])$/.test(code)) return code
  return NAMED[code] ?? null
}

export function recordQuickKeys(press: Press, mac: boolean): QuickRecorded {
  const modded = press.ctrlKey || press.metaKey || press.altKey || press.shiftKey
  if (press.key === 'Escape' && !modded) return { kind: 'cancel' }
  if (MODIFIERS.has(press.key)) return { kind: 'wait' }
  const key = keyOf(press.code)
  if (key === null) return { kind: 'reject', reason: 'Highwing can’t use that key here. Try a letter, a number, Space or a function key.' }
  const mods = [
    (mac ? press.metaKey : press.ctrlKey) && 'CommandOrControl',
    mac && press.ctrlKey && 'Control',
    press.altKey && 'Alt',
    press.shiftKey && 'Shift',
    !mac && press.metaKey && 'Super'
  ].filter(mod => mod !== false)
  const accelerator = [...mods, key].join('+')
  return isAccelerator(accelerator)
    ? { kind: 'take', accelerator }
    : { kind: 'reject', reason: `Add ${mac ? 'Command, Control or Option' : 'Ctrl, Alt or Super'}, so the shortcut doesn’t take a key every app types with.` }
}

const SHOWN: { readonly [Platform in 'mac' | 'other']: { readonly [mod: string]: string } } = {
  mac: { CommandOrControl: 'Cmd', Control: 'Ctrl', Alt: 'Option', Super: 'Cmd' },
  other: { CommandOrControl: 'Ctrl', Control: 'Ctrl', Alt: 'Alt', Super: 'Super' }
}

/** An accelerator as a person reads it on this platform, as `Ctrl+Shift+Space`. */
export const shownKeys = (accelerator: string, mac: boolean): string =>
  accelerator.split('+').map(part => SHOWN[mac ? 'mac' : 'other'][part] ?? part).join('+')
