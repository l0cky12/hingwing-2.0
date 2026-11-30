import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHECK_EVERY_MS, keepUpdated, type Updater, type UpdateState } from '../src/main/self-update'

type Check = Awaited<ReturnType<Updater['checkForUpdates']>>

function fakeUpdater() {
  const events = new EventEmitter()
  let answer: () => Promise<Check> = async () => null
  const checkForUpdates = vi.fn((): Promise<Check> => answer())
  const updater: Updater = { autoDownload: false, autoInstallOnAppQuit: false, on: events.on.bind(events), checkForUpdates }
  return {
    updater,
    checkForUpdates,
    emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
    answer: (next: () => Promise<Check>) => (answer = next)
  }
}

function seen(updater: Updater) {
  const state = keepUpdated(updater)
  const states: UpdateState[] = [state.get()]
  state.subscribe(next => states.push(next))
  return { state, states }
}

describe('keeping the installed app updated', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('downloads what it finds and installs it when the app quits', () => {
    const { updater } = fakeUpdater()
    keepUpdated(updater)
    expect(updater.autoDownload).toBe(true)
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })

  it('checks on launch, then every four hours', () => {
    const { updater, checkForUpdates } = fakeUpdater()
    keepUpdated(updater)
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(CHECK_EVERY_MS - 1)
    expect(checkForUpdates).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('goes from checking to downloading to ready with the version it downloaded', () => {
    const { updater, emit } = fakeUpdater()
    const { states } = seen(updater)
    emit('checking-for-update')
    emit('update-available', { version: '0.2.0' })
    emit('update-downloaded', { version: '0.2.0' })
    expect(states).toEqual([{ state: 'idle' }, { state: 'checking' }, { state: 'downloading' }, { state: 'ready', version: '0.2.0' }])
  })

  it('goes back to idle when there is nothing newer', () => {
    const { updater, emit } = fakeUpdater()
    const { states } = seen(updater)
    emit('checking-for-update')
    emit('update-not-available')
    expect(states).toEqual([{ state: 'idle' }, { state: 'checking' }, { state: 'idle' }])
  })

  it('says why a check failed, and the next check starts over', () => {
    const { updater, emit } = fakeUpdater()
    const { state } = seen(updater)
    emit('checking-for-update')
    emit('error', new Error('net::ERR_CONNECTION_REFUSED'))
    expect(state.get()).toEqual({ state: 'failed', message: 'net::ERR_CONNECTION_REFUSED' })
    emit('checking-for-update')
    expect(state.get()).toEqual({ state: 'checking' })
  })

  it('stays ready after a later check, because the downloaded update still installs on quit', () => {
    const { updater, emit } = fakeUpdater()
    const { state } = seen(updater)
    emit('update-downloaded', { version: '0.2.0' })
    emit('checking-for-update')
    emit('update-available', { version: '0.2.0' })
    emit('error', new Error('offline'))
    emit('update-not-available')
    expect(state.get()).toEqual({ state: 'ready', version: '0.2.0' })
    emit('update-downloaded', { version: '0.3.0' })
    expect(state.get(), 'a newer download replaces it').toEqual({ state: 'ready', version: '0.3.0' })
  })

  it('leaves no rejection unhandled when a check or a download fails', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const failedCheck = fakeUpdater()
      failedCheck.answer(() => Promise.reject(new Error('404')))
      keepUpdated(failedCheck.updater)
      const failedDownload = fakeUpdater()
      failedDownload.answer(async () => ({ downloadPromise: Promise.reject(new Error('sha512 checksum mismatch')) }))
      keepUpdated(failedDownload.updater)
      await vi.waitFor(() => expect(failedDownload.checkForUpdates).toHaveBeenCalled())
      vi.useRealTimers()
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
