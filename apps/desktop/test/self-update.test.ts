import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Release, UpdateCheck, UpdateStatus } from '../src/ipc-contract'
import { feed } from '../src/main/connection'
import { type Cancellation, type Download, installUpdates, joinUpdate, STALL_MS, type Updater } from '../src/main/self-update'

const V2: Release = { version: '0.2.0', notes: 'Fixes.', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0' }
const V3: Release = { version: '0.3.0', notes: '', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.3.0' }
const status = (check: UpdateCheck): UpdateStatus => ({ running: '0.1.0', way: 'installer', check })
const available = (release: Release): UpdateCheck => ({ state: 'available', ...release })

describe('joining the check with the download', () => {
  it.each([
    ['nothing downloaded', available(V2), { state: 'none' }, available(V2)],
    ['the download still running', available(V2), { state: 'running', release: V2 }, available(V2)],
    ['the available release downloaded', available(V2), { state: 'done', release: V2 }, { state: 'ready', ...V2 }],
    ['a download that stays ready through a failed check', { state: 'failed', problem: 'offline' }, { state: 'done', release: V2 }, { state: 'ready', ...V2 }],
    ['a download that stays ready while checking again', { state: 'checking' }, { state: 'done', release: V2 }, { state: 'ready', ...V2 }],
    ['an older download under a newer release', available(V3), { state: 'done', release: V2 }, available(V3)],
    ['the switch off over a download', { state: 'off' }, { state: 'done', release: V2 }, { state: 'off' }],
    ['the available release failing to download', available(V2), { state: 'failed', release: V2 }, { state: 'failed', problem: 'download' }],
    ['a failed download under a newer release', available(V3), { state: 'failed', release: V2 }, available(V3)]
  ] as const)('shows %s', (_, check: UpdateCheck, download: Download, shown: UpdateCheck) => {
    expect(joinUpdate(status(check), download)).toEqual(status(shown))
  })
})

function harness({ on = true, found = '0.2.0' } = {}) {
  const enabled = feed(on)
  const checker = feed<UpdateStatus>(status(on ? { state: 'checking' } : { state: 'off' }))
  const downloads: { resolve(): void; reject(error: Error): void }[] = []
  const installs: [boolean, boolean][] = []
  const feedNames = { version: found }
  let quits = 0
  const updater: Updater = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    checkForUpdates: vi.fn(async () => ({ isUpdateAvailable: true, updateInfo: { version: feedNames.version } })),
    downloadUpdate: vi.fn(() => new Promise<unknown>((resolve, reject) => downloads.push({ resolve: () => resolve([]), reject }))),
    on: () => {},
    install: (isSilent, isForceRunAfter) => {
      installs.push([isSilent, isForceRunAfter])
      return true
    }
  }
  const load = vi.fn(async () => ({ updater, cancellation: () => ({ cancel: () => {} }) }))
  const installer = installUpdates(load, checker, enabled, () => void quits++)
  const shown = () => installer.get().check
  const settled = () => new Promise(resolve => setTimeout(resolve, 0))
  const quit = () => {
    installer.holdForQuit()
    installer.installOnQuit()
  }
  return { enabled, checker, updater, load, installer, shown, downloads, installs, feedNames, settled, quit, quits: () => quits }
}

const readyWith = async (h: ReturnType<typeof harness>, release = V2) => {
  h.checker.set(status(available(release)))
  await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
  h.downloads[0]!.resolve()
  await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'ready', ...release }))
}

