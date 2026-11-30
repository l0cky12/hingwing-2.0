import type { ImageRequest } from '../../ipc-contract'

declare const pictureBrand: unique symbol
export type PictureId = string & { readonly [pictureBrand]: true }

export interface Picture {
  readonly id: PictureId
  readonly url: string
  readonly blob: Blob
  readonly alt: string
  readonly name: string
}

export interface Size { readonly w: number; readonly h: number }
export interface Point { readonly x: number; readonly y: number }
export interface Frame { readonly natural: Size; readonly box: Size }

export type View = { readonly k: 'fit' } | { readonly k: 'zoomed'; readonly scale: number; readonly pan: Point }
export const FIT: View = { k: 'fit' }

export interface ViewerState { readonly current: PictureId; readonly lastIndex: number; readonly view: View }

export type ViewerAction =
  | { readonly do: 'step'; readonly by: -1 | 1; readonly order: readonly PictureId[] }
  | { readonly do: 'go'; readonly to: 'first' | 'last' | PictureId; readonly order: readonly PictureId[] }
  | { readonly do: 'zoom'; readonly factor: number; readonly at: Point; readonly frame: Frame }
  | { readonly do: 'toggle'; readonly at: Point; readonly frame: Frame }
  | { readonly do: 'pan'; readonly by: Point; readonly frame: Frame }
  | { readonly do: 'fit' }

export const MAX_SCALE = 8
export const CENTRE: Point = { x: 0, y: 0 }

const showing = (current: PictureId, lastIndex: number): ViewerState => ({ current, lastIndex, view: FIT })

export const opened = (id: PictureId, order: readonly PictureId[]): ViewerState => showing(id, Math.max(0, order.indexOf(id)))

export function shownIndex(order: readonly PictureId[], state: ViewerState): number | null {
  const at = order.indexOf(state.current)
  if (at !== -1) return at
  return order.length === 0 ? null : Math.min(state.lastIndex, order.length - 1)
}

export const fitScale = ({ natural, box }: Frame): number => Math.min(1, box.w / natural.w, box.h / natural.h)
export const scaleOf = (view: View, frame: Frame): number => (view.k === 'fit' ? fitScale(frame) : view.scale)

const reach = (drawn: number, box: number) => Math.max(0, (drawn - box) / 2)
const clampTo = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value)) || 0

function clamped(pan: Point, scale: number, { natural, box }: Frame): Point {
  return { x: clampTo(pan.x, reach(natural.w * scale, box.w)), y: clampTo(pan.y, reach(natural.h * scale, box.h)) }
}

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

export function transformOf(view: View, frame: Frame): string {
  const scale = scaleOf(view, frame)
  const pan = view.k === 'zoomed' ? clamped(view.pan, scale, frame) : CENTRE
  return `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${scale})`
}

export const zoomLabel = (view: View): string => (view.k === 'fit' ? 'Fit' : `${Math.round(view.scale * 100)}%`)

export type ViewerKey = { readonly do: 'step'; readonly by: -1 | 1 } | { readonly do: 'go'; readonly to: 'first' | 'last' } | { readonly do: 'zoom'; readonly factor: number } | { readonly do: 'fit' }

export const ZOOM_IN = 1.25
export const ZOOM_OUT = 0.8

/** Keys the open viewer takes. Escape is the dialog's own cancel. */
export const VIEWER_KEYS: Readonly<Record<string, ViewerKey>> = {
  ArrowLeft: { do: 'step', by: -1 }, ArrowRight: { do: 'step', by: 1 }, Home: { do: 'go', to: 'first' }, End: { do: 'go', to: 'last' },
  '+': { do: 'zoom', factor: ZOOM_IN }, '=': { do: 'zoom', factor: ZOOM_IN }, '-': { do: 'zoom', factor: ZOOM_OUT }, '0': { do: 'fit' }
}

export function actionOf(key: ViewerKey, order: readonly PictureId[], frame: Frame | null): ViewerAction | null {
  switch (key.do) {
    case 'step':
    case 'go': return { ...key, order }
    case 'zoom': return frame === null ? null : { ...key, at: CENTRE, frame }
    case 'fit': return key
  }
}

const lastPart = (path: string) => path.split(/[\\/]/).at(-1) ?? ''

function decoded(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export function nameOf(request: ImageRequest | null, alt: string): string {
  const named = request?.kind === 'web' ? decoded(lastPart(URL.parse(request.url)?.pathname ?? '')) : request?.kind === 'tool' ? lastPart(request.path) : ''
  return named.trim() || alt.trim() || 'image'
}
