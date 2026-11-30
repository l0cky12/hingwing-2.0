import type { BotId, Screen, ScreenView } from '@highwing/hermes/domain'
import { afterEach, describe, expect, it } from 'vitest'
import { closeComputer, FOLLOW_COOLDOWN_MS, followScreen, followsScreen, forgetFollow, NEVER_FOLLOWED, showComputer, type FollowMoment } from '../src/renderer/computer/computer-model'

const RUNNING: Screen = { state: 'on', control: 'agent', thumbnail: null }
const OFF: Screen = { state: 'off', setup: { needs: 'start' }, failed: null, log: [] }

const viewOf = (screen: Screen, bot: BotId | null = null): ScreenView => ({ bot, screen })

const moment = (more: Partial<FollowMoment> = {}): FollowMoment => ({ on: true, shown: false, held: false, bot: null, view: viewOf(RUNNING), now: 100_000, follow: NEVER_FOLLOWED, ...more })

describe('whether a screen tool opens the view', () => {
  it('opens it for the first start when the user asked for that', () => {
    expect(followsScreen(moment())).toBe(true)
    expect(followsScreen(moment({ view: viewOf(OFF) }))).toBe(true)
  })

  it('stays shut while the setting is off', () => {
    expect(followsScreen(moment({ on: false }))).toBe(false)
  })

  it('leaves alone a view that is already open, and a column a preview holds', () => {
    expect(followsScreen(moment({ shown: true }))).toBe(false)
    expect(followsScreen(moment({ held: true }))).toBe(false)
  })

  it('opens nothing for a bot whose screen the view cannot show', () => {
    expect(followsScreen(moment({ view: undefined }))).toBe(false)
    expect(followsScreen(moment({ view: viewOf({ state: 'asking' }) }))).toBe(false)
    expect(followsScreen(moment({ view: viewOf({ state: 'unavailable' }) }))).toBe(false)
  })

  it('opens nothing while the window still holds the screen of another bot than the one that started the tool', () => {
    expect(followsScreen(moment({ bot: 'rae' as BotId, view: viewOf(RUNNING, 'sam' as BotId) }))).toBe(false)
    expect(followsScreen(moment({ bot: 'rae' as BotId, view: viewOf(RUNNING, 'rae' as BotId) }))).toBe(true)
  })

  it('opens at most once in a cooldown, and again once it has passed', () => {
    const raisedAt = 100_000
    const follow = { raisedAt, closedAt: null }
    expect(followsScreen(moment({ follow, now: raisedAt + FOLLOW_COOLDOWN_MS - 1 }))).toBe(false)
    expect(followsScreen(moment({ follow, now: raisedAt + FOLLOW_COOLDOWN_MS }))).toBe(true)
  })

  it('stays shut for a cooldown after the user closed the view, and opens again after', () => {
    const follow = { raisedAt: 0, closedAt: 100_000 }
    expect(followsScreen(moment({ follow, now: 100_000 + FOLLOW_COOLDOWN_MS - 1 }))).toBe(false)
    expect(followsScreen(moment({ follow, now: 100_000 + FOLLOW_COOLDOWN_MS }))).toBe(true)
  })
})

describe('following the bot to its screen', () => {
  afterEach(() => forgetFollow())
  const start = (now: number, more: Partial<Omit<FollowMoment, 'shown' | 'follow'>> = {}) => followScreen({ on: true, held: false, bot: null, view: viewOf(RUNNING), now, ...more })

  it('opens the view once, and a second start in the cooldown after the user closes it does not reopen it', () => {
    expect(start(1_000)).toBe(true)
    closeComputer(10_000)
    expect(start(20_000)).toBe(false)
    expect(start(10_000 + FOLLOW_COOLDOWN_MS - 1)).toBe(false)
    expect(start(10_000 + FOLLOW_COOLDOWN_MS)).toBe(true)
  })

  it('does not count a start it did not act on against the cooldown', () => {
    expect(start(1_000, { on: false })).toBe(false)
    expect(start(2_000)).toBe(true)
  })

  it('leaves the view alone when it is already open', () => {
    showComputer(true)
    expect(start(1_000)).toBe(false)
  })
})
