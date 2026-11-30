/** The part of a row the reader sees at the thread's top edge, and how far below that edge its top sits. */
export interface Anchor { readonly node: Element; readonly top: number }

/**
 * The parts of each row, as a turn's request and reply. The line about earlier turns stays at the top while turns arrive
 * under it, and a turn's date goes when an earlier turn of that day arrives, so neither holds the reader's place.
 */
const rowsOf = (scroller: HTMLElement) => scroller.querySelectorAll('#transcript > :not(.earlier) > :not(.when)')

export function anchorIn(scroller: HTMLElement): Anchor | null {
  const rows = rowsOf(scroller)
  if (rows.length === 0) return null
  const edge = scroller.getBoundingClientRect().top
  let low = 0
  let high = rows.length - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (rows[middle]!.getBoundingClientRect().bottom > edge) high = middle
    else low = middle + 1
  }
  const node = rows[low]!
  return { node, top: node.getBoundingClientRect().top - edge }
}

/** Scrolls the thread so the anchor sits where it was, and returns how far it had moved. */
export function holdAnchor(scroller: HTMLElement, anchor: Anchor): number {
  if (!anchor.node.isConnected) return 0
  const moved = anchor.node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.top
  if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved
  return moved
}

/** Within about a screen of the thread's top, where earlier turns are read before the reader reaches them. */
export const nearTop = (scroller: HTMLElement) => scroller.scrollTop < scroller.clientHeight
