/** A view that takes the chat's place in the window. */
export type AsideView = 'needs-you' | 'tasks'

type Listener = (view: AsideView) => void
const listeners = new Set<Listener>()

/** Asks the chat window to show a view, from outside its tree, as the palette does. */
export function showAside(view: AsideView) {
  for (const listener of [...listeners]) listener(view)
}

export function onShowAside(listener: Listener): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
