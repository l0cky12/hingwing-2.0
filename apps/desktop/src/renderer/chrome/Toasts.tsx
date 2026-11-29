import type { CSSProperties } from 'react'
import type { Rect, Toast } from '../../ipc-contract'
import { usePageBox } from '../preview/page-box'
import { line } from '../setup/ConnectionCard'
import { run, useTopic } from '../store'

const Cross = () => <svg {...line(14, 2)}><path d="M6 6l12 12M18 6 6 18" /></svg>

const dismiss = (toast: Toast) => void run({ do: 'dismissToast', id: toast.id })

const GAP = 16
const WIDTH = 340

/**
 * Main draws a web page or PDF of the preview over the window, where it would hide the stack and take its clicks, so the stack
 * goes to the wider side the page leaves uncovered.
 */
export function besidePage(page: Rect, windowWidth: number): CSSProperties {
  const left = page.x
  const right = windowWidth - (page.x + page.width)
  const width = (room: number) => Math.min(WIDTH, Math.max(0, room - 2 * GAP))
  return right >= left ? { right: GAP, width: width(right) } : { right: windowWidth - page.x + GAP, width: width(left) }
}

/** The toasts main shows while the window has focus, over everything the window draws, Settings included. A click opens the toast's chat. */
export function Toasts() {
  const toasts = useTopic('toasts') ?? []
  const page = usePageBox()
  const open = (toast: Toast) => {
    dismiss(toast)
    if (toast.opens !== null) void run({ do: 'open', ref: { kind: 'chat', sessionId: toast.opens } })
  }
  return (
    <div className="toasts" role="status" style={page === null ? undefined : besidePage(page, window.innerWidth)}>
      {toasts.map(toast => (
        <div key={toast.id} className="toast">
          <button type="button" className="toast-open" onClick={() => open(toast)}>
            <span className="toast-title">{toast.title}</span>
            {toast.body !== '' && <span className="toast-body">{toast.body}</span>}
          </button>
          <button type="button" className="toast-close" aria-label="Close notification" onClick={() => dismiss(toast)}><Cross /></button>
        </div>
      ))}
    </div>
  )
}
