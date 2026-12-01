import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BotId, SessionId } from '@highwing/hermes/domain'
import { ACCENT, folded, FOLDS, KEY_BINDINGS, LAST_BOTS, LINK_PREVIEWS, MODE, MUTED_BOTS, NOTICES, ON_CLOSE, preferenceStore, readPreference, SEND_KEY, SHOW_WORK, SIDEBAR_WIDTH, SNOOZES, snoozed, SOUNDS, SPELL_CHECK, THEME, type Preference } from '../src/main/preferences'
import { sharedTempDir, tempDir } from '../../../scripts/temp-dir'
import { expectMode } from './support/mode'

const text = (value: unknown) => JSON.stringify(value)
const emptyDir = () => tempDir('highwing-preference-')

interface Case<T> {
  readonly preference: Preference<T>
  readonly values: readonly [T, T, ...T[]]
  readonly unknown: string
}
const CASES: readonly Case<string>[] = [
  { preference: MODE, values: ['bots', 'chats'], unknown: 'inbox' },
  { preference: THEME, values: ['system', 'dark', 'light'], unknown: 'sepia' },
  { preference: ACCENT, values: ['bot', 'ink', 'slate', 'plum', 'olive', 'mauve', 'umber'], unknown: 'teal' },
  { preference: SIDEBAR_WIDTH, values: ['full', 'compact'], unknown: 'narrow' },
  { preference: ON_CLOSE, values: ['quit', 'stay'], unknown: 'minimize' },
  { preference: SEND_KEY, values: ['enter', 'modEnter'], unknown: 'altEnter' },
  { preference: SHOW_WORK, values: ['all', 'replies', 'actions'], unknown: 'nothing' }
]

describe.each(CASES)('the $preference.file preference', ({ preference, values, unknown }) => {
  const { file, key, fallback } = preference
  const [, picked] = values
  const saved = (dir: string) => JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown

  it.each(values)(`reads %s as this build wrote it`, value => {
    expect(readPreference(preference, text({ version: 1, [key]: value }))).toBe(value)
  })

  it.each([
    ['half a file', `{"version": 1, "${key}": "${picked.slice(0, 2)}`],
    ['JSON that is not an object', text(picked)],
    ['null', 'null'],
    ['no version', text({ [key]: picked })],
    ['a version of the wrong type', text({ version: '1', [key]: picked })],
    ['a later version', text({ version: 2, [key]: picked })],
    ['a value Highwing does not have', text({ version: 1, [key]: unknown })],
    ['no value', text({ version: 1 })]
  ])(`reads %s as ${fallback}, without throwing`, (_what, content) => {
    expect(readPreference(preference, content)).toBe(fallback)
  })

  it(`starts at ${fallback} when there is no file yet`, async () => {
    expect((await preferenceStore(emptyDir(), preference)).get()).toBe(fallback)
  })

  it(`starts at ${fallback} when the file cannot be read`, async () => {
    const dir = emptyDir()
    mkdirSync(join(dir, file))
    expect((await preferenceStore(dir, preference)).get()).toBe(fallback)
  })

  it(`starts at ${fallback} from a file it cannot parse, and leaves the file until the next pick`, async () => {
    const dir = emptyDir()
    writeFileSync(join(dir, file), '{"version": 1, "mo')
    const store = await preferenceStore(dir, preference)
    expect(store.get()).toBe(fallback)
    expect(readFileSync(join(dir, file), 'utf8')).toBe('{"version": 1, "mo')
    store.set(picked)
    await store.settled()
    expect(saved(dir)).toEqual({ version: 1, [key]: picked })
  })

  it('shows a pick at once, and the next launch starts at it, from a file only the user can read', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, preference)
    const heard: string[] = []
    store.subscribe(value => heard.push(value))
    store.set(picked)
    expect(store.get()).toBe(picked)
    expect(heard).toEqual([picked])
    await store.settled()
    expect((await preferenceStore(dir, preference)).get()).toBe(picked)
    expectMode(join(dir, file), 0o600)
    expect(readdirSync(dir)).toEqual([file])
  })

  it('applies picks in the order they were made', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, preference)
    for (let round = 0; round < 20; round++) for (const value of values) store.set(value)
    store.set(picked)
    await store.settled()
    expect(saved(dir)).toEqual({ version: 1, [key]: picked })
  })

  it('keeps the value it shows when a save fails, and saves the next pick', async () => {
    const dir = join(emptyDir(), 'gone')
    const store = await preferenceStore(dir, preference)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    store.set(picked)
    await store.settled()
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
    expect(store.get()).toBe(picked)
    mkdirSync(dir)
    store.set(fallback)
    await store.settled()
    expect(saved(dir)).toEqual({ version: 1, [key]: fallback })
  })
})

