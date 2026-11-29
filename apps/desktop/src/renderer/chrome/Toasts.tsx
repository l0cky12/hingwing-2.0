import { useLayoutEffect, useState, type CSSProperties } from 'react'
import type { Toast } from '../../ipc-contract'
import { line } from '../setup/ConnectionCard'
import { run, useTopic } from '../store'

const Cross = () => <svg {...line(14, 2)}><path d="M6 6l12 12M18 6 6 18" /></svg>

const dismiss = (toast: Toast) => void run({ do: 'dismissToast', id: toast.id })

const GAP = 16
const WIDTH = 340

/** A web page or PDF in the preview is a view main draws over the window, which would hide the stack and take its clicks, so the stack sits left of it. */
function placeOf(): CSSProperties {
  const page = document.querySelector('.preview-page')?.getBoundingClientRect()
  if (page === undefined || page.width === 0) return {}
  return { right: window.innerWidth - page.left + GAP, width: Math.max(0, Math.min(WIDTH, page.left - 2 * GAP)) }
}

/** The toasts main shows while the window has focus, over everything the window draws, Settings included. A click opens the toast's chat. */
export function Toasts() {
  const toasts = useTopic('toasts') ?? []
  const [place, setPlace] = useState<CSSProperties>({})
  useLayoutEffect(() => {
    if (toasts.length > 0) setPlace(placeOf())
  }, [toasts])
  const open = (toast: Toast) => {
    dismiss(toast)
    if (toast.opens !== null) void run({ do: 'open', ref: { kind: 'chat', sessionId: toast.opens } })
  }
  return (
    <div className="toasts" role="status" style={place}>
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
