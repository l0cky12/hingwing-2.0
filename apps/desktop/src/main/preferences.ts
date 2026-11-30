import type { Feed } from '@highwing/hermes'
import type { BotId, LibraryItem } from '@highwing/hermes/domain'
import { open, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_APPEARANCE, isAppearance, type Appearance } from '../appearance'
import { isAccent, isKeyBindings, isLibraryShelf, type LibraryMarks, knownKeyBindings, isMode, isNotices, isOnClose, isSounds, isSendKey, isShowWork, isSidebarWidth, isSnoozes, isTheme, type Accent, type KeyBindings, type Mode, type Notices, type OnClose, type SendKey, type ShowWork, type SidebarWidth, type SnoozeCommand, type Snoozes, type Sounds, type Theme } from '../ipc-contract'
import { feed } from './connection'

export interface Preference<T, Missing = T> {
  readonly file: string
  readonly key: string
  readonly is: (raw: unknown) => raw is T
  readonly fallback: Missing
  /** The value an older shape of the file holds, or null for none. Tried only when `is` fails. */
  readonly migrate?: (raw: unknown) => T | null
}

export const MODE: Preference<Mode> = { file: 'mode.json', key: 'mode', is: isMode, fallback: 'bots' }
export const THEME: Preference<Theme> = { file: 'theme.json', key: 'theme', is: isTheme, fallback: 'system' }
export const ACCENT: Preference<Accent> = { file: 'accent.json', key: 'accent', is: isAccent, fallback: 'bot' }
export const SIDEBAR_WIDTH: Preference<SidebarWidth> = { file: 'sidebar-width.json', key: 'width', is: isSidebarWidth, fallback: 'full' }
export const ON_CLOSE: Preference<OnClose> = { file: 'on-close.json', key: 'onClose', is: isOnClose, fallback: 'quit' }
export const SEND_KEY: Preference<SendKey> = { file: 'send-key.json', key: 'sendKey', is: isSendKey, fallback: 'enter' }
export const SHOW_WORK: Preference<ShowWork> = { file: 'show-work.json', key: 'showWork', is: isShowWork, fallback: 'all' }
export const SPELL_CHECK: Preference<boolean> = { file: 'spell-check.json', key: 'spellCheck', is: (raw): raw is boolean => typeof raw === 'boolean', fallback: true }
export const LINK_PREVIEWS: Preference<boolean> = { file: 'link-previews.json', key: 'linkPreviews', is: (raw): raw is boolean => typeof raw === 'boolean', fallback: true }
export const FOLLOW_SCREEN: Preference<boolean> = { file: 'follow-screen.json', key: 'followScreen', is: (raw): raw is boolean => typeof raw === 'boolean', fallback: false }
export const UPDATE_CHECK: Preference<boolean> = { file: 'update-check.json', key: 'updateCheck', is: (raw): raw is boolean => typeof raw === 'boolean', fallback: true }
export const SNOOZES: Preference<Snoozes> = { file: 'snoozes.json', key: 'snoozes', is: isSnoozes, fallback: {} }
export const APPEARANCE: Preference<Appearance> = { file: 'appearance.json', key: 'appearance', is: isAppearance, fallback: DEFAULT_APPEARANCE }
const ALL_NOTICES: Notices = { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }

/** The first notices file had a switch for each of three groups. Each kind now starts where its group was. */
function noticesOfGroups(raw: unknown): Notices | null {
  if (raw === null || typeof raw !== 'object') return null
  const { asks, replies, jobs, ...rest } = raw as { readonly [key: string]: unknown }
  if (typeof asks !== 'boolean' || typeof replies !== 'boolean' || typeof jobs !== 'boolean' || Object.keys(rest).length > 0) return null
  return { ...ALL_NOTICES, approval: asks, input: asks, reply: replies, failed: replies, process: replies, job: jobs }
}

export const NOTICES: Preference<Notices> = { file: 'notices.json', key: 'notices', is: isNotices, fallback: ALL_NOTICES, migrate: noticesOfGroups }
type LastBots = { readonly [place: string]: BotId }
export const LAST_BOTS: Preference<LastBots> = {
  file: 'last-bots.json', key: 'bots',
  is: (raw): raw is LastBots => raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.values(raw).every(bot => typeof bot === 'string' && bot !== ''),
  fallback: {}
}
type MutedBots = { readonly [place: string]: readonly BotId[] }
export const MUTED_BOTS: Preference<MutedBots> = {
  file: 'muted-bots.json', key: 'bots',
  is: (raw): raw is MutedBots => raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    && Object.values(raw).every(bots => Array.isArray(bots) && bots.every(bot => typeof bot === 'string' && bot !== '')),
  fallback: {}
}
const isRecord = (raw: unknown): raw is { readonly [key: string]: unknown } => raw !== null && typeof raw === 'object' && !Array.isArray(raw)
const isText = (raw: unknown): raw is string => typeof raw === 'string' && raw !== ''

