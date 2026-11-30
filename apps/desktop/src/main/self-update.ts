import type { Feed } from '@highwing/hermes'
import type { Release, UpdateStatus } from '../ipc-contract'
import { feed } from './connection'

/** The part of electron-updater's `autoUpdater` this uses, so a test drives it with a plain object. */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  checkForUpdates(): Promise<{ readonly isUpdateAvailable: boolean; readonly updateInfo: { readonly version: string } } | null>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void
}

/** The installer for the release the update check found: being fetched, failed, or on disk and installing when Highwing quits. */
export type Download =
  | { readonly state: 'none' }
  | { readonly state: 'running'; readonly release: Release }
  | { readonly state: 'failed'; readonly release: Release }
  | { readonly state: 'done'; readonly release: Release }

const NONE: Download = { state: 'none' }

/**
 * The `update` topic on the installer way. A downloaded release stays `ready` through a later check that fails or finds
 * nothing newer, because it still installs when Highwing quits. Only a newer release or the switch turned off replaces it.
 */
export function joinUpdate(status: UpdateStatus, download: Download): UpdateStatus {
  const { check } = status
  if (check.state === 'off' || download.state === 'none' || download.state === 'running') return status
  const { release } = download
  if (download.state === 'done') return check.state === 'available' && check.version !== release.version ? status : { ...status, check: { state: 'ready', ...release } }
  return check.state === 'available' && check.version === release.version ? { ...status, check: { state: 'failed', problem: 'download' } } : status
}

export interface Installer extends Feed<UpdateStatus> {
  /** Quits now, installs the downloaded release and starts Highwing again. False unless the update is `ready`. */
  install(): boolean
}

const fetching = (download: Download): string | null => (download.state === 'running' || download.state === 'done' ? download.release.version : null)

/**
 * Downloads each release `checker` finds and installs it when Highwing quits. The checker alone decides when to look and
 * whether the switch is on, and nothing installs while it is off. `load` runs once, when the first release turns up.
 */
export function installUpdates(load: () => Promise<Updater>, checker: Feed<UpdateStatus>, enabled: Pick<Feed<boolean>, 'get' | 'subscribe'>): Installer {
  let download = NONE
  let loaded: Updater | null = null
  let loading: Promise<Updater> | null = null
  const updater = () => (loading ??= load().then(found => {
    found.autoDownload = false
    found.autoInstallOnAppQuit = enabled.get()
    return (loaded = found)
  }))
  const status = feed(checker.get())
  const settle = (next: Download) => {
    download = next
    status.set(joinUpdate(checker.get(), download))
  }

  // electron-updater finds the release on its own feed, so it downloads only when that is the release the checker showed.
  const fetch = (release: Release) => {
    const asked: Download = { state: 'running', release }
    settle(asked)
    const get = async () => {
      const ready = await updater()
      const found = await ready.checkForUpdates()
      if (found?.isUpdateAvailable !== true || found.updateInfo.version !== release.version) return false
      await ready.downloadUpdate()
      return true
    }
    const end = (ok: boolean) => {
      if (download === asked) settle({ state: ok ? 'done' : 'failed', release })
    }
    get().then(end, () => end(false))
  }

  enabled.subscribe(on => {
    if (loaded !== null) loaded.autoInstallOnAppQuit = on
    // electron-updater arms its quit handler only for a download that ends while installing on quit is on, so the next check fetches again.
    if (!on) settle(NONE)
  })
  checker.subscribe(({ check }) => {
    if (enabled.get() && check.state === 'available' && fetching(download) !== check.version) fetch({ version: check.version, notes: check.notes, url: check.url })
    else settle(download)
  })

  return {
    get: status.get,
    subscribe: status.subscribe,
    install: () => {
      if (status.get().check.state !== 'ready' || loaded === null) return false
      loaded.quitAndInstall(true, true)
      return true
    }
  }
}
