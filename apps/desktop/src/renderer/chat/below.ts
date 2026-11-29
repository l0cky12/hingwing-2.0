import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * The thread runs on under the composer (or a run's note), so its scrollbar reaches the window's bottom edge. This keeps
 * that strip's height as `--below` on the screen, which the thread's end makes room for, and the thread's scrollbar gutter
 * as `--gutter`, which the strip stays clear of. `onResize` gets the thread's distance from its end as it was before the
 * thread or the strip changed size.
 */
export function useBelow(scroller: RefObject<HTMLElement | null>, onResize: (distanceBefore: number) => void): void {
  const resized = useRef(onResize)
  resized.current = onResize
  useLayoutEffect(() => {
    const element = scroller.current
    const screen = element?.parentElement
    const below = screen?.querySelector<HTMLElement>(':scope > .composer, :scope > .run-note')
    if (element == null || screen == null || below == null) return
    const gutter = () => `${(element.offsetWidth - element.clientWidth) / 2}px`
    let room = below.offsetHeight
    let height = element.clientHeight
    screen.style.setProperty('--gutter', gutter())
    screen.style.setProperty('--below', `${room}px`)
    const observer = new ResizeObserver(() => {
      const next = below.offsetHeight
      screen.style.setProperty('--gutter', gutter())
      screen.style.setProperty('--below', `${next}px`)
      resized.current(element.scrollHeight - (next - room) - element.scrollTop - height)
      room = next
      height = element.clientHeight
    })
    // The border box, as `--below` changes only the thread's padding: a content box would ask again in the same frame.
    observer.observe(element, { box: 'border-box' })
    observer.observe(below)
    return () => {
      observer.disconnect()
      screen.style.removeProperty('--gutter')
      screen.style.removeProperty('--below')
    }
  }, [scroller])
}

/** Where `element` shows its content: below the bar it runs under and above the strip it runs on under. */
export function shownBounds(element: HTMLElement): { readonly top: number; readonly bottom: number } {
  const { top, bottom } = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  return { top: top + (parseFloat(style.scrollPaddingBlockStart) || 0), bottom: bottom - (parseFloat(style.scrollPaddingBlockEnd) || 0) }
}
