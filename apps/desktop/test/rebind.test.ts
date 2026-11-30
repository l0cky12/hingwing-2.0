import { describe, expect, it } from 'vitest'
import { SHORTCUT_IDS, type Binding } from '../src/ipc-contract'
import { clashes, rebound, recordPress, refusal, withBinding } from '../src/renderer/rebind'
import { shortcutOf, shortcutsFor } from '../src/renderer/shortcuts'

interface Press { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }

const press = (key: string, mods: Partial<Omit<Press, 'key' | 'code'>> = {}, code = ''): Press =>
  ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

const DEFAULTS = shortcutsFor({}, false)
const MAC_DEFAULTS = shortcutsFor({}, true)
const record = (id: Parameters<typeof recordPress>[0], one: Press) => recordPress(id, one, DEFAULTS, false)
const ctrl = (key: Binding['key']): Binding => ({ mod: 'command', shift: false, key })

describe('recording a key press', () => {
  it.each(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'])('keeps listening on %s alone', key => {
    expect(record('palette', press(key, { ctrlKey: true, shiftKey: true }))).toEqual({ kind: 'wait' })
  })

  it('cancels on Escape', () => {
    expect(record('palette', press('Escape'))).toEqual({ kind: 'cancel' })
  })

  it('binds a free chord, a letter in lowercase whether or not Shift is held', () => {
    expect(record('palette', press('j', { ctrlKey: true }))).toEqual({ kind: 'bind', binding: ctrl('j') })
    expect(record('palette', press('J', { ctrlKey: true, shiftKey: true }))).toEqual({ kind: 'bind', binding: { mod: 'command', shift: true, key: 'j' } })
    expect(record('palette', press('F5', { altKey: true }))).toEqual({ kind: 'bind', binding: { mod: 'alt', shift: false, key: 'F5' } })
    expect(record('palette', press('j', { ctrlKey: true, altKey: true }))).toEqual({ kind: 'bind', binding: { mod: 'ctrlAlt', shift: false, key: 'j' } })
  })

  it('reads ⌘ as the command key, Control as Ctrl and Option as Alt on macOS, and a letter by its place where Option types a symbol', () => {
    expect(recordPress('palette', press('j', { metaKey: true }), MAC_DEFAULTS, true)).toEqual({ kind: 'bind', binding: ctrl('j') })
    expect(recordPress('palette', press('j', { ctrlKey: true }), MAC_DEFAULTS, true)).toEqual({ kind: 'bind', binding: { mod: 'ctrl', shift: false, key: 'j' } })
    expect(recordPress('palette', press('∆', { altKey: true }, 'KeyJ'), MAC_DEFAULTS, true)).toEqual({ kind: 'bind', binding: { mod: 'alt', shift: false, key: 'j' } })
  })

  it.each([
    ['a letter alone', press('j')],
    ['Shift and a letter', press('J', { shiftKey: true })],
    ['Enter alone', press('Enter')],
    ['the Super key', press('j', { metaKey: true })],
    ['a dead key', press('Dead', { ctrlKey: true })]
  ])('refuses %s and keeps listening', (_what, one) => {
    expect(record('palette', one)).toMatchObject({ kind: 'reject' })
  })

  it('refuses ⌘ held with Control or Option on macOS', () => {
    expect(recordPress('palette', press('j', { metaKey: true, ctrlKey: true }), MAC_DEFAULTS, true)).toMatchObject({ kind: 'reject' })
    expect(recordPress('palette', press('j', { metaKey: true, altKey: true }), MAC_DEFAULTS, true)).toMatchObject({ kind: 'reject' })
  })

  it.each([
    ['c', false, 'Ctrl+C is kept for copy. Try another.'],
    ['v', false, 'Ctrl+V is kept for paste. Try another.'],
    ['x', false, 'Ctrl+X is kept for cut. Try another.'],
    ['z', false, 'Ctrl+Z is kept for undo. Try another.'],
    ['z', true, 'Ctrl+Shift+Z is kept for redo. Try another.'],
    ['y', false, 'Ctrl+Y is kept for redo. Try another.'],
    ['a', false, 'Ctrl+A is kept for select all. Try another.']
  ])('refuses Ctrl+%s (Shift: %s), naming what a text field needs it for', (key, shiftKey, reason) => {
    expect(record('palette', press(shiftKey ? key.toUpperCase() : key, { ctrlKey: true, shiftKey }))).toEqual({ kind: 'reject', reason })
  })

  it('refuses the chords the system keeps', () => {
    expect(record('palette', press('F4', { altKey: true }))).toEqual({ kind: 'reject', reason: 'Alt+F4 is kept for closing the window. Try another.' })
    expect(recordPress('palette', press('q', { metaKey: true }), MAC_DEFAULTS, true)).toEqual({ kind: 'reject', reason: '⌘Q is kept for quitting. Try another.' })
    expect(recordPress('palette', press('c', { metaKey: true }), MAC_DEFAULTS, true)).toEqual({ kind: 'reject', reason: '⌘C is kept for copy. Try another.' })
  })

  it.each([
    ['ArrowLeft', { ctrlKey: true }], ['ArrowRight', { ctrlKey: true, shiftKey: true }], ['Backspace', { ctrlKey: true }], ['Delete', { ctrlKey: true }],
    ['Home', { ctrlKey: true }], ['End', { ctrlKey: true, shiftKey: true }], ['ArrowLeft', { altKey: true }], ['ArrowRight', { altKey: true }]
  ] as const)('refuses %s with %o, which a text field or the attachment row needs', (key, mods) => {
    expect(record('palette', press(key, mods))).toMatchObject({ kind: 'reject', reason: expect.stringContaining('is kept for moving through and deleting text') })
  })

  it('refuses the keys that send one message the other way, and a send shortcut whose Shift twin is taken', () => {
    expect(record('palette', press('Enter', { ctrlKey: true, shiftKey: true }))).toEqual({ kind: 'reject', reason: 'Ctrl+Shift+Enter sends one message the other way while a bot works. Try another.' })
    expect(record('send', press('N', { ctrlKey: true, shiftKey: true }))).toMatchObject({ kind: 'reject', reason: 'Ctrl+N would send one message the other way, but it is already New chat. Try another.' })
  })

  it('refuses send keys whose Shift twin a text field keeps', () => {
    expect(record('send', press('C', { ctrlKey: true, shiftKey: true }))).toEqual({ kind: 'reject', reason: 'Ctrl+C would send one message the other way, but it is kept for copy. Try another.' })
  })

  it('keeps the key as typed on AZERTY’s digit row, so the zoom out it already sets off is named', () => {
    expect(record('palette', press('-', { ctrlKey: true }, 'Digit6'))).toEqual({ kind: 'conflict', binding: ctrl('-'), others: ['zoomOut'] })
  })

  it('names the shortcut the press sets off by its key’s place, as Ctrl+& does Open bot 1 on AZERTY', () => {
    expect(record('palette', press('&', { ctrlKey: true }, 'Digit1'))).toEqual({ kind: 'conflict', binding: ctrl('&'), others: ['bot'] })
    expect(record('palette', press(';', { ctrlKey: true }, 'Comma'))).toEqual({ kind: 'conflict', binding: ctrl(';'), others: ['settings'] })
    const bang = shortcutsFor({ palette: { mod: 'command', shift: true, key: '!' } }, false)
    expect(recordPress('bot', press('!', { ctrlKey: true, shiftKey: true }, 'Digit1'), bang, false)).toEqual({ kind: 'conflict', binding: { mod: 'command', shift: true, key: '1' }, others: ['palette'] })
  })

  it('refuses a reset whose default keys the send keys’ Shift twin took since', () => {
    const table = shortcutsFor({ newGroup: { mod: 'command', shift: false, key: 'g' }, send: ctrl('n'), newChat: null }, false)
    expect(refusal('newGroup', withBinding('newGroup', 'default', false), table, false)).toBe('Ctrl+Shift+N sends one message the other way while a bot works. Try another.')
  })

  it('lowercases a Shift chord on a letter outside A to Z, so the same press sets it off', () => {
    const binding = { mod: 'command', shift: true, key: 'ñ' } as const
    expect(recordPress('palette', press('Ñ', { ctrlKey: true, shiftKey: true }, 'Semicolon'), DEFAULTS, false)).toEqual({ kind: 'bind', binding })
    expect(shortcutOf(press('Ñ', { ctrlKey: true, shiftKey: true }, 'Semicolon'), shortcutsFor({ palette: binding }, false), false)?.id).toBe('palette')
  })

  it('names the shortcut that already has the chord', () => {
    expect(record('palette', press('l', { ctrlKey: true }))).toEqual({ kind: 'conflict', binding: ctrl('l'), others: ['addSelection'] })
    expect(record('newGroup', press('n', { ctrlKey: true }))).toEqual({ kind: 'conflict', binding: ctrl('n'), others: ['newChat'] })
    expect(record('palette', press('=', { ctrlKey: true }))).toEqual({ kind: 'conflict', binding: ctrl('='), others: ['zoomIn'] })
  })

  it('takes a shortcut’s own chord back without a conflict', () => {
    expect(record('palette', press('k', { ctrlKey: true }))).toEqual({ kind: 'bind', binding: ctrl('k') })
  })

  it('takes only a digit from 1 to 9 for Open bot, and checks all nine against the other shortcuts', () => {
    expect(record('bot', press('j', { altKey: true }))).toMatchObject({ kind: 'reject' })
    expect(record('bot', press('0', { altKey: true }))).toMatchObject({ kind: 'reject' })
    expect(record('bot', press('3', { altKey: true }))).toEqual({ kind: 'bind', binding: { mod: 'alt', shift: false, key: '3' } })
    expect(record('bot', press('!', { altKey: true, shiftKey: true }, 'Digit1'))).toEqual({ kind: 'bind', binding: { mod: 'alt', shift: true, key: '1' } })
    const taken = shortcutsFor({ zoomReset: { mod: 'alt', shift: false, key: '7' }, find: { mod: 'alt', shift: false, key: '2' } }, false)
    expect(recordPress('bot', press('5', { altKey: true }), taken, false)).toEqual({ kind: 'conflict', binding: { mod: 'alt', shift: false, key: '5' }, others: ['find', 'zoomReset'] })
  })
})

