import { describe, expect, it } from 'vitest'
import { FIT, MAX_SCALE, nameOf, opened, shownIndex, transformOf, viewerReducer, zoomLabel, type Frame, type PictureId, type ViewerAction, type ViewerState } from '../src/renderer/chat/gallery-model'

const [A, B, C, D] = ['a', 'b', 'c', 'd'] as [PictureId, PictureId, PictureId, PictureId]
const ORDER = [A, B, C]
/** A 2000 x 1000 picture in an 800 x 600 box: it fits at 40%. */
const BIG: Frame = { natural: { w: 2000, h: 1000 }, box: { w: 800, h: 600 } }
/** A 200 x 100 picture in the same box: it fits at 100%. */
const SMALL: Frame = { natural: { w: 200, h: 100 }, box: { w: 800, h: 600 } }
const CENTRE = { x: 0, y: 0 }

const run = (state: ViewerState, ...actions: ViewerAction[]) => actions.reduce(viewerReducer, state)
const zoomedIn = (state: ViewerState, frame = BIG) => viewerReducer(state, { do: 'toggle', at: CENTRE, frame })
/** Where the picture point drawn at `at` sits, in picture pixels from its centre. */
function pictureAt(state: ViewerState, frame: Frame, at: { x: number; y: number }) {
  const [, x, y, scale] = /translate\(-50%, -50%\) translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(transformOf(state.view, frame))!.map(Number)
  return { x: (at.x - x!) / scale!, y: (at.y - y!) / scale! }
}

describe('stepping through the chat', () => {
  it('shows the next picture at fit, even when the last one was zoomed', () => {
    const zoomed = zoomedIn(opened(A, ORDER))
    expect(zoomed.view.k).toBe('zoomed')
    expect(viewerReducer(zoomed, { do: 'step', by: 1, order: ORDER })).toEqual({ current: B, index: 1, view: FIT })
  })

  it('stops at the first and the last picture and changes nothing', () => {
    const first = opened(A, ORDER)
    const last = opened(C, ORDER)
    expect(viewerReducer(first, { do: 'step', by: -1, order: ORDER })).toBe(first)
    expect(viewerReducer(last, { do: 'step', by: 1, order: ORDER })).toBe(last)
  })

  it('goes to the first and the last picture at fit on Home and End', () => {
    const zoomed = zoomedIn(opened(B, ORDER))
    expect(viewerReducer(zoomed, { do: 'go', to: 'first', order: ORDER })).toEqual({ current: A, index: 0, view: FIT })
    expect(viewerReducer(zoomed, { do: 'go', to: 'last', order: ORDER })).toEqual({ current: C, index: 2, view: FIT })
  })

  it('goes to a picture picked in the strip', () => {
    expect(viewerReducer(opened(A, ORDER), { do: 'go', to: C, order: ORDER })).toEqual({ current: C, index: 2, view: FIT })
  })

  it('leaves the same picture shown when a picture arrives before it', () => {
    const state = opened(B, ORDER)
    const grown = [D, A, B, C]
    expect(grown[shownIndex(grown, state)!]).toBe(B)
    expect(viewerReducer(state, { do: 'step', by: 1, order: grown })).toMatchObject({ current: C })
  })

  it('shows the picture now at its place when the shown one leaves the chat, and closes when none are left', () => {
    const state = opened(B, ORDER)
    expect(shownIndex([A, C], state)).toBe(1)
    expect(shownIndex([A], state)).toBe(0)
    expect(shownIndex([], state)).toBeNull()
  })
})

