import { createContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../chrome/icons'
import { copyPicture, IDLE, savePicture, type Said } from './gallery-actions'
import {
  actionOf, CENTRE, MAX_SCALE, opened, shownIndex, transformOf, VIEWER_KEYS, viewerReducer, ZOOM_IN, ZOOM_OUT, zoomLabel,
  type Frame, type Picture, type PictureId, type Point, type Size, type View, type ViewerAction
} from './gallery-model'

export interface Shelf {
  show(picture: Picture, opener: HTMLElement): () => void
  open(id: PictureId): void
}
export const ShelfContext = createContext<Shelf | null>(null)

function shelfStore() {
  const held = new Map<PictureId, { readonly picture: Picture; readonly opener: HTMLElement }>()
  const listeners = new Set<() => void>()
  let version = 0
  const changed = () => {
    version++
    for (const listener of listeners) listener()
  }
  return {
    show(picture: Picture, opener: HTMLElement) {
      held.set(picture.id, { picture, opener })
      changed()
      return () => {
        held.delete(picture.id)
        changed()
      }
    },
    opener: (id: PictureId) => held.get(id)?.opener,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    version: () => version,
    inDocumentOrder: (): readonly Picture[] =>
      [...held.values()].sort((a, b) => (a.opener.compareDocumentPosition(b.opener) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(({ picture }) => picture)
  }
}
type ShelfStore = ReturnType<typeof shelfStore>

export function Gallery({ scope = null, children }: { readonly scope?: string | null; readonly children: ReactNode }) {
  const [store] = useState(shelfStore)
  const [open, setOpen] = useState<PictureId | null>(null)
  const [seen, setSeen] = useState(scope)
  if (seen !== scope) {
    setSeen(scope)
    setOpen(null)
  }
  const shelf = useMemo<Shelf>(() => ({ show: store.show, open: setOpen }), [store])
  return (
    <ShelfContext value={shelf}>
      {children}
      {open !== null && (
        <Viewer
          store={store}
          opener={open}
          onClose={() => {
            setOpen(null)
            const opener = store.opener(open)
            if (opener?.isConnected) opener.focus()
          }}
        />
      )}
    </ShelfContext>
  )
}

const BUSY: Said = { s: 'busy' }

function Viewer({ store, opener, onClose }: { readonly store: ShelfStore; readonly opener: PictureId; readonly onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const version = useSyncExternalStore(store.subscribe, store.version)
  const pictures = useMemo(() => store.inDocumentOrder(), [store, version])
  const order = useMemo(() => pictures.map(({ id }) => id), [pictures])
  const [state, dispatch] = useReducer(viewerReducer, opener, id => opened(id, order))
  const index = shownIndex(order, state)
  const picture = index === null ? null : pictures[index]!
  const [natural, setNatural] = useState<{ readonly id: PictureId; readonly size: Size } | null>(null)
  const [box, setBox] = useState<Size | null>(null)
  const frame: Frame | null = picture !== null && natural?.id === picture.id && box !== null ? { natural: natural.size, box } : null
  const [said, setSaid] = useState<{ readonly id: PictureId; readonly said: Said } | null>(null)

  useEffect(() => {
    const shown = dialog.current
    if (shown === null) return
    if (!shown.open) shown.showModal()
    shown.querySelector<HTMLElement>('.pic-close')?.focus()
  }, [])

  useLayoutEffect(() => {
    if (picture === null) dialog.current?.close()
    else if (picture.id !== state.current) dispatch({ do: 'go', to: picture.id, order })
  })

  const run = (job: (picture: Picture) => Promise<Said>) => async () => {
    if (picture === null) return
    const { id } = picture
    setSaid({ id, said: BUSY })
    const answer = await job(picture)
    setSaid(held => (held?.id === id ? { id, said: answer } : held))
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="pic-viewer"
      aria-label={picture === null || picture.alt === '' ? 'Image' : picture.alt}
      onClose={onClose}
      onKeyDown={event => {
        event.stopPropagation()
        const key = event.altKey || event.ctrlKey || event.metaKey ? undefined : VIEWER_KEYS[event.key]
        if (key === undefined) return
        event.preventDefault()
        const action = actionOf(key, order, frame)
        if (action !== null) dispatch(action)
      }}
    >
      {picture !== null && index !== null && (
        <ViewerBody
          pictures={pictures} index={index} view={state.view} frame={frame} said={said?.id === picture.id ? said.said : IDLE}
          on={{
            dispatch,
            save: run(shown => savePicture(shown, window.highwing)),
            copy: run(shown => copyPicture(shown, window.highwing)),
            close: () => dialog.current?.close(),
            natural: size => setNatural({ id: picture.id, size }),
            box: setBox
          }}
        />
      )}
    </dialog>,
    document.body
  )
}

export interface ViewerHandlers {
  dispatch(action: ViewerAction): void
  save(): void
  copy(): void
  close(): void
  natural(size: Size): void
  box(size: Size): void
}

function wordsOf(said: Said): string {
  switch (said.s) {
    case 'idle':
    case 'busy': return ''
    case 'saved': return `Saved ${said.name}`
    case 'copied': return 'Copied'
    case 'failed': return said.message
  }
}

/** A control that is off stays focusable: a disabled button that had focus drops it to the page, and the viewer's keys with it. */
const off = (isOff: boolean, press: () => void) => ({ 'aria-disabled': isOff || undefined, onClick: isOff ? undefined : press })

export function ViewerBody({ pictures, index, view, frame, said, on }: {
  readonly pictures: readonly Picture[]; readonly index: number; readonly view: View; readonly frame: Frame | null; readonly said: Said; readonly on: ViewerHandlers
}) {
  const picture = pictures[index]!
  const order = pictures.map(({ id }) => id)
  const several = pictures.length > 1
  const act = (action: ViewerAction | null) => {
    if (action !== null) on.dispatch(action)
  }
  const working = said.s === 'busy'
  return (
    <>
      <header className="pic-bar">
        <p className="pic-head">
          {several && <span className="pic-count">{index + 1} of {pictures.length}</span>}
          {picture.alt !== '' && <span className="pic-title" title={picture.alt}>{picture.alt}</span>}
        </p>
        {several && (
          <div className="pic-tools">
            <button type="button" aria-label="Previous image" title="Previous image" {...off(index === 0, () => act(actionOf({ do: 'step', by: -1 }, order, frame)))}>
              <Icon name="previous" />
            </button>
            <button type="button" aria-label="Next image" title="Next image" {...off(index === pictures.length - 1, () => act(actionOf({ do: 'step', by: 1 }, order, frame)))}>
              <Icon name="next" />
            </button>
          </div>
        )}
        <div className="pic-tools" role="group" aria-label="Zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out" {...off(frame === null || view.k === 'fit', () => act(actionOf({ do: 'zoom', factor: ZOOM_OUT }, order, frame)))}>
            <Icon name="zoomOut" />
          </button>
          <button type="button" className="pic-zoom" title="Switch between fit and zoomed in" {...off(frame === null, () => act(frame && { do: 'toggle', at: CENTRE, frame }))}>
            {zoomLabel(view)}
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in" {...off(frame === null || (view.k === 'zoomed' && view.scale >= MAX_SCALE), () => act(actionOf({ do: 'zoom', factor: ZOOM_IN }, order, frame)))}>
            <Icon name="zoomIn" />
          </button>
        </div>
        <div className="pic-tools">
          <button type="button" aria-label="Save image" title="Save image" {...off(working, on.save)}>
            <Icon name="save" /><span>Save</span>
          </button>
          <button type="button" aria-label="Copy image" title="Copy image" {...off(working, on.copy)}>
            <Icon name="copy" /><span>Copy</span>
          </button>
        </div>
        <button type="button" className="pic-close" onClick={on.close}>
          <Icon name="close" /><span>Close</span>
        </button>
      </header>
      <p className="pic-said" role="status">{wordsOf(said)}</p>
      <Stage picture={picture} view={view} frame={frame} on={on} />
      {several && <Strip pictures={pictures} index={index} onPick={id => act({ do: 'go', to: id, order })} />}
    </>
  )
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const fromCentre = (element: Element, x: number, y: number): Point => {
  const rect = element.getBoundingClientRect()
  return { x: x - rect.left - rect.width / 2, y: y - rect.top - rect.height / 2 }
}
/** How far a pixel of wheel travel zooms. A trackpad pinch sends small Ctrl+wheel deltas, so it zooms more per pixel than a mouse wheel's notches. */
const ZOOM_PER_PIXEL = { wheel: 0.002, pinch: 0.01 }
/** Pixels in one wheel unit, indexed by `deltaMode`: DOM_DELTA_PIXEL (0), DOM_DELTA_LINE (1), DOM_DELTA_PAGE (2). */
const WHEEL_PIXELS: readonly number[] = [1, 16, 400]

function Stage({ picture, view, frame, on }: { readonly picture: Picture; readonly view: View; readonly frame: Frame | null; readonly on: ViewerHandlers }) {
  const stage = useRef<HTMLDivElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const { box, dispatch } = on

  useEffect(() => {
    const element = stage.current!
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) box({ w: entry.contentRect.width, h: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [box])

  const release = (id: number) => void pointers.current.delete(id)
  return (
    <div
      ref={stage}
      className="pic-stage"
      data-zoomed={view.k === 'zoomed' ? '' : undefined}
      onPointerDown={event => {
        if (event.pointerType === 'mouse' && event.button !== 0) return
        // Only a drag needs the pointer held. Held at fit, a click on the picture would land on the stage and close the viewer.
        if (view.k === 'zoomed') event.currentTarget.setPointerCapture(event.pointerId)
        pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
      }}
      onPointerMove={event => {
        const was = pointers.current.get(event.pointerId)
        if (was === undefined || frame === null) return
        if (event.buttons === 0) return release(event.pointerId)
        const now = { x: event.clientX, y: event.clientY }
        const [a, b] = [...pointers.current.values()]
        pointers.current.set(event.pointerId, now)
        const [c, d] = [...pointers.current.values()]
        if (pointers.current.size === 2 && a && b && c && d) {
          const middle = fromCentre(event.currentTarget, (c.x + d.x) / 2, (c.y + d.y) / 2)
          dispatch({ do: 'zoom', factor: distance(c, d) / Math.max(1, distance(a, b)), at: middle, frame })
        } else dispatch({ do: 'pan', by: { x: now.x - was.x, y: now.y - was.y }, frame })
      }}
      onPointerUp={event => release(event.pointerId)}
      onPointerCancel={event => release(event.pointerId)}
      onWheel={event => {
        if (frame === null) return
        const pixels = event.deltaY * (WHEEL_PIXELS[event.deltaMode] ?? 1)
        dispatch({ do: 'zoom', factor: Math.exp(-pixels * (event.ctrlKey ? ZOOM_PER_PIXEL.pinch : ZOOM_PER_PIXEL.wheel)), at: fromCentre(event.currentTarget, event.clientX, event.clientY), frame })
      }}
      onDoubleClick={event => {
        if (frame !== null) dispatch({ do: 'toggle', at: fromCentre(event.currentTarget, event.clientX, event.clientY), frame })
      }}
      onClick={event => {
        if (event.target === event.currentTarget && view.k === 'fit') on.close()
      }}
    >
      <img
        key={picture.id}
        alt={picture.alt}
        src={picture.url}
        draggable={false}
        onLoad={event => on.natural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight })}
        style={frame === null ? { visibility: 'hidden' } : { width: frame.natural.w, height: frame.natural.h, transform: transformOf(view, frame) }}
      />
    </div>
  )
}

function Strip({ pictures, index, onPick }: { readonly pictures: readonly Picture[]; readonly index: number; readonly onPick: (id: PictureId) => void }) {
  const list = useRef<HTMLOListElement>(null)
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    list.current?.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
  }, [index])
  return (
    <ol className="pic-strip" aria-label="Images in this chat" ref={list}>
      {pictures.map((picture, at) => (
        <li key={picture.id}>
          <button type="button" aria-label={picture.alt || picture.name} title={picture.alt || picture.name} aria-current={at === index ? 'true' : undefined} onClick={() => onPick(picture.id)}>
            <img alt="" src={picture.url} draggable={false} decoding="async" />
          </button>
        </li>
      ))}
    </ol>
  )
}