it('keeps a commit on disk and in what it shows, and leaves both alone when the write fails', async () => {
  const dir = emptyDir()
  const store = await preferenceStore(dir, MODE)
  const heard: string[] = []
  store.subscribe(value => heard.push(value))
  const writing = store.commit('chats')
  expect(store.get()).toBe('bots')
  expect(heard).toEqual([])
  await writing
  expect(store.get()).toBe('chats')
  expect(heard).toEqual(['chats'])
  expect(JSON.parse(readFileSync(join(dir, 'mode.json'), 'utf8'))).toEqual({ version: 1, mode: 'chats' })
  store.set('bots')
  expect(store.get()).toBe('bots')
  expect(heard).toEqual(['chats', 'bots'])
  await store.settled()
  expect(JSON.parse(readFileSync(join(dir, 'mode.json'), 'utf8'))).toEqual({ version: 1, mode: 'bots' })

  const missing = join(emptyDir(), 'gone')
  const broken = await preferenceStore(missing, MODE)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(broken.commit('chats')).rejects.toThrow()
  expect(logged).not.toHaveBeenCalled()
  logged.mockRestore()
  expect(broken.get()).toBe('bots')
  mkdirSync(missing)
  broken.set('chats')
  await broken.settled()
  expect(JSON.parse(readFileSync(join(missing, 'mode.json'), 'utf8'))).toEqual({ version: 1, mode: 'chats' })
})

it('keeps mode.json as earlier builds wrote it', async () => {
  const dir = emptyDir()
  writeFileSync(join(dir, 'mode.json'), '{"version":1,"mode":"chats"}\n')
  const store = await preferenceStore(dir, MODE)
  expect(store.get()).toBe('chats')
  store.set('bots')
  await store.settled()
  expect(readFileSync(join(dir, 'mode.json'), 'utf8')).toBe('{"version":1,"mode":"bots"}\n')
})

describe('the spell-check.json preference', () => {
  const dir = sharedTempDir('highwing-preference-')

  it('reads a boolean as this build wrote it, and anything else as on', () => {
    expect(readPreference(SPELL_CHECK, text({ version: 1, spellCheck: false }))).toBe(false)
    expect(readPreference(SPELL_CHECK, text({ version: 1, spellCheck: true }))).toBe(true)
    for (const spellCheck of ['false', 0, null]) expect(readPreference(SPELL_CHECK, text({ version: 1, spellCheck })), String(spellCheck)).toBe(true)
    expect(readPreference(SPELL_CHECK, text({ version: 2, spellCheck: false }))).toBe(true)
    expect(readPreference(SPELL_CHECK, '{"version": 1, "spellCh')).toBe(true)
  })

  it('starts on, and the next launch starts off once it was turned off', async () => {
    const store = await preferenceStore(dir, SPELL_CHECK)
    expect(store.get()).toBe(true)
    store.set(false)
    await store.settled()
    expect(JSON.parse(readFileSync(join(dir, 'spell-check.json'), 'utf8'))).toEqual({ version: 1, spellCheck: false })
    expect((await preferenceStore(dir, SPELL_CHECK)).get()).toBe(false)
  })
})