function isLibraryItem(raw: unknown): raw is LibraryItem {
  if (!isRecord(raw) || !isText(raw.id) || typeof raw.name !== 'string' || !(raw.at === null || Number.isFinite(raw.at))) return false
  const { chat, where } = raw
  if (!isRecord(chat) || !isText(chat.sessionId) || !(chat.title === null || typeof chat.title === 'string') || !isRecord(where)) return false
  const onHermes = where.on === 'hermes' && isText(where.path)
  const onWeb = where.on === 'web' && isText(where.url)
  return raw.kind === 'image' ? onHermes || onWeb : raw.kind === 'link' ? onWeb : (raw.kind === 'file' || raw.kind === 'page') && onHermes
}

const isLibraryMarks = (raw: unknown): raw is LibraryMarks => isRecord(raw) && isLibraryShelf(raw.shelf) && Array.isArray(raw.pins) && raw.pins.every(isLibraryItem)
export type LibraryBook = { readonly [place: string]: { readonly [bot: string]: LibraryMarks } }
export const LIBRARY_MARKS: Preference<LibraryBook> = {
  file: 'library-marks.json', key: 'places',
  is: (raw): raw is LibraryBook => isRecord(raw) && Object.values(raw).every(bots => isRecord(bots) && Object.values(bots).every(isLibraryMarks)),
  fallback: {}
}
export const SOUNDS: Preference<Sounds> = { file: 'sounds.json', key: 'sounds', is: isSounds, fallback: { muted: false, cue: 'chime' } }
export const KEY_BINDINGS: Preference<KeyBindings> = { file: 'key-bindings.json', key: 'keyBindings', is: isKeyBindings, fallback: {}, migrate: knownKeyBindings }

/** The snoozes after one snooze or wake. A snooze whose time has passed is dropped, so the file never grows with chats long awake. */
export function snoozed(held: Snoozes, { sessionId, until }: Omit<SnoozeCommand, 'do'>, now: number): Snoozes {
  const kept = Object.entries(held).filter(([id, at]) => id !== sessionId && at > now)
  return Object.fromEntries(until === null || until <= now ? kept : [...kept, [sessionId, until]])
}

const VERSION = 1

export interface PreferenceStore<T> extends Feed<T> {
  set(value: T): void
  commit(value: T): Promise<void>
  settled(): Promise<void>
}

export function readPreference<T, Missing = T>({ key, is, fallback, migrate }: Preference<T, Missing>, text: string): T | Missing {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return fallback
  }
  if (raw === null || typeof raw !== 'object') return fallback
  const { version, [key]: value } = raw as { readonly version?: unknown; readonly [key: string]: unknown }
  if (version !== VERSION) return fallback
  return is(value) ? value : migrate?.(value) ?? fallback
}

async function write(file: string, key: string, value: unknown): Promise<void> {
  const temp = await open(`${file}.tmp`, 'w', 0o600)
  try {
    await temp.writeFile(`${JSON.stringify({ version: VERSION, [key]: value })}\n`)
    await temp.sync()
  } finally {
    await temp.close()
  }
  await rename(`${file}.tmp`, file)
}

export async function preferenceStore<T, Missing = T>(dir: string, preference: Preference<T, Missing>): Promise<PreferenceStore<T | Missing>> {
  const file = join(dir, preference.file)
  const shown = feed<T | Missing>(await readFile(file, 'utf8').then(text => readPreference(preference, text), () => preference.fallback))
  let chain: Promise<void> = Promise.resolve()
  return {
    get: shown.get,
    subscribe: shown.subscribe,
    set(next) {
      shown.set(next)
      chain = chain.then(() => write(file, preference.key, next)).catch((error: unknown) => console.error(`Highwing could not keep the ${preference.key}:`, error))
    },
    commit(next) {
      const placed = chain.then(() => write(file, preference.key, next)).then(() => {
        shown.set(next)
      })
      chain = placed.then(() => {}, () => {})
      return placed
    },
    settled: () => chain
  }
}
