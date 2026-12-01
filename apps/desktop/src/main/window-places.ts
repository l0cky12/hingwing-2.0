import type { SessionId } from '@highwing/hermes/domain'
import type { Preference, PreferenceStore } from './preferences'

export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
/** Where a window was: its box while not maximized, and whether it was maximized over that box. */
export interface Place { readonly box: Box; readonly maximized: boolean }
export type WindowKind = 'main' | 'chat'
/** The last place of each kind of window. A kind with none opens at its default size, where the window system puts it. */
export type Places = { readonly [K in WindowKind]?: Place }
export interface Screen { readonly bounds: Box; readonly workArea: Box }

const isObject = (raw: unknown): raw is { readonly [key: string]: unknown } => raw !== null && typeof raw === 'object' && !Array.isArray(raw)
const isBox = (raw: unknown): raw is Box => isObject(raw)
  && [raw.x, raw.y].every(Number.isSafeInteger) && [raw.width, raw.height].every(side => Number.isSafeInteger(side) && (side as number) > 0)
const isPlace = (raw: unknown): raw is Place => isObject(raw) && isBox(raw.box) && typeof raw.maximized === 'boolean'
const KINDS: ReadonlySet<string> = new Set<WindowKind>(['main', 'chat'])

export const WINDOW_PLACES: Preference<Places> = {
  file: 'window-places.json', key: 'places', fallback: {},
  is: (raw): raw is Places => isObject(raw) && Object.entries(raw).every(([kind, place]) => KINDS.has(kind) && isPlace(place))
}

export const CHATS_ON_TOP: Preference<readonly SessionId[]> = {
  file: 'chats-on-top.json', key: 'chats', fallback: [],
  is: (raw): raw is readonly SessionId[] => Array.isArray(raw) && raw.every(id => typeof id === 'string' && id !== '')
}

/** A Wayland compositor neither lets an app place its windows nor keep one in front. Electron names the platform it picked in this switch. */
export const canPlaceWindows = (platform: NodeJS.Platform, ozonePlatform: string) => platform !== 'linux' || ozonePlatform !== 'wayland'

const holds = (area: Box, x: number, y: number) => x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height
const middleOf = ({ x, y, width, height }: Box) => [x + width / 2, y + height / 2] as const
const screenUnder = (box: Box, screens: readonly Screen[]) => screens.find(screen => holds(screen.bounds, ...middleOf(box))) ?? null

/** The place as kept while its middle is on a screen still there. Otherwise it moves to the primary screen, shrunk to fit and centred, so all of it shows. */
export function onScreen(place: Place, screens: readonly Screen[], primary: Screen): Place {
  if (screenUnder(place.box, screens) !== null) return place
  const area = primary.workArea
  const width = Math.min(place.box.width, area.width)
  const height = Math.min(place.box.height, area.height)
  return { ...place, box: { x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2), width, height } }
}

const STEP = 28
const MAX_STEPS = 50

/** The box moved down and right past each open window whose corner it would cover, back to the area's corner when it would run off the area. */
export function besideOthers(box: Box, open: readonly Box[], area: Box): Box {
  let at = box
  for (let step = 0; step < MAX_STEPS && open.some(other => other.x === at.x && other.y === at.y); step++) {
    const next = { ...at, x: at.x + STEP, y: at.y + STEP }
    at = next.x + next.width > area.x + area.width || next.y + next.height > area.y + area.height ? { ...at, x: area.x, y: area.y } : next
  }
  return at
}

export interface PlacedWindow {
  getNormalBounds(): Box
  isMaximized(): boolean
  isDestroyed(): boolean
  on(event: 'move', listener: () => void): unknown
  on(event: 'resize', listener: () => void): unknown
  on(event: 'maximize', listener: () => void): unknown
  on(event: 'unmaximize', listener: () => void): unknown
  on(event: 'close', listener: () => void): unknown
  once(event: 'closed', listener: () => void): unknown
}

export interface Clock { after(ms: number, run: () => void): () => void }
const TIMERS: Clock = {
  after: (ms, run) => {
    const timer = setTimeout(run, ms)
    return () => clearTimeout(timer)
  }
}

export interface WindowPlaces {
  /** Where the next window of this kind opens. null: at its default size, where the window system puts it. */
  placeFor(kind: WindowKind): Place | null
  /** Keeps the window's place once a move or resize has settled, at once when it is maximized or restored, and as it closes. */
  follow(window: PlacedWindow, kind: WindowKind): void
}

/** How long a window must stay still before its place is written, so a drag writes once. */
export const SETTLE_MS = 500

export function windowPlaces(store: Pick<PreferenceStore<Places>, 'get' | 'set'>, screens: () => { readonly all: readonly Screen[]; readonly primary: Screen }, clock = TIMERS): WindowPlaces {
  const open = new Map<PlacedWindow, WindowKind>()
  return {
    placeFor: kind => {
      const saved = store.get()[kind]
      if (saved === undefined) return null
      const { all, primary } = screens()
      const place = onScreen(saved, all, primary)
      const others = [...open].flatMap(([window, held]) => (held === kind && !window.isDestroyed() ? [window.getNormalBounds()] : []))
      return { ...place, box: besideOthers(place.box, others, (screenUnder(place.box, all) ?? primary).workArea) }
    },
    follow: (window, kind) => {
      open.set(window, kind)
      let cancel = () => {}
      const keep = () => {
        cancel()
        if (!window.isDestroyed()) store.set({ ...store.get(), [kind]: { box: window.getNormalBounds(), maximized: window.isMaximized() } })
      }
      const settle = () => {
        cancel()
        cancel = clock.after(SETTLE_MS, keep)
      }
      window.on('move', settle)
      window.on('resize', settle)
      window.on('maximize', keep)
      window.on('unmaximize', keep)
      window.on('close', keep)
      window.once('closed', () => {
        cancel()
        open.delete(window)
      })
    }
  }
}
