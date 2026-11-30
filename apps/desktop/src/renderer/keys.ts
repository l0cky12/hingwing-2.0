import type { SendKey, ShortcutId } from '../ipc-contract'
import { SHORTCUTS, shortcutOf } from './shortcuts'

export const MAC = navigator.userAgent.includes('Mac')

export const isShortcut = (event: KeyboardEvent, id: ShortcutId) => shortcutOf(event, SHORTCUTS, MAC)?.id === id

export const COMMAND_KEY = MAC ? '⌘' : 'Ctrl'

export const connectorsKeys = () => (MAC ? { shown: '⌘⇧M', aria: 'Meta+Shift+M' } : { shown: 'Ctrl+Shift+M', aria: 'Control+Shift+M' })

/** Ctrl+Alt+B, or Cmd+Shift+I on macOS, where Option+B types a character. */
export const detailsKeys = (mac: boolean) => (mac ? { shown: '⌘⇧I', aria: 'Meta+Shift+I' } : { shown: 'Ctrl+Alt+B', aria: 'Control+Alt+B' })

/** Ctrl+Comma, or Cmd+Comma on macOS. A letter chord cannot name the comma key. */
export const isSettingsChord = (event: KeyboardEvent) =>
  !event.repeat && !event.isComposing && !event.altKey && !event.shiftKey
  && (event.key === ',' || event.code === 'Comma')
  && (MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)

/** Whether this keydown sends the message. Ctrl+Enter, or Cmd+Enter on macOS, always sends. Plain Enter sends unless `sendKey` leaves it to add a line. */
export const sendsMessage = (event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>, sendKey: SendKey) =>
  event.key === 'Enter' && (sendKey === 'enter' ? !event.shiftKey : shortcutOf(event, SHORTCUTS, MAC)?.id === 'send')

/**
 * Whether this keydown sends one message the other way while Hermes works: Ctrl+Enter, or Cmd+Enter on macOS, where Enter sends,
 * and the same with Shift where that chord is the send key.
 */
export const sendsOpposite = (event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>, sendKey: SendKey) =>
  event.key === 'Enter' && !event.altKey && event.shiftKey === (sendKey === 'modEnter') && (MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)

export const OPPOSITE_KEY: { readonly [K in SendKey]: { readonly shown: string; readonly aria: string } } = {
  enter: { shown: `${COMMAND_KEY}+Enter`, aria: MAC ? 'Meta+Enter' : 'Control+Enter' },
  modEnter: { shown: `${COMMAND_KEY}+Shift+Enter`, aria: MAC ? 'Meta+Shift+Enter' : 'Control+Shift+Enter' }
}

export const SEND_KEY_LABEL: { readonly [K in SendKey]: string } = { enter: 'Enter', modEnter: `${COMMAND_KEY}+Enter` }
