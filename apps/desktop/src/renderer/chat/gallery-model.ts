import type { ImageRequest } from '../../ipc-contract'

declare const pictureBrand: unique symbol
/** One place the chat draws a picture. The same address shown in two replies is two pictures. */
export type PictureId = string & { readonly [pictureBrand]: true }

/**
 * A picture the chat has loaded and drawn. `url` belongs to the ImageView that drew it, which revokes it on unmount.
 * `blob` holds the bytes main sent, typed by main's sniff, so Save and Copy never ask main to load them again.
 */
export interface Picture {
  readonly id: PictureId
  readonly url: string
  readonly blob: Blob
  readonly alt: string
  /** What Save suggests. Main drops any extension and adds the one the bytes call for. */
  readonly name: string
}

export interface Size { readonly w: number; readonly h: number }
export interface Point { readonly x: number; readonly y: number }
/** The picture's own pixels and the box the viewer draws it in. Measured by the stage, never stored in state. */
export interface Frame { readonly natural: Size; readonly box: Size }

/**
 * `fit`: the whole picture in the box, never drawn larger than its own pixels. It has no pan, so a pan at fit can't exist.
 * `zoomed`: `scale` is screen pixels per picture pixel (1 is 100%). `pan` moves the picture's centre off the box's centre, in screen pixels.
 */
export type View = { readonly k: 'fit' } | { readonly k: 'zoomed'; readonly scale: number; readonly pan: Point }
export const FIT: View = { k: 'fit' }

/**
 * Exists only while the viewer is open. `index` is where `current` last stood, so the viewer stays near that place
 * when the picture leaves the chat, as after an edit or a regenerate.
 */
export interface ViewerState { readonly current: PictureId; readonly index: number; readonly view: View }

/** `order` is the shelf's ids in document order at the moment of the action. `at` is a point on screen, from the box's centre. */
export type ViewerAction =
  | { readonly do: 'step'; readonly by: -1 | 1; readonly order: readonly PictureId[] }
  | { readonly do: 'go'; readonly to: 'first' | 'last' | PictureId; readonly order: readonly PictureId[] }
  | { readonly do: 'zoom'; readonly factor: number; readonly at: Point; readonly frame: Frame }
  | { readonly do: 'toggle'; readonly at: Point; readonly frame: Frame }
  | { readonly do: 'pan'; readonly by: Point; readonly frame: Frame }
  | { readonly do: 'fit' }

export const MAX_SCALE = 8
const CENTRE: Point = { x: 0, y: 0 }

/** The only way a state names a picture. Every move to another picture comes back at FIT, so stepping always resets zoom. */
const showing = (current: PictureId, index: number): ViewerState => ({ current, index, view: FIT })

export const opened = (id: PictureId, order: readonly PictureId[]): ViewerState => showing(id, Math.max(0, order.indexOf(id)))

/** Which picture to draw: `current` while the chat still shows it, else the one now at its old place. null: the chat shows none, and the viewer closes. */
export function shownIndex(order: readonly PictureId[], state: ViewerState): number | null {
  const at = order.indexOf(state.current)
  if (at !== -1) return at
  return order.length === 0 ? null : Math.min(state.index, order.length - 1)
}

export const fitScale = ({ natural, box }: Frame): number => Math.min(1, box.w / natural.w, box.h / natural.h)
export const scaleOf = (view: View, frame: Frame): number => (view.k === 'fit' ? fitScale(frame) : view.scale)

/** How far the centre may move on one axis: none while the picture is narrower than the box, else until its edge meets the box's. */
const reach = (drawn: number, box: number) => Math.max(0, (drawn - box) / 2)
const clampTo = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value)) || 0

function clamped(pan: Point, scale: number, { natural, box }: Frame): Point {
  return { x: clampTo(pan.x, reach(natural.w * scale, box.w)), y: clampTo(pan.y, reach(natural.h * scale, box.h)) }
}

/** Draws the picture at `scale` with the picture point that was under `at` still under it. At or below the fit scale it is FIT. */
function zoomedTo(view: View, scale: number, at: Point, frame: Frame): View {
  const next = Math.min(MAX_SCALE, scale)
  if (next <= fitScale(frame)) return FIT
  const from = scaleOf(view, frame)
  const pan = view.k === 'zoomed' ? view.pan : CENTRE
  const kept = { x: at.x - ((at.x - pan.x) * next) / from, y: at.y - ((at.y - pan.y) * next) / from }
  return { k: 'zoomed', scale: next, pan: clamped(kept, next, frame) }
}