describe('the link-previews.json preference', () => {
  const dir = sharedTempDir('highwing-preference-')

  it('reads a boolean as this build wrote it, and anything else as on', () => {
    expect(readPreference(LINK_PREVIEWS, text({ version: 1, linkPreviews: false }))).toBe(false)
    for (const linkPreviews of [true, 'false', 0, null]) expect(readPreference(LINK_PREVIEWS, text({ version: 1, linkPreviews })), String(linkPreviews)).toBe(true)
  })

  it('starts on, and the next launch starts off once it was turned off', async () => {
    const store = await preferenceStore(dir, LINK_PREVIEWS)
    expect(store.get()).toBe(true)
    store.set(false)
    await store.settled()
    expect(JSON.parse(readFileSync(join(dir, 'link-previews.json'), 'utf8'))).toEqual({ version: 1, linkPreviews: false })
    expect((await preferenceStore(dir, LINK_PREVIEWS)).get()).toBe(false)
  })
})

describe('the notices.json preference', () => {
  const ALL = { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }

  it('reads the switches this build wrote, and starts with every one on', () => {
    const picked = { ...ALL, enabled: false, process: false }
    expect(readPreference(NOTICES, text({ version: 1, notices: picked }))).toEqual(picked)
    expect(NOTICES.fallback).toEqual(ALL)
  })

  it.each([
    [{ asks: true, replies: true, jobs: true }, ALL],
    [{ asks: false, replies: true, jobs: true }, { ...ALL, approval: false, input: false }],
    [{ asks: true, replies: false, jobs: true }, { ...ALL, reply: false, failed: false, process: false }],
    [{ asks: true, replies: true, jobs: false }, { ...ALL, job: false }],
    [{ asks: false, replies: false, jobs: false }, { ...ALL, approval: false, input: false, reply: false, failed: false, process: false, job: false }]
  ])('starts each kind where its group was in the first file, %j', (groups, kinds) => {
    expect(readPreference(NOTICES, text({ version: 1, notices: groups }))).toEqual(kinds)
  })

  it.each([
    ['a group of the wrong type', { asks: 'no', replies: true, jobs: true }],
    ['a missing group', { asks: false, replies: true }],
    ['a group Highwing never had', { asks: false, replies: true, jobs: true, sounds: false }],
    ['half the new switches', { enabled: false, toasts: true }],
    ['no object', ['asks']]
  ])('reads %s as every switch on', (_what, notices) => {
    expect(readPreference(NOTICES, text({ version: 1, notices }))).toEqual(ALL)
  })

  it('reads the first file of a later version as every switch on', () => {
    expect(readPreference(NOTICES, text({ version: 2, notices: { asks: false, replies: false, jobs: false } }))).toEqual(ALL)
  })

  it('keeps a migrated off switch across a save', async () => {
    const dir = emptyDir()
    writeFileSync(join(dir, 'notices.json'), text({ version: 1, notices: { asks: true, replies: false, jobs: true } }))
    const store = await preferenceStore(dir, NOTICES)
    store.set({ ...store.get(), credits: false })
    await store.settled()
    expect(JSON.parse(readFileSync(join(dir, 'notices.json'), 'utf8'))).toEqual({ version: 1, notices: { ...ALL, reply: false, failed: false, process: false, credits: false } })
  })
})

describe('the sounds.json preference', () => {
  it('reads what this build wrote, starts unmuted on the chime, and reads anything else as that', () => {
    expect(readPreference(SOUNDS, text({ version: 1, sounds: { muted: true, cue: 'blip' } }))).toEqual({ muted: true, cue: 'blip' })
    for (const sounds of [{ muted: 'yes', cue: 'bell' }, { muted: true, cue: 'gong' }, { muted: true }, { muted: true, cue: 'bell', volume: 3 }, null]) {
      expect(readPreference(SOUNDS, text({ version: 1, sounds })), JSON.stringify(sounds)).toEqual({ muted: false, cue: 'chime' })
    }
  })
})

