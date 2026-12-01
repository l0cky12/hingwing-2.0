import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { readPreference } from '../src/main/preferences'
import { besideOthers, canPlaceWindows, onScreen, SETTLE_MS, WINDOW_PLACES, windowPlaces, type Box, type Place, type Places, type Screen } from '../src/main/window-places'

const LAPTOP: Screen = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 32, width: 1920, height: 1048 } }
const RIGHT: Screen = { bounds: { x: 1920, y: 0, width: 2560, height: 1440 }, workArea: { x: 1920, y: 0, width: 2560, height: 1440 } }
const ON_RIGHT: Place = { box: { x: 2400, y: 200, width: 1180, height: 860 }, maximized: false }

const fullyIn = (box: Box, area: Box) => box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height

describe('a remembered place', () => {
  it('is kept while its screen is still there', () => {
    expect(onScreen(ON_RIGHT, [LAPTOP, RIGHT], LAPTOP)).toEqual(ON_RIGHT)
  })

  it('moves to the primary screen, fully visible, when its screen is gone', () => {
    const moved = onScreen(ON_RIGHT, [LAPTOP], LAPTOP)
    expect(moved).toEqual({ box: { x: 370, y: 126, width: 1180, height: 860 }, maximized: false })
    expect(fullyIn(moved.box, LAPTOP.workArea)).toBe(true)
  })

  it('shrinks to fit a primary screen smaller than it, and stays maximized', () => {
    const wide: Place = { box: { x: 2000, y: 0, width: 2500, height: 1400 }, maximized: true }
    const moved = onScreen(wide, [LAPTOP], LAPTOP)
    expect(moved).toEqual({ box: LAPTOP.workArea, maximized: true })
  })

  it('moves when only its edge still touches a screen', () => {
    const hanging: Place = { box: { x: 1800, y: 100, width: 800, height: 600 }, maximized: false }
    expect(fullyIn(onScreen(hanging, [LAPTOP], LAPTOP).box, LAPTOP.workArea)).toBe(true)
  })
})

describe('a window opened beside others of its kind', () => {
  const area = LAPTOP.workArea
  const box = { x: 100, y: 100, width: 760, height: 860 }

  it('keeps its place when no other window sits there', () => {
    expect(besideOthers(box, [{ ...box, x: 400 }], area)).toEqual(box)
  })

  it('steps down and right past each window at its corner', () => {
    expect(besideOthers(box, [box, { ...box, x: 128, y: 128 }], area)).toEqual({ ...box, x: 156, y: 156 })
  })

  it("goes back to the area's corner rather than run off it", () => {
    const low = { ...box, y: 200 }
    expect(besideOthers(low, [low], area)).toEqual({ ...low, x: area.x, y: area.y })
  })
})

function fakeWindow(box: Box) {
  const events = new EventEmitter()
  let maximized = false
  let destroyed = false
  const window = Object.assign(events, {
    getNormalBounds: () => box,
    isMaximized: () => maximized,
    isDestroyed: () => destroyed
  })
  return {
    window,
    move: (to: Box) => {
      box = to
      events.emit('move')
    },
    maximize: () => {
      maximized = true
      events.emit('maximize')
    },
    close: () => {
      events.emit('close')
      destroyed = true
      events.emit('closed')
    }
  }
}

function tracked(saved: Places = {}) {
  let held = saved
  const writes: Places[] = []
  const timers = new Map<number, () => void>()
  let next = 0
  const places = windowPlaces(
    { get: () => held, set: value => void writes.push((held = value)) },
    () => ({ all: [LAPTOP], primary: LAPTOP }),
    { after: (ms, run) => {
      expect(ms).toBe(SETTLE_MS)
      const id = next++
      timers.set(id, run)
      return () => void timers.delete(id)
    } }
  )
  const settle = () => {
    for (const [id, run] of timers) {
      timers.delete(id)
      run()
    }
  }
  return { places, writes, settle }
}

describe('window places', () => {
  it('opens a kind with no place at its default size', () => {
    expect(tracked().places.placeFor('main')).toBeNull()
  })

  it('writes a place once a drag settles, not on every move', () => {
    const { places, writes, settle } = tracked()
    const made = fakeWindow({ x: 0, y: 32, width: 1180, height: 860 })
    places.follow(made.window, 'main')
    for (let x = 1; x <= 40; x++) made.move({ x, y: 32, width: 1180, height: 860 })
    expect(writes).toEqual([])
    settle()
    expect(writes).toEqual([{ main: { box: { x: 40, y: 32, width: 1180, height: 860 }, maximized: false } }])
    made.close()
    expect(places.placeFor('main'), 'the next launch opens there').toEqual(writes[0]!.main)
  })

  it('writes at once when the window is maximized and as it closes, keeping its normal box', () => {
    const { places, writes, settle } = tracked()
    const made = fakeWindow({ x: 50, y: 60, width: 900, height: 700 })
    places.follow(made.window, 'main')
    made.move({ x: 70, y: 60, width: 900, height: 700 })
    made.maximize()
    expect(writes).toEqual([{ main: { box: { x: 70, y: 60, width: 900, height: 700 }, maximized: true } }])
    made.close()
    settle()
    expect(writes).toHaveLength(2)
  })

  it('opens a second chat window offset from the first, and the next one where the last one was', () => {
    const last: Place = { box: { x: 300, y: 100, width: 760, height: 860 }, maximized: false }
    const { places } = tracked({ chat: last })
    expect(places.placeFor('chat')).toEqual(last)
    const first = fakeWindow(last.box)
    places.follow(first.window, 'chat')
    expect(places.placeFor('chat')).toEqual({ ...last, box: { ...last.box, x: 328, y: 128 } })
    expect(places.placeFor('main'), 'a chat window does not push the main window aside').toBeNull()
    first.close()
    expect(places.placeFor('chat')).toEqual(last)
  })

  it('reads a missing, unreadable or foreign places file as no places', () => {
    for (const text of ['', '{"version":1,"places":{"main":{"box":{"x":0,"y":0,"width":0,"height":5},"maximized":false}}}', '{"version":1,"places":{"tray":{}}}', '{"version":9,"places":{}}']) {
      expect(readPreference(WINDOW_PLACES, text)).toEqual({})
    }
    expect(readPreference(WINDOW_PLACES, JSON.stringify({ version: 1, places: { chat: ON_RIGHT } }))).toEqual({ chat: ON_RIGHT })
  })
})

describe('where windows can be placed', () => {
  it('is everywhere but a Wayland session', () => {
    expect(canPlaceWindows('linux', 'wayland')).toBe(false)
    expect(canPlaceWindows('linux', 'x11')).toBe(true)
    expect(canPlaceWindows('win32', '')).toBe(true)
  })
})
