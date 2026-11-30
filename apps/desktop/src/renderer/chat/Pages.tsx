import type { PageView } from '@highwing/thread'
import { createContext, useContext, useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import { PAGE_REFUSED } from '../../ipc-contract'
import { baseName, FileCallContext } from './FilePath'
import { ImageSessionContext } from './Image'

export const NewestPagesContext = createContext<ReadonlyMap<string, string>>(new Map())

/** What the frame's script reports. Any script in the page can post the same shape, so these are only numbers to size by. */
export interface Measure { readonly height: number; readonly atEnd: boolean }

export function measureOf(data: unknown): Measure | null {
  if (typeof data !== 'object' || data === null) return null
  const { highwing, height, atEnd } = data as Record<string, unknown>
  return highwing === 'inline-page' && typeof height === 'number' && Number.isFinite(height) && typeof atEnd === 'boolean' ? { height, atEnd } : null
}

/** A short page fits its frame. A long one scrolls inside it, so the thread goes on around it. */
export const FRAME_HEIGHT = { floor: 120, cap: 480 } as const

export const frameHeightOf = (measure: Measure | null): number =>
  measure === null ? FRAME_HEIGHT.cap : Math.min(FRAME_HEIGHT.cap, Math.max(FRAME_HEIGHT.floor, Math.ceil(measure.height)))

type Frame = { readonly at: 'asking' } | { readonly at: 'shown'; readonly url: string } | { readonly at: 'refused'; readonly reason: string }

const ASKING: Frame = { at: 'asking' }
const TO_END = { highwing: 'inline-page', do: 'end' } as const

/**
 * The page as the newest write left it. Each version loads afresh, since Hermes reports a write once its step is done.
 * The last version stays in view while the next is asked for. A reader at the end of one version is taken to the end of the next.
 */
function InlinePage({ page }: { readonly page: PageView }) {
  const sessionId = useContext(ImageSessionContext)
  const [frame, setFrame] = useState<Frame>(ASKING)
  const [seen, setSeen] = useState<{ readonly url: string; readonly measure: Measure } | null>(null)
  const iframe = useRef<HTMLIFrameElement>(null)
  const atEnd = useRef(false)
  const follow = useRef<string | null>(null)
  const url = frame.at === 'shown' ? frame.url : null

  useEffect(() => {
    let current = true
    const asked = sessionId === null ? Promise.resolve(PAGE_REFUSED) : window.highwing.inlinePage({ sessionId, path: page.path }).catch(() => PAGE_REFUSED)
    void asked.then(outcome => {
      if (!current) return
      if (outcome.ok && atEnd.current) follow.current = outcome.url
      setFrame(outcome.ok ? { at: 'shown', url: outcome.url } : { at: 'refused', reason: outcome.reason })
    })
    return () => {
      current = false
    }
  }, [sessionId, page.path, page.version])

  const toEnd = () => iframe.current?.contentWindow?.postMessage(TO_END, '*')

  useEffect(() => {
    if (url === null) return
    const heard = (event: MessageEvent) => {
      const measure = event.source !== null && event.source === iframe.current?.contentWindow ? measureOf(event.data) : null
      if (measure === null) return
      atEnd.current = measure.atEnd
      setSeen({ url, measure })
      if (follow.current === url) {
        follow.current = null
        toEnd()
      }
    }
    window.addEventListener('message', heard)
    return () => window.removeEventListener('message', heard)
  }, [url])

  if (frame.at === 'asking') return null
  if (frame.at === 'refused') return <p className="file-note">{frame.reason}</p>
  const measure = seen?.url === frame.url ? seen.measure : null
  return (
    <>
      <iframe
        key={frame.url} ref={iframe} src={frame.url} title={page.title} sandbox="allow-scripts" referrerPolicy="no-referrer"
        style={{ height: frameHeightOf(seen?.measure ?? null) }}
      />
      {measure !== null && !measure.atEnd && <button type="button" className="page-end" onClick={toEnd}>Scroll to end</button>}
    </>
  )
}

function PageCard({ page }: { readonly page: PageView }) {
  const fileCall = useContext(FileCallContext)
  const newest = useContext(NewestPagesContext).get(page.path)
  const [refused, setRefused] = useState(false)
  const [hidden, setHidden] = useState(false)
  const frameId = useId()
  const open = async () => setRefused(!(await fileCall('page', page.path)).ok)
  const older = newest !== undefined && newest !== page.version
  const toNewest = (event: MouseEvent<HTMLButtonElement>) => {
    const scope = event.currentTarget.closest('#transcript') ?? document
    const card = scope.querySelector(`.page-card[data-page-path="${CSS.escape(page.path)}"][data-page-version="${CSS.escape(newest ?? '')}"]`)
    card?.scrollIntoView({ block: 'center', behavior: 'instant' })
    card?.querySelector<HTMLElement>('.page-open')?.focus({ preventScroll: true })
  }
  const openButton = <button type="button" className="page-open" aria-label={`Open ${page.title}`} onClick={() => void open()}>Open</button>
  return (
    <section className={older ? 'page-card older' : 'page-card inline'} aria-label={page.title} data-page-path={page.path} data-page-version={page.version}>
      <div className="page-card-text">
        <h3>{page.title}</h3>
        <p title={page.path}>{baseName(page.path)}</p>
      </div>
      {older ? openButton : (
        <div className="page-actions">
          <button type="button" className="page-toggle" aria-expanded={!hidden} aria-controls={frameId} onClick={() => setHidden(was => !was)}>{hidden ? 'Show' : 'Hide'}</button>
          {openButton}
        </div>
      )}
      {older && (
        <button type="button" className="page-newer" onClick={toNewest}>
          <svg aria-hidden="true" viewBox="0 0 12 12" width="12" height="12"><path d="M6 2v8M2.5 6.5 6 10l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Newer version below
        </button>
      )}
      {refused && <p className="file-note">Highwing couldn't open this page.</p>}
      {/* An older card draws no page: the file on disk is the newest version. */}
      {!older && (
        <div className="page-frame" id={frameId}>
          {hidden ? <p className="page-hidden">Page hidden</p> : <InlinePage page={page} />}
        </div>
      )}
    </section>
  )
}

export function Pages({ pages }: { readonly pages: readonly PageView[] }) {
  if (pages.length === 0) return null
  return <div className="pages">{pages.map(page => <PageCard key={page.path} page={page} />)}</div>
}
