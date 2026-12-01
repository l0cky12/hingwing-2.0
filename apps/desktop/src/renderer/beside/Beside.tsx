import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { BESIDE_BOUNDS, type Beside, type PaneLayout } from '../../ipc-contract'
import { ComputerView } from '../computer/Computer'
import { SidePanel } from '../panel/SidePanel'
import { usePanelTabs } from '../panel/tabs'
import { Preview } from '../preview/Preview'
import { run, useTopic } from '../store'
import { useRoom } from './room'

/** How far one arrow key moves the divider, in px. */
const STEP = 16

/** A width the window shows before main has kept it. `width` null: the holder's default. */
interface Held { readonly width: number | null }

interface Drag { readonly pointer: number; readonly x: number; readonly from: number; readonly to: number }

const clampTo = (beside: Beside, width: number) => Math.round(Math.min(BESIDE_BOUNDS[beside].max, Math.max(BESIDE_BOUNDS[beside].min, width)))

function useDrawnWidth(column: RefObject<HTMLElement | null>): number | null {
  const [drawn, setDrawn] = useState<number | null>(null)
  useEffect(() => {
    const element = column.current
    if (element === null) return
    const observer = new ResizeObserver(() => setDrawn(Math.round(element.getBoundingClientRect().width)))
    observer.observe(element)
    return () => observer.disconnect()
  }, [column])
  return drawn
}

interface ColumnProps {
  readonly beside: Beside
  readonly label: string
  /** `page`: a page that fills the window, with the chat in a fixed column at its side and no divider. */
  readonly layout?: PaneLayout
  readonly children: ReactNode
}

/**
 * The room beside the chat, with the divider on its left edge. A drag or an arrow key sets the width live, and main keeps it
 * once the drag ends. A double-click gives the holder its default width back.
 */
export function BesideColumn({ beside, label, layout = 'beside', children }: ColumnProps) {
  const kept = useTopic('besideWidths')?.[beside] ?? null
  const column = useRef<HTMLDivElement>(null)
  const drawn = useDrawnWidth(column)
  const [held, setHeld] = useState<Held | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  useEffect(() => setHeld(null), [kept])

  const keep = (width: number | null) => {
    setHeld({ width })
    void run({ do: 'setBesideWidth', beside, width })
  }
  const from = () => column.current?.getBoundingClientRect().width ?? BESIDE_BOUNDS[beside].min
  const width = drag?.to ?? (held === null ? kept : held.width)

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    const start = from()
    setDrag({ pointer: event.pointerId, x: event.clientX, from: start, to: clampTo(beside, start) })
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag?.pointer !== event.pointerId) return
    setDrag({ ...drag, to: clampTo(beside, drag.from + drag.x - event.clientX) })
  }
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (drag?.pointer !== event.pointerId) return
    setDrag(null)
    if (drag.to !== Math.round(drag.from)) keep(drag.to)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === 'ArrowLeft' ? STEP : event.key === 'ArrowRight' ? -STEP : null
    if (by === null) return
    event.preventDefault()
    keep(clampTo(beside, from() + by))
  }

  const style = width === null ? undefined : ({ '--beside-width': `${width}px` } as CSSProperties)
  return (
    <div ref={column} className="beside" data-holds={beside} data-layout={layout} style={style}>
      {layout === 'beside' && (
        <div
          className="beside-divider" role="separator" aria-orientation="vertical" aria-label={`${label} width`} tabIndex={0}
          aria-valuenow={drawn ?? undefined} aria-valuemin={BESIDE_BOUNDS[beside].min} aria-valuemax={BESIDE_BOUNDS[beside].max}
          data-dragging={drag === null ? undefined : ''}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
          onKeyDown={onKeyDown} onDoubleClick={() => keep(null)}
        />
      )}
      {children}
    </div>
  )
}

/** Whatever holds the room beside the chat, in its column, or nothing while the holder has nothing to show. */
export function BesideRoom() {
  const room = useRoom()
  const preview = useTopic('preview')
  const screen = useTopic('screen') ?? null
  const panel = usePanelTabs(room.tab)
  switch (room.holds) {
    case 'preview': return preview?.state === 'open' && <BesideColumn beside="preview" label="Preview" layout={preview.layout}><Preview preview={preview} /></BesideColumn>
    case 'screen': return screen !== null && <BesideColumn beside="screen" label="Screen"><ComputerView view={screen} /></BesideColumn>
    case 'panel': return panel.chat !== null && panel.shown !== null && (
      <BesideColumn beside="panel" label="Side panel"><SidePanel chat={panel.chat} tabs={panel.tabs} shown={panel.shown} /></BesideColumn>
    )
    case null: return null
  }
}