describe('the default shortcuts', () => {
  it.each([false, true])('never clash with one another (mac: %s)', mac => {
    const table = shortcutsFor({}, mac)
    for (const id of SHORTCUT_IDS) expect(clashes(id, withBinding(id, 'default', mac), table, mac), id).toEqual([])
  })
})

describe('the bindings after a recording', () => {
  it('replaces the other shortcut, which is left with no keys, so the old chord stops working', () => {
    const bindings = rebound({}, 'palette', ctrl('l'), ['addSelection'], false)
    expect(bindings).toEqual({ palette: ctrl('l'), addSelection: null })
    const table = shortcutsFor(bindings, false)
    expect(shortcutOf(press('l', { ctrlKey: true }), table, false)?.id).toBe('palette')
    expect(shortcutOf(press('k', { ctrlKey: true }), table, false)).toBeNull()
  })

  it('stores a chord that presses the same as the default as no binding at all', () => {
    expect(rebound({ palette: ctrl('j') }, 'palette', ctrl('k'), [], false)).toEqual({})
    expect(rebound({}, 'bot', { mod: 'command', shift: false, key: '4' }, [], false)).toEqual({})
  })

  it('keeps + on zoom in when Ctrl+= is recorded for it', () => {
    const bindings = rebound({ zoomIn: ctrl('j') }, 'zoomIn', ctrl('='), [], false)
    expect(bindings).toEqual({})
    expect(shortcutOf(press('+', { ctrlKey: true, shiftKey: true }), shortcutsFor(bindings, false), false)?.id).toBe('zoomIn')
  })

  it('resets one shortcut to its default and leaves the others', () => {
    expect(rebound({ palette: ctrl('j'), find: ctrl('g') }, 'palette', 'default', [], false)).toEqual({ find: ctrl('g') })
  })

  it('checks a reset against the shortcut that took the default chord since', () => {
    const table = shortcutsFor({ palette: ctrl('l'), addSelection: ctrl('k') }, false)
    expect(clashes('palette', withBinding('palette', 'default', false), table, false)).toEqual(['addSelection'])
    expect(rebound({ palette: ctrl('l'), addSelection: ctrl('k') }, 'palette', 'default', ['addSelection'], false)).toEqual({ addSelection: null })
  })
})
