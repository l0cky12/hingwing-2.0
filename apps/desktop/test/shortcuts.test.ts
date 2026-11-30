import { describe, expect, it } from 'vitest'
import { SHORTCUT_IDS } from '../src/ipc-contract'
import { botBeside, capsOf, chordOf, matches, onPlatform, rowOf, SECTIONS, SHORTCUTS, shortcutOf, shortcutsFor, type Shortcut } from '../src/renderer/shortcuts'

interface Press { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

const press = (key: string, mods: Partial<Omit<Press, 'key' | 'code'>> = {}, code = ''): Press =>
  ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

/** The press that is this shortcut on this platform, with `key` the first one it matches. */
const pressOf = (row: Shortcut, mac: boolean, key = onPlatform(row, mac).keys[0] ?? ''): Press => {
  const shortcut = onPlatform(row, mac)
  return press(key, {
    ctrlKey: shortcut.mod === 'ctrl' || shortcut.mod === 'ctrlAlt' || (shortcut.mod === 'command' && !mac),
    metaKey: shortcut.mod === 'command' && mac,
    altKey: shortcut.mod === 'alt' || shortcut.mod === 'ctrlAlt',
    shiftKey: shortcut.shift === true
  })
}

const byId = (id: Shortcut['id']) => SHORTCUTS.find(shortcut => shortcut.id === id)!

describe.each([false, true])('the shortcut table (mac: %s)', mac => {
  it.each(SHORTCUTS.map(shortcut => [shortcut.id, shortcut] as const))('%s matches its own key press', (id, shortcut) => {
    for (const key of onPlatform(shortcut, mac).keys) {
      expect(shortcutOf(pressOf(shortcut, mac, key), SHORTCUTS, mac)?.id).toBe(id)
    }
  })

  it('reads the digit of Cmd or Ctrl and 1 to 9', () => {
    expect(shortcutOf(pressOf(byId('bot'), mac, '1'), SHORTCUTS, mac)).toEqual({ id: 'bot', digit: 1 })
    expect(shortcutOf(pressOf(byId('bot'), mac, '9'), SHORTCUTS, mac)).toEqual({ id: 'bot', digit: 9 })
    expect(shortcutOf(pressOf(byId('bot'), mac, '0'), SHORTCUTS, mac)?.id).toBe('zoomReset')
  })

  it('keeps Ctrl+Tab on Ctrl, and Shift turns it around', () => {
    expect(shortcutOf(press('Tab', { ctrlKey: true }), SHORTCUTS, mac)).toEqual({ id: 'cycleBot', digit: null })
    expect(shortcutOf(press('Tab', { ctrlKey: true, shiftKey: true }), SHORTCUTS, mac)).toEqual({ id: 'cycleBotBack', digit: null })
    expect(shortcutOf(press('Tab', { metaKey: true }), SHORTCUTS, mac)).toBeNull()
  })

  it('tells Shift+N, a group chat, from N, a chat', () => {
    expect(shortcutOf(pressOf(byId('newChat'), mac, 'n'), SHORTCUTS, mac)?.id).toBe('newChat')
    expect(shortcutOf({ ...pressOf(byId('newChat'), mac, 'N'), shiftKey: true }, SHORTCUTS, mac)?.id).toBe('newGroup')
  })

  it('takes Alt+Arrow only without Ctrl, Cmd or Shift', () => {
    expect(shortcutOf(press('ArrowUp', { altKey: true }), SHORTCUTS, mac)?.id).toBe('previousBot')
    expect(shortcutOf(press('ArrowDown', { altKey: true }), SHORTCUTS, mac)?.id).toBe('nextBot')
    expect(shortcutOf(press('ArrowDown', { altKey: true, ctrlKey: true }), SHORTCUTS, mac)).toBeNull()
    expect(shortcutOf(press('ArrowDown', { altKey: true, metaKey: true }), SHORTCUTS, mac)).toBeNull()
    expect(shortcutOf(press('ArrowDown', { altKey: true, shiftKey: true }), SHORTCUTS, mac)).toBeNull()
  })

  it('zooms in on = and on + with or without Shift', () => {
    expect(shortcutOf(pressOf(byId('zoomIn'), mac, '='), SHORTCUTS, mac)?.id).toBe('zoomIn')
    expect(shortcutOf({ ...pressOf(byId('zoomIn'), mac, '+'), shiftKey: true }, SHORTCUTS, mac)?.id).toBe('zoomIn')
  })

  it('matches nothing with the wrong modifiers', () => {
    expect(shortcutOf(press('k', { altKey: true, ctrlKey: true, metaKey: mac }), SHORTCUTS, mac)).toBeNull()
    expect(shortcutOf(press('k', { ctrlKey: true, metaKey: true }), SHORTCUTS, mac)).toBeNull()
    expect(shortcutOf(press('k', { ctrlKey: true, shiftKey: true }), SHORTCUTS, mac)).toBeNull()
    expect(shortcutOf(press('k'), SHORTCUTS, mac)).toBeNull()
  })

  it('reads a letter by the key when the layout types a Latin one, and by its place when it does not', () => {
    expect(shortcutOf({ ...pressOf(byId('palette'), mac, 'л'), code: 'KeyK' }, SHORTCUTS, mac)?.id).toBe('palette')
    expect(shortcutOf({ ...pressOf(byId('palette'), mac, 'л'), code: 'KeyJ' }, SHORTCUTS, mac)).toBeNull()
    expect(shortcutOf({ ...pressOf(byId('palette'), mac, 'j'), code: 'KeyK' }, SHORTCUTS, mac)).toBeNull()
  })

  it('never lets two rows match one press', () => {
    const keys = [...new Set(SHORTCUTS.flatMap(shortcut => shortcut.keys)), 'A', 'N', 'Tab', 'Enter']
    for (const key of keys) {
      for (let bits = 0; bits < 16; bits++) {
        const one = press(key, { ctrlKey: (bits & 1) !== 0, metaKey: (bits & 2) !== 0, altKey: (bits & 4) !== 0, shiftKey: (bits & 8) !== 0 })
        expect(SHORTCUTS.filter(shortcut => matches(shortcut, one, mac)).length, `${key} ${bits}`).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('Cmd on macOS and Ctrl elsewhere', () => {
  it('reads Ctrl+K elsewhere and Cmd+K on macOS only', () => {
    expect(shortcutOf(press('k', { ctrlKey: true }), SHORTCUTS, false)?.id).toBe('palette')
    expect(shortcutOf(press('k', { metaKey: true }), SHORTCUTS, false)).toBeNull()
    expect(shortcutOf(press('k', { metaKey: true }), SHORTCUTS, true)?.id).toBe('palette')
    expect(shortcutOf(press('k', { ctrlKey: true }), SHORTCUTS, true)).toBeNull()
  })

  it('reads Ctrl+1 elsewhere and Cmd+1 on macOS as digit 1', () => {
    expect(shortcutOf(press('1', { ctrlKey: true }), SHORTCUTS, false)).toEqual({ id: 'bot', digit: 1 })
    expect(shortcutOf(press('1', { metaKey: true }), SHORTCUTS, true)).toEqual({ id: 'bot', digit: 1 })
  })
})

describe('capsOf', () => {
  it('draws Cmd on macOS and Ctrl elsewhere', () => {
    expect(capsOf(byId('palette'), true)).toEqual(['⌘', 'K'])
    expect(capsOf(byId('palette'), false)).toEqual(['Ctrl', 'K'])
  })

  it('draws Ctrl+Tab with Ctrl on macOS too', () => {
    expect(capsOf(byId('cycleBot'), true)).toEqual(['Ctrl', 'Tab'])
    expect(capsOf(byId('cycleBotBack'), false)).toEqual(['Ctrl', 'Shift', 'Tab'])
  })

  it('draws Alt, Shift and the digits', () => {
    expect(capsOf(byId('nextBot'), false)).toEqual(['Alt', '↓'])
    expect(capsOf(byId('nextBot'), true)).toEqual(['⌥', '↓'])
    expect(capsOf(byId('newGroup'), true)).toEqual(['⌘', '⇧', 'N'])
    expect(capsOf(byId('bot'), false)).toEqual(['Ctrl', '1–9'])
  })

  it('marks the group chat shortcut as bot mode only', () => {
    expect(byId('newGroup').when).toBe('botMode')
  })

  it('names what Ctrl+B does in each mode, with one row for the key', () => {
    const row = byId('compactSidebar')
    expect(row.label).toBe('Compact the sidebar (bot mode) or hide the chat list (chat mode)')
    expect(row.when).toBe('anywhere')
    expect(capsOf(row, false)).toEqual(['Ctrl', 'B'])
  })
})

describe('a person’s own bindings', () => {
  it('has one default row for each shortcut id', () => {
    expect(SHORTCUTS.map(({ id }) => id).sort()).toEqual([...SHORTCUT_IDS].sort())
  })

  it('answers to the new chord and no longer to the old one', () => {
    const table = shortcutsFor({ palette: { mod: 'command', shift: false, key: 'j' } }, false)
    expect(shortcutOf(press('j', { ctrlKey: true }), table, false)?.id).toBe('palette')
    expect(shortcutOf(press('k', { ctrlKey: true }), table, false)).toBeNull()
    expect(capsOf(rowOf(table, 'palette'), false)).toEqual(['Ctrl', 'J'])
  })

  it('leaves a shortcut with no keys matching nothing and drawing nothing', () => {
    const table = shortcutsFor({ addSelection: null }, false)
    expect(shortcutOf(press('l', { ctrlKey: true }), table, false)).toBeNull()
    expect(capsOf(rowOf(table, 'addSelection'), false)).toEqual([])
    expect(chordOf(rowOf(table, 'addSelection'), false)).toBeNull()
  })

  it('puts a binding of the details shortcut over its macOS keys', () => {
    const table = shortcutsFor({ details: { mod: 'ctrl', shift: false, key: 'd' } }, true)
    expect(shortcutOf(press('d', { ctrlKey: true }), table, true)?.id).toBe('details')
    expect(shortcutOf(press('i', { metaKey: true, shiftKey: true }), table, true)).toBeNull()
  })

  it('changes only the modifiers of Open bot, and keeps the digits 1 to 9', () => {
    const table = shortcutsFor({ bot: { mod: 'alt', shift: true, key: '4' } }, false)
    expect(shortcutOf(press('1', { altKey: true, shiftKey: true }), table, false)).toEqual({ id: 'bot', digit: 1 })
    expect(shortcutOf(press('9', { altKey: true, shiftKey: true }), table, false)).toEqual({ id: 'bot', digit: 9 })
    expect(shortcutOf(press('1', { ctrlKey: true }), table, false)).toBeNull()
    expect(capsOf(rowOf(table, 'bot'), false)).toEqual(['Alt', 'Shift', '1–9'])
  })

  it('draws a recorded key the way a key cap reads', () => {
    const table = shortcutsFor({ palette: { mod: 'command', shift: false, key: ' ' }, find: { mod: 'alt', shift: false, key: 'ArrowLeft' } }, false)
    expect(chordOf(rowOf(table, 'palette'), false)).toEqual({ shown: 'Ctrl+Space', aria: 'Control+Space' })
    expect(chordOf(rowOf(table, 'find'), false)).toEqual({ shown: 'Alt+←', aria: 'Alt+ArrowLeft' })
  })
})

describe('keys read by their place', () => {
  it('reads a digit by its place where the layout types another character there, as AZERTY does', () => {
    expect(shortcutOf(press('&', { ctrlKey: true }, 'Digit1'), SHORTCUTS, false)).toEqual({ id: 'bot', digit: 1 })
    expect(shortcutOf(press('!', { ctrlKey: true, shiftKey: true }, 'Digit8'), shortcutsFor({ bot: { mod: 'command', shift: true, key: '1' } }, false), false)).toEqual({ id: 'bot', digit: 8 })
    expect(shortcutOf(press('à', { ctrlKey: true }, 'Digit0'), SHORTCUTS, false)?.id).toBe('zoomReset')
    expect(shortcutOf(press('-', { ctrlKey: true }, 'Digit6'), SHORTCUTS, false)?.id).toBe('zoomOut')
    expect(shortcutOf(press('_', { ctrlKey: true }, 'Digit8'), SHORTCUTS, false)).toEqual({ id: 'bot', digit: 8 })
  })

  it('reads the comma by its place, as the Settings chord always has', () => {
    expect(shortcutOf(press(';', { ctrlKey: true }, 'Comma'), SHORTCUTS, false)?.id).toBe('settings')
  })
})

describe('chordOf', () => {
  it('reads Ctrl+ elsewhere and the macOS symbols run together', () => {
    expect(chordOf(byId('palette'), false)).toEqual({ shown: 'Ctrl+K', aria: 'Control+K' })
    expect(chordOf(byId('palette'), true)).toEqual({ shown: '⌘K', aria: 'Meta+K' })
    expect(chordOf(byId('details'), false)).toEqual({ shown: 'Ctrl+Alt+B', aria: 'Control+Alt+B' })
    expect(chordOf(byId('details'), true)).toEqual({ shown: '⌘⇧I', aria: 'Meta+Shift+I' })
    expect(chordOf(byId('cycleBot'), true)).toEqual({ shown: 'Ctrl+Tab', aria: 'Control+Tab' })
  })

  it('names each key a shortcut answers to for assistive tech', () => {
    expect(chordOf(byId('zoomIn'), false)?.aria).toBe('Control+= Control+Plus')
    expect(chordOf(byId('previousBot'), false)).toEqual({ shown: 'Alt+↑', aria: 'Alt+ArrowUp' })
  })
})

describe('the shortcut sections', () => {
  it.each(SECTIONS)('has a shortcut under %s', section => {
    expect(SHORTCUTS.some(shortcut => shortcut.section === section)).toBe(true)
  })
})

describe('botBeside', () => {
  const order = ['a', 'b', 'c']

  it.each([
    ['steps on', 'b', 1, false, 'c'],
    ['steps back', 'b', -1, false, 'a'],
    ['stops at the end', 'c', 1, false, null],
    ['stops at the start', 'a', -1, false, null],
    ['wraps forward', 'c', 1, true, 'a'],
    ['wraps back', 'a', -1, true, 'c'],
    ['starts at the first going forward with none selected', null, 1, false, 'a'],
    ['starts at the last going back with none selected', null, -1, true, 'c']
  ] as const)('%s', (_what, current, by, wrap, expected) => {
    expect(botBeside(order, current, by, wrap)).toBe(expected)
  })

  it('has nowhere to go with no bots', () => {
    expect(botBeside([], null, 1, true)).toBeNull()
  })
})
