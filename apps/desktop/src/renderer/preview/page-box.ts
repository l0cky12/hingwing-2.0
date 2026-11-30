import { useSyncExternalStore } from 'react'
import type { Rect } from '../../ipc-contract'

/** Where main draws a web page or PDF of the preview over the window, as the pane last measured it. null while none is drawn. */
let box: Rect | null = null
const listeners = new Set<() => void>()

export function placePageBox(next: Rect | null): void {
  if (JSON.stringify(next) === JSON.stringify(box)) return
  box = next
  for (const listener of [...listeners]) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const usePageBox = (): Rect | null => useSyncExternalStore(subscribe, () => box, () => null)