const sameView = (a: View, b: View) =>
  a.k === 'fit' ? b.k === 'fit' : b.k === 'zoomed' && a.scale === b.scale && a.pan.x === b.pan.x && a.pan.y === b.pan.y

function moved(state: ViewerState, order: readonly PictureId[], index: number): ViewerState {
  const id = order[index]
  if (id === undefined || (id === state.current && state.view.k === 'fit')) return state
  return showing(id, index)
}

function viewed(state: ViewerState, view: View): ViewerState {
  return sameView(state.view, view) ? state : { ...state, view }
}

/**
 * Steps stop at either end, with no wrap. An action that changes nothing returns `state` itself.
 * zoom: keeps the picture point under `at` still. Below the fit scale it becomes FIT. The scale stops at MAX_SCALE.
 * toggle: FIT goes to 100%, or to 2x when the picture already fits at 100%. Zoomed goes to FIT.
 * pan: only when zoomed, clamped so the picture's edge never comes inside the box's edge.
 */
export function viewerReducer(state: ViewerState, action: ViewerAction): ViewerState {
  switch (action.do) {
    case 'step': {
      const at = shownIndex(action.order, state)
      return at === null ? state : moved(state, action.order, at + action.by)
    }
    case 'go': {
      const { to, order } = action
      return moved(state, order, to === 'first' ? 0 : to === 'last' ? order.length - 1 : order.indexOf(to))
    }
    case 'zoom':
      return viewed(state, zoomedTo(state.view, scaleOf(state.view, action.frame) * action.factor, action.at, action.frame))
    case 'toggle':
      return viewed(state, state.view.k === 'zoomed' ? FIT : zoomedTo(FIT, fitScale(action.frame) < 1 ? 1 : 2, action.at, action.frame))
    case 'pan': {
      const { view } = state
      if (view.k === 'fit') return state
      return viewed(state, { ...view, pan: clamped({ x: view.pan.x + action.by.x, y: view.pan.y + action.by.y }, view.scale, action.frame) })
    }
    case 'fit':
      return viewed(state, FIT)
  }
}

/** The CSS transform the stage draws. Clamps pan here as well, so resizing the window while zoomed needs no action. */
export function transformOf(view: View, frame: Frame): string {
  const scale = scaleOf(view, frame)
  const pan = view.k === 'zoomed' ? clamped(view.pan, scale, frame) : CENTRE
  return `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${scale})`
}

/** What the viewer's zoom button says: "Fit" or a whole percentage such as "100%". */
export const zoomLabel = (view: View): string => (view.k === 'fit' ? 'Fit' : `${Math.round(view.scale * 100)}%`)

export type ViewerKey = { readonly do: 'step'; readonly by: -1 | 1 } | { readonly do: 'go'; readonly to: 'first' | 'last' } | { readonly do: 'zoom'; readonly factor: number } | { readonly do: 'fit' }

export const ZOOM_IN = 1.25
export const ZOOM_OUT = 0.8

/** Keys the open viewer takes. Escape is the dialog's own cancel. */
export const VIEWER_KEYS: Readonly<Record<string, ViewerKey>> = {
  ArrowLeft: { do: 'step', by: -1 }, ArrowRight: { do: 'step', by: 1 }, Home: { do: 'go', to: 'first' }, End: { do: 'go', to: 'last' },
  '+': { do: 'zoom', factor: ZOOM_IN }, '=': { do: 'zoom', factor: ZOOM_IN }, '-': { do: 'zoom', factor: ZOOM_OUT }, '0': { do: 'fit' }
}

const lastPart = (path: string) => path.split(/[\\/]/).at(-1) ?? ''

function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/**
 * The name Save suggests. web: the last part of the address's path, decoded. tool: the file's base name. attachment: its name,
 * which is the alt the attachment row passes. Falls back to the alt, then to "image".
 */
export function nameOf(request: ImageRequest | null, alt: string): string {
  const named = request?.kind === 'web' ? decoded(lastPart(URL.parse(request.url)?.pathname ?? '')) : request?.kind === 'tool' ? lastPart(request.path) : ''
  return named.trim() || alt.trim() || 'image'
}
