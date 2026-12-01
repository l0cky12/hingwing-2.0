import { isWebPage } from '../ipc-contract'

export interface WebReply {
  /** The asked URL, or the last hop of its redirects. `net.fetch` cannot say this: its `Response.url` is always ''. */
  readonly url: string
  readonly status: number
  readonly contentType: string | null
  /** The decoded body as it arrives. The caller's signal ends the transfer, read or not. */
  readonly body: AsyncIterable<Uint8Array>
}

export type WebGet = (url: string, signal: AbortSignal) => Promise<WebReply>

export const MAX_HOPS = 5

const LOOPBACK: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]'])

export const isLoopbackPage = (url: string): boolean => isWebPage(url) && LOOPBACK.has(URL.parse(url)?.hostname ?? '')

/**
 * A GET that carries no cookies and goes only where `allowed` says, hop by hop. `allowed` judges the asked URL and then
 * each redirect before it is followed, so a hop to `file:`, to one of the app's own schemes, or past MAX_HOPS never
 * leaves main. Rejects on a refused URL, a refused hop, a network error or the signal.
 *
 * Built on `net.request`, not `net.fetch`: with `redirect: 'follow'` fetch follows a redirect into a custom protocol
 * handler and hides where it landed, and with `redirect: 'manual'` it rejects every redirect.
 */
export function webGet(net: Pick<Electron.Net, 'request'>, allowed: (url: string) => boolean): WebGet {
  return (url, signal) => new Promise((resolve, reject) => {
    if (!allowed(url)) return reject(new Error(`Highwing does not fetch ${url}`))
    if (signal.aborted) return reject(signal.reason)
    let at = url
    let hops = 0
    const request = net.request({ url, method: 'GET', redirect: 'manual', credentials: 'omit' })
    const stop = (error: unknown) => {
      reject(error)
      request.abort()
    }
    request.setHeader('accept', 'text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.1')
    request.on('redirect', (_status, _method, to) => {
      const downgrade = URL.parse(at)?.protocol === 'https:' && URL.parse(to)?.protocol !== 'https:'
      if (hops++ >= MAX_HOPS || downgrade || !allowed(to)) return stop(new Error(`Highwing does not follow a redirect to ${to}`))
      at = to
      request.followRedirect()
    })
    request.on('response', incoming => {
      const type = incoming.headers['content-type']
      resolve({ url: at, status: incoming.statusCode, contentType: (Array.isArray(type) ? type[0] : type) ?? null, body: incoming as unknown as AsyncIterable<Uint8Array> })
    })
    request.on('error', reject)
    signal.addEventListener('abort', () => stop(signal.reason), { once: true })
    request.end()
  })
}

export async function readUpTo(body: AsyncIterable<Uint8Array>, cap: number): Promise<{ readonly bytes: Uint8Array; readonly whole: boolean }> {
  const bytes = new Uint8Array(cap)
  let size = 0
  for await (const chunk of body) {
    const room = cap - size
    bytes.set(chunk.subarray(0, room), size)
    size += Math.min(room, chunk.byteLength)
    if (chunk.byteLength > room) return { bytes: bytes.slice(0, size), whole: false }
  }
  return { bytes: bytes.slice(0, size), whole: true }
}