describe('the key-bindings.json preference', () => {
  const PALETTE_ON_L = { palette: { mod: 'command', shift: false, key: 'l' }, addSelection: null } as const

  it('reads the bindings this build wrote, and none from a file holding one it cannot read', () => {
    expect(readPreference(KEY_BINDINGS, text({ version: 1, keyBindings: PALETTE_ON_L }))).toEqual(PALETTE_ON_L)
    for (const keyBindings of [
      { launch: { mod: 'command', shift: false, key: 'l' } }, { palette: { mod: 'super', shift: false, key: 'l' } }, { palette: { mod: 'command', shift: 'yes', key: 'l' } },
      { palette: { mod: 'command', shift: false, key: '' } }, { palette: { mod: 'command', shift: false, key: 'x'.repeat(33) } }, { palette: { mod: 'command', shift: false } },
      { palette: { mod: 'command', shift: false, key: 'l', extra: 1 } }, { palette: 'ctrl+l' }, ['palette'], null
    ]) {
      expect(readPreference(KEY_BINDINGS, text({ version: 1, keyBindings })), JSON.stringify(keyBindings)).toEqual({})
    }
  })

  it('keeps the bindings it can read from a file that also names a shortcut this build lacks', () => {
    expect(readPreference(KEY_BINDINGS, text({ version: 1, keyBindings: { ...PALETTE_ON_L, launch: { mod: 'command', shift: false, key: 'j' }, find: 'ctrl+f' } }))).toEqual(PALETTE_ON_L)
  })

  it('starts with none, and the next launch starts with the bindings kept', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, KEY_BINDINGS)
    expect(store.get()).toEqual({})
    store.set(PALETTE_ON_L)
    await store.settled()
    expect((await preferenceStore(dir, KEY_BINDINGS)).get()).toEqual(PALETTE_ON_L)
  })
})

describe('the snoozes.json preference', () => {
  it('reads the snoozes this build wrote, and none from a file holding one it cannot read', () => {
    expect(readPreference(SNOOZES, text({ version: 1, snoozes: { s1: 1_800_000_000_000, s2: 1_800_000_060_000 } }))).toEqual({ s1: 1_800_000_000_000, s2: 1_800_000_060_000 })
    for (const snoozes of [{ s1: 'tomorrow' }, { s1: -5 }, { s1: 1.5 }, { ' ': 1_800_000_000_000 }, ['s1'], null]) {
      expect(readPreference(SNOOZES, text({ version: 1, snoozes })), JSON.stringify(snoozes)).toEqual({})
    }
  })

  it('starts with none, and the next launch starts with the snoozes kept', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, SNOOZES)
    expect(store.get()).toEqual({})
    store.set({ ['s1' as SessionId]: 1_800_000_000_000 })
    await store.settled()
    expect((await preferenceStore(dir, SNOOZES)).get()).toEqual({ s1: 1_800_000_000_000 })
  })
})

describe('the folds.json preference', () => {
  it('reads the folds this build wrote, and none from a file holding one it cannot read', () => {
    expect(readPreference(FOLDS, text({ version: 1, folds: { research: ['older', 'snoozed'], '': ['today'] } }))).toEqual({ research: ['older', 'snoozed'], '': ['today'] })
    for (const folds of [{ research: ['last month'] }, { research: 'older' }, { research: [1] }, ['older'], null]) {
      expect(readPreference(FOLDS, text({ version: 1, folds })), JSON.stringify(folds)).toEqual({})
    }
  })

  it('starts with none, and the next launch starts with the folds kept', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, FOLDS)
    expect(store.get()).toEqual({})
    store.set({ research: ['older'] })
    await store.settled()
    expect((await preferenceStore(dir, FOLDS)).get()).toEqual({ research: ['older'] })
  })
})

