import type { Feed } from '@highwing/hermes'
import { feed } from './connection'

/** Where the installed app's own update stands. */
export type UpdateState =
  | { readonly state: 'idle' }
  | { readonly state: 'checking' }
  | { readonly state: 'downloading' }
  | { readonly state: 'ready'; readonly version: string }
  | { readonly state: 'failed'; readonly message: string }

/** The part of electron-updater's `autoUpdater` this uses, so a test drives it with a plain emitter. */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: 'checking-for-update' | 'update-available' | 'update-not-available', listener: () => void): unknown
  on(event: 'update-downloaded', listener: (info: { readonly version: string }) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  checkForUpdates(): Promise<{ readonly downloadPromise?: Promise<unknown> | null } | null>
}

export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

const IDLE: UpdateState = { state: 'idle' }
const CHECKING: UpdateState = { state: 'checking' }
const DOWNLOADING: UpdateState = { state: 'downloading' }

const ignore = () => {}

/** Checks now and every `CHECK_EVERY_MS`, downloads what it finds, and installs it when the app quits. */
export function keepUpdated(updater: Updater): Feed<UpdateState> {
  const state = feed<UpdateState>(IDLE)
  // A downloaded update still installs on quit whatever a later check finds, so only a newer download replaces it.
  const move = (next: UpdateState) => {
    if (state.get().state !== 'ready' || next.state === 'ready') state.set(next)
  }
  updater.autoDownload = true
  updater.autoInstallOnAppQuit = true
  updater.on('checking-for-update', () => move(CHECKING))
  updater.on('update-available', () => move(DOWNLOADING))
  updater.on('update-not-available', () => move(IDLE))
  updater.on('update-downloaded', ({ version }) => move({ state: 'ready', version }))
  updater.on('error', error => move({ state: 'failed', message: error.message }))
  // electron-updater reports every failed check or download as an error event too. These catches only keep the rejection from crashing the app.
  const check = () => void updater.checkForUpdates().then(result => void result?.downloadPromise?.catch(ignore), ignore)
  check()
  setInterval(check, CHECK_EVERY_MS)
  return state
}
