import type { Feed } from '@highwing/hermes'
import type { Release, UpdateStatus } from '../ipc-contract'
import { feed } from './connection'

/** The part of electron-updater's `autoUpdater` this uses, so a test drives it with a plain object. */
export interface Updater {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  allowPrerelease: boolean
  checkForUpdates(): Promise<{ readonly isUpdateAvailable: boolean; readonly updateInfo: { readonly version: string } } | null>
  downloadUpdate(): Promise<unknown>
  install(isSilent: boolean, isForceRunAfter: boolean): boolean
}

/** The installer for the release the update check found: being fetched, failed, or on disk and installing when Highwing quits. */
export type Download =
  | { readonly state: 'none' }
  | { readonly state: 'running'; readonly release: Release }
  | { readonly state: 'failed'; readonly release: Release }
  | { readonly state: 'done'; readonly release: Release }

const NONE: Download = { state: 'none' }

/**
 * The `update` topic on the installer way. A downloaded release stays `ready` while a later check runs or fails, because
 * it still installs when Highwing quits. A newer release, a check that finds none, or the switch turned off replaces it.
 */
export function joinUpdate(status: UpdateStatus, download: Download): UpdateStatus {
  const { check } = status
  if (check.state === 'off' || download.state === 'none' || download.state === 'running') return status
  const { release } = download
  if (download.state === 'done') return check.state === 'available' && check.version !== release.version ? status : { ...status, check: { state: 'ready', ...release } }
  return check.state === 'available' && check.version === release.version ? { ...status, check: { state: 'failed', problem: 'download' } } : status
}

export interface Installer extends Feed<UpdateStatus> {
  /** Quits now, then installs the downloaded release and starts Highwing again. False unless the update is `ready`. */
  install(): boolean
  /** Notes the release that is `ready` as Highwing starts to quit, before its windows go and can no longer show one. */
  holdForQuit(): void
  /** Runs the installer of the release `holdForQuit` noted, if it is still `ready`, once everything Highwing writes is on disk. */
  installOnQuit(): void
}

const fetching = (download: Download): string | null => (download.state === 'running' || download.state === 'done' ? download.release.version : null)

/**
 * Downloads each release `checker` finds, one download at a time, and installs a release only while the update shows it
 * `ready`: when Highwing quits, or at Restart to update. The checker alone decides when to look and whether the switch
 * is on. `load` runs once, when the first release turns up. `quit` quits Highwing the way a user does.
 */
export function installUpdates(load: () => Promise<Updater>, checker: Feed<UpdateStatus>, enabled: Pick<Feed<boolean>, 'get' | 'subscribe'>, quit: () => void): Installer {
  let download = NONE
  let loaded: Updater | null = null
  let loading: Promise<Updater> | null = null
  let restart = false
  let heldForQuit: string | null | undefined
  // electron-updater hands a second download the first one's promise, so a newer release waits for the older to end.
  let queue: Promise<unknown> = Promise.resolve()
  // electron-updater's own install on quit would run an installer the update no longer shows as ready.
  const updater = () => (loading ??= load().then(found => {
    found.autoDownload = false
    found.autoInstallOnAppQuit = false
    found.allowPrerelease = false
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
      if (download !== asked) return false
      const ready = await updater()
      const found = await ready.checkForUpdates()
      if (download !== asked || found?.isUpdateAvailable !== true || found.updateInfo.version !== release.version) return false
      await ready.downloadUpdate()
      return true
    }
    const end = (ok: boolean) => {
      if (download === asked) settle({ state: ok ? 'done' : 'failed', release })
    }
    queue = queue.then(get).then(end, () => end(false))
  }

  enabled.subscribe(on => {
    if (!on) settle(NONE)
  })
  checker.subscribe(({ check }) => {
    if (enabled.get() && check.state === 'available' && fetching(download) !== check.version) fetch({ version: check.version, notes: check.notes, url: check.url })
    // A check that answered and found nothing newer means the release was taken back, so its installer must not run.
    else settle(check.state === 'current' ? NONE : download)
  })

  return {
    get: status.get,
    subscribe: status.subscribe,
    install: () => {
      if (status.get().check.state !== 'ready') return false
      restart = true
      quit()
      return true
    },
    holdForQuit: () => {
      const { check } = status.get()
      if (heldForQuit === undefined) heldForQuit = check.state === 'ready' ? check.version : null
    },
    installOnQuit: () => {
      const { check } = status.get()
      if (check.state === 'ready' && heldForQuit !== undefined && check.version === heldForQuit) loaded?.install(true, restart)
    }
  }
}