describe('a fold or an unfold', () => {
  const held = { research: ['older'], '': ['today'] } as const

  it('folds a group of one bot and leaves every other bot as it was', () => {
    expect(folded(held, { bot: 'research', group: 'week', folded: true })).toEqual({ research: ['older', 'week'], '': ['today'] })
    expect(folded(held, { bot: 'hermes', group: 'week', folded: true })).toEqual({ research: ['older'], '': ['today'], hermes: ['week'] })
  })

  it('folds a group twice as once, and drops a bot with nothing folded', () => {
    expect(folded(held, { bot: 'research', group: 'older', folded: true })).toEqual(held)
    expect(folded(held, { bot: 'research', group: 'older', folded: false })).toEqual({ '': ['today'] })
    expect(folded(held, { bot: 'research', group: 'today', folded: false })).toEqual(held)
  })
})

describe('the last-bots.json preference', () => {
  it('reads the bot this build kept for each connection, and none from a file holding one it cannot read', () => {
    expect(readPreference(LAST_BOTS, text({ version: 1, bots: { local: 'research', 'ssh:box': 'default' } }))).toEqual({ local: 'research', 'ssh:box': 'default' })
    for (const bots of [{ local: 7 }, { local: '' }, { local: null }, ['research'], 'research', null]) {
      expect(readPreference(LAST_BOTS, text({ version: 1, bots })), JSON.stringify(bots)).toEqual({})
    }
  })

  it('starts with none, and the next launch starts with the bots kept', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, LAST_BOTS)
    expect(store.get()).toEqual({})
    store.set({ local: 'research' as BotId })
    await store.settled()
    expect((await preferenceStore(dir, LAST_BOTS)).get()).toEqual({ local: 'research' })
  })
})

describe('the muted-bots.json preference', () => {
  it('reads the bots this build kept muted for each connection, and none from a file holding a list it cannot read', () => {
    expect(readPreference(MUTED_BOTS, text({ version: 1, bots: { local: ['research', 'timothy'], 'ssh:box': [] } }))).toEqual({ local: ['research', 'timothy'], 'ssh:box': [] })
    for (const bots of [{ local: 'research' }, { local: [''] }, { local: [7] }, { local: null }, ['research'], null]) {
      expect(readPreference(MUTED_BOTS, text({ version: 1, bots })), JSON.stringify(bots)).toEqual({})
    }
  })

  it('starts with none, and the next launch starts with the bots kept', async () => {
    const dir = emptyDir()
    const store = await preferenceStore(dir, MUTED_BOTS)
    expect(store.get()).toEqual({})
    store.set({ local: ['research' as BotId] })
    await store.settled()
    expect((await preferenceStore(dir, MUTED_BOTS)).get()).toEqual({ local: ['research'] })
  })
})

describe('a snooze or a wake', () => {
  const NOW = 1_000_000
  const held = { ['s1' as SessionId]: 2_000_000, ['s2' as SessionId]: 3_000_000 }
  const chat = (id: string) => id as SessionId

  it('snoozes a chat until the time picked, and moves the time of one already snoozed', () => {
    expect(snoozed(held, { sessionId: chat('s3'), until: 4_000_000 }, NOW)).toEqual({ s1: 2_000_000, s2: 3_000_000, s3: 4_000_000 })
    expect(snoozed(held, { sessionId: chat('s1'), until: 5_000_000 }, NOW)).toEqual({ s1: 5_000_000, s2: 3_000_000 })
  })

  it('wakes a chat, and wakes one snoozed to a time already past', () => {
    expect(snoozed(held, { sessionId: chat('s1'), until: null }, NOW)).toEqual({ s2: 3_000_000 })
    expect(snoozed(held, { sessionId: chat('s1'), until: NOW }, NOW)).toEqual({ s2: 3_000_000 })
  })

  it('drops every snooze whose time has passed', () => {
    expect(snoozed(held, { sessionId: chat('s3'), until: 4_000_000 }, 2_500_000)).toEqual({ s2: 3_000_000, s3: 4_000_000 })
  })
})
