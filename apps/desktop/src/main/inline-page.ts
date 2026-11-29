import type { RemoteRead } from '@highwing/hermes'
import type { SshHost } from '@highwing/hermes/domain'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { PAGE_REFUSED, type InlinePageOutcome } from '../ipc-contract'
import { MISSING } from './preview-file'
import { notFound, PAGE_FILE, pageFor, pathOfUrlPath, serve, unread, type Reach, type Served, type Source } from './preview-page'

/** The scheme the thread's frames load a page from, on the window's own session. The URL's host is a token for one version of one page. */
export const INLINE_SCHEME = 'highwing-inline'

/** How many versions stay loadable. Each card asks again when its page changes, so only a card scrolled far back can lose its page. */
export const KEPT_PAGES = 32

/**
 * Appended to the page, so the thread can size the frame and offer Scroll to end. The page's own script can post the same
 * message, so the window takes only the numbers from it.
 */
const HELPER = `<script>(() => {
  const root = document.documentElement
  const report = () => {
    const height = Math.max(root.offsetHeight, document.body ? document.body.scrollHeight : 0)
    const atEnd = Math.ceil(scrollY + innerHeight) >= root.scrollHeight - 2
    parent.postMessage({ highwing: 'inline-page', height, atEnd }, '*')
  }
  addEventListener('load', report)
  addEventListener('scroll', report, { passive: true })
  addEventListener('resize', report)
  new ResizeObserver(report).observe(root)
  addEventListener('message', event => {
    if (event.source === parent && event.data && event.data.highwing === 'inline-page' && event.data.do === 'end') scrollTo(0, root.scrollHeight)
  })
})()</script>`

export interface InlinePageDeps {
  reach(): Reach
  readRemote(host: SshHost, path: string): Promise<RemoteRead>
  /** Reads a `file:` URL, as Electron's `net.fetch` does. */
  fetchFile(url: string): Promise<Response>
  readonly home: string
}

export interface InlinePages {
  /** A URL for the page `path` names, which `source` must vouch for as it does for the pane. */
  ask(source: Source, path: string): Promise<InlinePageOutcome>
  handle(request: Request): Promise<Response>
}

const pageOf = (served: Served) => (served.kind === 'folder' ? served.page : served.path)

const exists = (path: string) => stat(path).then(() => true, () => false)

export function inlinePages(deps: InlinePageDeps): InlinePages {
  const kept = new Map<string, Served>()

  const keep = (served: Served): InlinePageOutcome => {
    const token = randomUUID()
    kept.set(token, served)
    for (const old of kept.keys()) {
      if (kept.size <= KEPT_PAGES) break
      kept.delete(old)
    }
    return { ok: true, url: `${INLINE_SCHEME}://${token}${pathToFileURL(pageOf(served)).pathname}` }
  }

  return {
    async ask(source, path) {
      const reach = deps.reach()
      const verdict = pageFor(path, source, reach)
      if (verdict === null) return PAGE_REFUSED
      if ('failed' in verdict) return { ok: false, reason: verdict.failed }
      const { page } = verdict
      if (page.kind === 'web') return PAGE_REFUSED
      if (page.kind === 'ssh') {
        const read = await deps.readRemote(page.host, page.path)
        return read.ok
          ? keep({ kind: 'bytes', path: page.path, body: { bytes: new TextEncoder().encode(read.text), type: 'text/html; charset=utf-8' } })
          : { ok: false, reason: unread(read.why, page.path, reach.machine) }
      }
      if (!PAGE_FILE.test(page.path)) return PAGE_REFUSED
      return (await exists(page.path)) ? keep({ kind: 'folder', page: page.path }) : { ok: false, reason: MISSING }
    },
    async handle(request) {
      const url = URL.parse(request.url)
      const served = url === null ? undefined : kept.get(url.host)
      const path = url === null ? null : pathOfUrlPath(url.pathname)
      if (served === undefined || path === null) return notFound()
      const answer = await serve(served, path, deps.home, deps.fetchFile)
      if (path !== pageOf(served) || !answer.ok) return answer
      return new Response(`${await answer.text()}${HELPER}`, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    }
  }
}
