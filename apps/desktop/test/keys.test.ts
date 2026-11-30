import { afterEach, describe, expect, it } from 'vitest'
import type { Bridge, KeyBindings, Push } from '../src/ipc-contract'
import { isSettingsChord, isShortcut, liveShortcuts, MAC, sendsMessage, sendsOpposite, watchKeyBindings } from '../src/renderer/keys'
import { capsOf, rowOf } from '../src/renderer/shortcuts'

const chord = (over: Partial<KeyboardEvent> = {}): KeyboardEvent => ({
  key: ',',
  code: 'Comma',
  repeat: false,
  isComposing: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ctrlKey: true,
  ...over
} as KeyboardEvent)

describe('Ctrl+Comma', () => {
  it('is the Settings chord', () => {
    expect(isSettingsChord(chord())).toBe(true)
    expect(isSettingsChord(chord({ key: 'a', code: 'Comma' }))).toBe(true)
  })

  it.each([
    ['Shift', { shiftKey: true }],
    ['Alt', { altKey: true }],
    ['a letter', { key: 'k', code: 'KeyK' }],
    ['a key repeat', { repeat: true }],
    ['a composition', { isComposing: true }],
    ['no Ctrl', { ctrlKey: false }]
  ] as const)('ignores %s', (_what, over) => {
    expect(isSettingsChord(chord(over))).toBe(false)
  })
})

const press = (more: Partial<Record<'key' | 'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey', boolean | string>> = {}) =>
  ({ key: 'Enter', code: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...more }) as Parameters<typeof sendsMessage>[0]
const MOD = MAC ? { metaKey: true } : { ctrlKey: true }
const OTHER_MOD = MAC ? { ctrlKey: true } : { metaKey: true }

describe('which key sends', () => {
  it('sends on Enter and leaves Shift+Enter for a new line when Enter sends', () => {
    expect(sendsMessage(press(), 'enter')).toBe(true)
    expect(sendsMessage(press({ shiftKey: true }), 'enter')).toBe(false)
  })

  it('sends on no other key when Enter sends', () => {
    expect(sendsMessage(press({ key: 'a' }), 'enter')).toBe(false)
    expect(sendsMessage(press({ key: 'Tab' }), 'enter')).toBe(false)
  })

  it('sends on the command key with Enter, and leaves plain Enter for a new line, when the command key sends', () => {
    expect(sendsMessage(press(MOD), 'modEnter')).toBe(true)
    expect(sendsMessage(press(), 'modEnter')).toBe(false)
  })

  it('does not send on Shift, Alt or the other platform modifier added to the command key', () => {
    expect(sendsMessage(press({ ...MOD, shiftKey: true }), 'modEnter')).toBe(false)
    expect(sendsMessage(press({ ...MOD, altKey: true }), 'modEnter')).toBe(false)
    expect(sendsMessage(press({ ...MOD, ...OTHER_MOD }), 'modEnter')).toBe(false)
    expect(sendsMessage(press(OTHER_MOD), 'modEnter')).toBe(false)
  })

  it('sends on no other key when the command key sends', () => {
    expect(sendsMessage(press({ ...MOD, key: 'a' }), 'modEnter')).toBe(false)
  })

})

describe('the key bindings main pushes', () => {
  const pushed: ((push: Push<'keyBindings'>) => void)[] = []
  const watch = ((topic: string, onPush: (push: Push<'keyBindings'>) => void) => {
    expect(topic).toBe('keyBindings')
    pushed.push(onPush)
    return () => {}
  }) as Bridge['watch']
  const push = (full: KeyBindings) => pushed.at(-1)!({ topic: 'keyBindings', rev: pushed.length, full })
  const ctrl = (key: string, more: Partial<Record<'shiftKey' | 'altKey', boolean>> = {}) => ({ key, code: '', ctrlKey: !MAC, metaKey: MAC, altKey: false, shiftKey: false, ...more })

  afterEach(() => push({}))

  it('rebind every listener at once, with no restart', () => {
    watchKeyBindings(watch)
    expect(isShortcut(ctrl('k'), 'palette')).toBe(true)
    push({ palette: { mod: 'command', shift: false, key: 'l' }, addSelection: null })
    expect(isShortcut(ctrl('l'), 'palette')).toBe(true)
    expect(isShortcut(ctrl('k'), 'palette')).toBe(false)
    expect(isShortcut(ctrl('l'), 'addSelection')).toBe(false)
    expect(capsOf(rowOf(liveShortcuts(), 'palette'), MAC)).toEqual([MAC ? '⌘' : 'Ctrl', 'L'])
  })

  it('move the Settings chord', () => {
    watchKeyBindings(watch)
    push({ settings: { mod: 'command', shift: false, key: '.' } })
    expect(isSettingsChord(chord({ key: '.', code: 'Period' }))).toBe(true)
    expect(isSettingsChord(chord())).toBe(false)
  })

  it('send with the new send shortcut, and send the other way with it, or with Shift turned around where it is the send key', () => {
    watchKeyBindings(watch)
    push({ send: { mod: 'command', shift: false, key: 'j' } })
    expect(sendsMessage(ctrl('j'), 'modEnter')).toBe(true)
    expect(sendsMessage(ctrl('Enter'), 'modEnter')).toBe(false)
    expect(sendsMessage(press(), 'enter'), 'plain Enter still sends where Enter sends').toBe(true)
    expect(sendsOpposite(ctrl('j'), 'enter')).toBe(true)
    expect(sendsOpposite(ctrl('J', { shiftKey: true }), 'modEnter')).toBe(true)
    expect(sendsOpposite(ctrl('Enter'), 'enter')).toBe(false)
  })
})
