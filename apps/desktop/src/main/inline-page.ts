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

/** How many versions of each kind stay loadable. A folder costs a path, and a far machine's page its bytes, up to 10 MB. */
export const KEPT_PAGES: { readonly [K in Served['kind']]: number } = { folder: 1024, bytes: 32 }

/**
 * Appended to the page, and to any page it links to in its folder, so the thread can size the frame and offer Scroll to end. The page's own script can post the same
 * message, so the window takes only the numbers from it. Once asked for the end, the page stays there as it grows, until the reader scrolls away.
 */
const HELPER = `<script>(() => {
  const root = document.documentElement
  let pinned = false
  const atEnd = () => Math.ceil(scrollY + innerHeight) >= root.scrollHeight - 2
  const end = () => scrollTo({ top: root.scrollHeight, behavior: 'instant' })
  const report = () => {
    const height = Math.max(root.offsetHeight, document.body ? document.body.scrollHeight : 0)
    parent.postMessage({ highwing: 'inline-page', height, atEnd: atEnd() }, '*')
  }
  const grown = () => {
    if (pinned) end()
    report()
  }
  addEventListener('load', grown)
  addEventListener('resize', grown)
  new ResizeObserver(grown).observe(root)
  addEventListener('scroll', () => {
    if (!atEnd()) pinned = false
    report()
  }, { passive: true })
  addEventListener('message', event => {
    if (event.source !== parent || !event.data || event.data.highwing !== 'inline-page' || event.data.do !== 'end') return
    pinned = true
    end()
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

/** How many reads one ssh machine serves at once. Each is its own ssh login, and a chat reopened with many pages would start them all together. */
export const READS_PER_HOST = 4

/** Runs at most `limit` tasks of one key at a time, the rest in the order they came. A finished task hands its place to the next. */
export function perKey<K>(limit: number) {
  const running = new Map<K, number>()
  const waiting = new Map<K, (() => void)[]>()
  return async <T>(key: K, task: () => Promise<T>): Promise<T> => {
    const held = running.get(key) ?? 0
    if (held < limit) running.set(key, held + 1)
    else await new Promise<void>(go => waiting.set(key, [...(waiting.get(key) ?? []), go]))
    try {
      return await task()
    } finally {
      const [next, ...rest] = waiting.get(key) ?? []
      if (rest.length === 0) waiting.delete(key)
      else waiting.set(key, rest)
      if (next !== undefined) next()
      else if ((running.get(key) ?? 1) <= 1) running.delete(key)
      else running.set(key, running.get(key)! - 1)
    }
  }
}

export function inlinePages(deps: InlinePageDeps): InlinePages {
  const kept = new Map<string, Served>()
  const reading = perKey<SshHost>(READS_PER_HOST)

  const keep = (served: Served): InlinePageOutcome => {
    const token = randomUUID()
    kept.set(token, served)
    const same = [...kept].filter(([, each]) => each.kind === served.kind)
    for (const [old] of same.slice(0, Math.max(0, same.length - KEPT_PAGES[served.kind]))) kept.delete(old)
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
        const read = await reading(page.host, () => deps.readRemote(page.host, page.path))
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
      const type = answer.headers.get('content-type') ?? ''
      if (!answer.ok || !(path === pageOf(served) || type.startsWith('text/html'))) return answer
      // The page's own bytes and type, so Chromium still reads the charset the page declares.
      const page = new Uint8Array(await answer.arrayBuffer())
      const helper = new TextEncoder().encode(HELPER)
      const body = new Uint8Array(page.length + helper.length)
      body.set(page)
      body.set(helper, page.length)
      return new Response(body, { headers: { 'content-type': type || 'text/html' } })
    }
  }
}