describe('installing updates on the installer way', () => {
  it('passes the check through and loads no updater until a release turns up', () => {
    const h = harness()
    expect(h.shown()).toEqual({ state: 'checking' })
    h.checker.set(status({ state: 'current' }))
    expect(h.shown()).toEqual({ state: 'current' })
    expect(h.load).not.toHaveBeenCalled()
  })

  it('downloads the release the check found, shows it ready and installs it when Highwing quits', async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    expect(h.shown()).toEqual(available(V2))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'ready', ...V2 }))
    h.quit()
    expect(h.installs, 'silently, without starting Highwing again').toEqual([[true, false]])
  })

  it('installs nothing on quit for a download that ends after Highwing started to quit', async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    h.installer.holdForQuit()
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.shown().state).toBe('ready'))
    h.quit()
    expect(h.installs, 'the windows were gone before it was ready, so no one saw it').toEqual([])
  })

  it("keeps electron-updater's own install on quit and prerelease choice off", async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    expect(h.updater).toMatchObject({ autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: false })
  })

  it('downloads a release once however often the check finds it again', async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.shown().state).toBe('ready'))
    h.checker.set(status(available(V2)))
    await h.settled()
    expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(h.shown().state).toBe('ready')
  })

  it('downloads nothing when its own feed names another release, and says the download failed', async () => {
    const h = harness({ found: '0.1.5' })
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'failed', problem: 'download' }))
    expect(h.updater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('says a failed download and tries again at the next check', async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    h.downloads[0]!.reject(new Error('sha512 checksum mismatch'))
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'failed', problem: 'download' }))
    h.checker.set(status(available(V2)))
    expect(h.shown()).toEqual(available(V2))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(2))
  })

  it('says a failed download when the updater cannot load', async () => {
    const h = harness()
    h.load.mockRejectedValueOnce(new Error('no module'))
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'failed', problem: 'download' }))
  })

  it('installs nothing once the switch goes off, and nothing after it is back on until a new download ends', async () => {
    const h = harness()
    await readyWith(h)
    h.enabled.set(false)
    h.checker.set(status({ state: 'off' }))
    expect(h.shown()).toEqual({ state: 'off' })
    expect(h.installer.install(), 'Restart to update does nothing while the switch is off').toBe(false)
    h.quit()
    expect(h.installs, 'quitting with the switch off installs nothing').toEqual([])
    h.enabled.set(true)
    h.checker.set(status({ state: 'checking' }))
    h.quit()
    expect(h.installs, 'quitting while the check runs again installs nothing').toEqual([])
    h.checker.set(status(available(V2)))
    expect(h.shown(), 'not ready until the updater has the download again').toEqual(available(V2))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(2))
    h.quit()
    expect(h.installs).toEqual([])
  })

  it('forgets a ready release once a check answers that nothing is newer, as when the release is taken back', async () => {
    const h = harness()
    await readyWith(h)
    h.checker.set(status({ state: 'checking' }))
    expect(h.shown().state, 'still ready while the check runs').toBe('ready')
    h.checker.set(status({ state: 'current' }))
    expect(h.shown()).toEqual({ state: 'current' })
    h.quit()
    expect(h.installer.install()).toBe(false)
    expect(h.installs).toEqual([])
  })

  it('drops a download that ends after the switch went off', async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    h.enabled.set(false)
    h.checker.set(status({ state: 'off' }))
    h.downloads[0]!.resolve()
    await h.settled()
    h.enabled.set(true)
    h.checker.set(status({ state: 'checking' }))
    expect(h.shown()).toEqual({ state: 'checking' })
    h.quit()
    expect(h.installs).toEqual([])
  })

  it('starts no download when the switch goes off while its check runs', async () => {
    const h = harness()
    let answer: (found: Awaited<ReturnType<Updater['checkForUpdates']>>) => void = () => {}
    vi.mocked(h.updater.checkForUpdates).mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(1))
    h.enabled.set(false)
    h.checker.set(status({ state: 'off' }))
    answer({ isUpdateAvailable: true, updateInfo: { version: V2.version } })
    await h.settled()
    expect(h.updater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('downloads nothing while the switch is off', async () => {
    const h = harness({ on: false })
    h.checker.set(status(available(V2)))
    await h.settled()
    expect(h.load).not.toHaveBeenCalled()
  })

  it('downloads a newer release the check finds while an older one downloads only after the older one ends', async () => {
    const h = harness()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    h.feedNames.version = V3.version
    h.checker.set(status(available(V3)))
    await h.settled()
    expect(h.downloads, 'the newer download waits for the older one').toHaveLength(1)
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.downloads).toHaveLength(2))
    expect(h.shown(), 'the older download is not shown as the newer release').toEqual(available(V3))
    h.quit()
    expect(h.installs).toEqual([])
    h.downloads[1]!.resolve()
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'ready', ...V3 }))
  })

  it('restarts into the update only when it is ready, after Highwing quits, and starts it again', async () => {
    const h = harness()
    expect(h.installer.install()).toBe(false)
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    expect(h.installer.install(), 'not while downloading').toBe(false)
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.shown().state).toBe('ready'))
    expect(h.installer.install()).toBe(true)
    expect(h.quits(), 'Restart to update quits the way a user does').toBe(1)
    expect(h.installs, 'the installer waits until everything is written and Highwing exits').toEqual([])
    h.quit()
    expect(h.installs).toEqual([[true, true]])
  })
})

