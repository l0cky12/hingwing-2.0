import { describe, expect, it } from 'vitest'
import { recordQuickKeys, shownKeys } from '../src/renderer/setup/quick-keys'
import { holdWords } from '../src/renderer/setup/QuickEntryRows'
import type { Press } from '../src/renderer/shortcuts'

const press = (key: string, code: string, mods: Partial<Pick<Press, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {}): Press =>
  ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('recording the quick entry shortcut', () => {
  it('takes a chord by where its key sits, so a layout that types another letter there gives the same shortcut', () => {
    expect(recordQuickKeys(press(' ', 'Space', { ctrlKey: true, shiftKey: true }), false)).toEqual({ kind: 'take', accelerator: 'CommandOrControl+Shift+Space' })
    expect(recordQuickKeys(press('z', 'KeyY', { altKey: true }), false)).toEqual({ kind: 'take', accelerator: 'Alt+Y' })
    expect(recordQuickKeys(press('F9', 'F9'), false)).toEqual({ kind: 'take', accelerator: 'F9' })
    expect(recordQuickKeys(press('q', 'KeyQ', { metaKey: true }), false)).toEqual({ kind: 'take', accelerator: 'Super+Q' })
  })

  it('reads Command as the main modifier on a Mac, and Control as Control', () => {
    expect(recordQuickKeys(press('k', 'KeyK', { metaKey: true, ctrlKey: true }), true)).toEqual({ kind: 'take', accelerator: 'CommandOrControl+Control+K' })
  })

  it('waits through a modifier on its own, and cancels on a bare Escape', () => {
    expect(recordQuickKeys(press('Control', 'ControlLeft', { ctrlKey: true }), false)).toEqual({ kind: 'wait' })
    expect(recordQuickKeys(press('Escape', 'Escape'), false)).toEqual({ kind: 'cancel' })
  })

  it('refuses a key every app types with, and a key the desktop cannot name', () => {
    expect(recordQuickKeys(press('a', 'KeyA'), false)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('Ctrl, Alt or Super') })
    expect(recordQuickKeys(press('A', 'KeyA', { shiftKey: true }), false)).toMatchObject({ kind: 'reject' })
    expect(recordQuickKeys(press(';', 'Semicolon', { ctrlKey: true }), false)).toMatchObject({ kind: 'reject', reason: expect.stringContaining('letter, a number') })
  })

  it('shows a shortcut in the words of the platform', () => {
    expect(shownKeys('CommandOrControl+Shift+Space', false)).toBe('Ctrl+Shift+Space')
    expect(shownKeys('CommandOrControl+Alt+K', true)).toBe('Cmd+Option+K')
  })

  it('says whether the desktop took the shortcut', () => {
    const shown = { on: true, command: 'highwing --quick' }
    expect(holdWords({ ...shown, shortcut: null, hold: 'none' }, false)).toBe('No shortcut is set.')
    expect(holdWords({ ...shown, shortcut: 'Alt+Space', hold: 'held' }, false)).toBe('Press Alt+Space in any app to open it.')
    expect(holdWords({ ...shown, shortcut: 'Alt+Space', hold: 'refused' }, false)).toContain('didn’t let Highwing use Alt+Space')
  })
})