describe('zooming', () => {
  it('keeps the point under the pointer still', () => {
    const at = { x: 150, y: -80 }
    const before = pictureAt(opened(A, ORDER), BIG, at)
    const once = viewerReducer(opened(A, ORDER), { do: 'zoom', factor: 3, at, frame: BIG })
    const twice = viewerReducer(once, { do: 'zoom', factor: 1.5, at, frame: BIG })
    for (const state of [once, twice]) {
      const after = pictureAt(state, BIG, at)
      expect(after.x).toBeCloseTo(before.x)
      expect(after.y).toBeCloseTo(before.y)
    }
  })

  it('comes back to fit past fit, and stops at 8x', () => {
    const state = opened(A, ORDER)
    const zoomed = viewerReducer(state, { do: 'zoom', factor: 2, at: CENTRE, frame: BIG })
    expect(viewerReducer(zoomed, { do: 'zoom', factor: 0.1, at: CENTRE, frame: BIG }).view).toEqual(FIT)
    expect(viewerReducer(state, { do: 'zoom', factor: 0.5, at: CENTRE, frame: BIG })).toBe(state)
    const most = viewerReducer(state, { do: 'zoom', factor: 1000, at: CENTRE, frame: BIG })
    expect(most.view).toMatchObject({ k: 'zoomed', scale: MAX_SCALE })
    expect(viewerReducer(most, { do: 'zoom', factor: 2, at: CENTRE, frame: BIG })).toBe(most)
  })

  it('shows a shrunk picture at 100% on double-click, and at fit again on the next', () => {
    const once = zoomedIn(opened(A, ORDER), BIG)
    expect(once.view).toMatchObject({ k: 'zoomed', scale: 1 })
    expect(zoomedIn(once, BIG).view).toEqual(FIT)
  })

  it('shows a picture that already fits at 100% at 2x on double-click', () => {
    expect(zoomedIn(opened(A, ORDER), SMALL).view).toMatchObject({ k: 'zoomed', scale: 2 })
  })

  it('says Fit, then 100%', () => {
    const state = opened(A, ORDER)
    expect(zoomLabel(state.view)).toBe('Fit')
    expect(zoomLabel(zoomedIn(state).view)).toBe('100%')
  })

  it('goes back to fit on 0', () => {
    expect(run(opened(A, ORDER), { do: 'zoom', factor: 3, at: CENTRE, frame: BIG }, { do: 'fit' }).view).toEqual(FIT)
  })
})

describe('panning', () => {
  it('does nothing at fit', () => {
    const state = opened(A, ORDER)
    expect(viewerReducer(state, { do: 'pan', by: { x: 50, y: 50 }, frame: BIG })).toBe(state)
  })

  it('never pulls the picture edge inside the box', () => {
    // At 100% the 2000 x 1000 picture overhangs the 800 x 600 box by 600 and 200 on each side.
    const dragged = run(zoomedIn(opened(A, ORDER)), { do: 'pan', by: { x: 5000, y: -5000 }, frame: BIG })
    expect(dragged.view).toMatchObject({ pan: { x: 600, y: -200 } })
    expect(run(dragged, { do: 'pan', by: { x: -100, y: 0 }, frame: BIG }).view).toMatchObject({ pan: { x: 500, y: -200 } })
  })

  it('keeps a picture narrower than the box centred on that axis', () => {
    const wide: Frame = { natural: { w: 2000, h: 200 }, box: { w: 800, h: 600 } }
    const dragged = run(zoomedIn(opened(A, ORDER), wide), { do: 'pan', by: { x: 100, y: 100 }, frame: wide })
    expect(dragged.view).toMatchObject({ pan: { x: 100, y: 0 } })
  })

  it('keeps the drawn pan inside the clamp after the window resizes', () => {
    const dragged = run(zoomedIn(opened(A, ORDER)), { do: 'pan', by: { x: 600, y: 200 }, frame: BIG })
    const shrunk: Frame = { natural: BIG.natural, box: { w: 1600, h: 900 } }
    expect(transformOf(dragged.view, shrunk)).toBe('translate(-50%, -50%) translate(200px, 50px) scale(1)')
  })
})

describe('the name Save suggests', () => {
  it.each([
    ['the address file name for a web image', { kind: 'web', url: 'https://example.com/charts/q3%20sales.png?v=2' }, 'a chart', 'q3 sales.png'],
    ['the file name for a tool image', { kind: 'tool', sessionId: 's1', path: '/tmp/run/shot.png' }, 'shot.png', 'shot.png'],
    ['the attachment name for a sent one', { kind: 'attachment', id: 'x1' }, 'holiday.jpg', 'holiday.jpg'],
    ['the alt for an address with no file name', { kind: 'web', url: 'https://example.com/' }, 'a chart', 'a chart'],
    ['"image" when there is nothing', null, '', 'image']
  ] as const)('is %s', (_, request, alt, want) => {
    expect(nameOf(request as never, alt)).toBe(want)
  })
})