describe('an updater request that stalls', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  // Like electron-updater: a check or download asked while one runs gets the running one's promise, and a download ends
  // early only when its token is cancelled.
  function stalling() {
    const enabled = feed(true)
    const checker = feed<UpdateStatus>(status({ state: 'checking' }))
    const stall = { check: false }
    const downloads: { readonly token: Cancellation; resolve(): void; reject(error: Error): void }[] = []
    const progress: (() => void)[] = []
    const cancellation = (): Cancellation => {
      const token: Cancellation = { cancel: () => downloads.find(download => download.token === token)?.reject(new Error('cancelled')) }
      return token
    }
    const make = (): Updater => {
      let checking: ReturnType<Updater['checkForUpdates']> | null = null
      let downloading: Promise<unknown> | null = null
      return {
        autoDownload: true,
        autoInstallOnAppQuit: true,
        allowPrerelease: true,
        checkForUpdates: () => (checking ??= (stall.check ? new Promise<never>(() => {}) : Promise.resolve({ isUpdateAvailable: true, updateInfo: { version: V2.version } }))
          .finally(() => { checking = null })),
        downloadUpdate: token => (downloading ??= new Promise<unknown>((resolve, reject) => downloads.push({ token, resolve: () => resolve([]), reject }))
          .finally(() => { downloading = null })),
        on: (_, listener) => void progress.push(listener),
        install: () => true
      }
    }
    const load = vi.fn(async () => ({ updater: make(), cancellation }))
    const installer = installUpdates(load, checker, enabled, () => {})
    return { checker, stall, downloads, progress, load, shown: () => installer.get().check }
  }

  it('says the download failed when the check stalls, and checks again with a fresh request next time', async () => {
    const h = stalling()
    h.stall.check = true
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.load).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(STALL_MS - 1_000)
    expect(h.shown(), 'still waiting on the check').toEqual(available(V2))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(h.shown()).toEqual({ state: 'failed', problem: 'download' })
    h.stall.check = false
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads, 'the next check is not handed the stalled one').toHaveLength(1))
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'ready', ...V2 }))
  })

  it('cancels a download that receives nothing, says it failed, and downloads afresh at the next check', async () => {
    const h = stalling()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect(h.shown()).toEqual({ state: 'failed', problem: 'download' })
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads, 'the cancelled download is not handed to the next one').toHaveLength(2))
    h.downloads[1]!.resolve()
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'ready', ...V2 }))
  })

  it('keeps a slow download that still receives bytes', async () => {
    const h = stalling()
    h.checker.set(status(available(V2)))
    await vi.waitFor(() => expect(h.downloads).toHaveLength(1))
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(STALL_MS - 1_000)
      for (const heard of h.progress) heard()
    }
    expect(h.shown()).toEqual(available(V2))
    h.downloads[0]!.resolve()
    await vi.waitFor(() => expect(h.shown()).toEqual({ state: 'ready', ...V2 }))
  })
})
