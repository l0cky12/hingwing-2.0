import { isWebPage, type IconType, type LinkPreview } from '../ipc-contract'
import { sniff } from './images'
import { readUpTo, webGet, type WebGet } from './web-get'

export const HEAD_CAP = 256 * 1024
export const ICON_CAP = 128 * 1024
export const PAGES_KEPT = 200
export const ICONS_KEPT = 100
export const KEEP_MS = 30 * 60_000
export const MISS_KEEP_MS = 60_000
const PAGE_TIMEOUT_MS = 5_000
const ICON_TIMEOUT_MS = 2_500
const TITLE_MAX = 200
const SITE_MAX = 80
const ICONS_TRIED = 2

export interface LinkCardDeps {
  readonly get: WebGet
  enabled(): boolean
  now(): number
  readonly pageTimeoutMs: number
  readonly iconTimeoutMs: number
}

export interface LinkCards {
  /** The preview of an http or https URL. Never rejects. With the setting off it answers `off` and makes no request. */
  read(url: string): Promise<LinkPreview>
}

type Page = Extract<LinkPreview, { s: 'page' }>
type Icon = NonNullable<Page['icon']>
interface PageFacts { readonly title: string | null; readonly site: string | null; readonly host: string; readonly icons: readonly string[] }

const OFF: LinkPreview = { s: 'off' }
const FAILED: LinkPreview = { s: 'failed' }

/** A null read is kept as a miss only while `missable` holds. With previews off, a read fails because it was turned away, which says nothing of the link. */
function kept<T>(cap: number, now: () => number, missable: () => boolean, load: (key: string) => Promise<T | null>): (key: string) => Promise<T | null> {
  // A Map iterates in insertion order, so deleting and setting again on each ask keeps the least recently asked first.
  const held = new Map<string, { readonly at: number; readonly value: T | null }>()
  const flying = new Map<string, Promise<T | null>>()
  return key => {
    const hit = held.get(key)
    if (hit !== undefined && now() - hit.at < (hit.value === null ? MISS_KEEP_MS : KEEP_MS)) {
      held.delete(key)
      held.set(key, hit)
      return Promise.resolve(hit.value)
    }
    const running = flying.get(key)
    if (running !== undefined) return running
    const loading = load(key).then(value => {
      flying.delete(key)
      if (value === null && !missable()) return value
      held.delete(key)
      held.set(key, { at: now(), value })
      for (const oldest of held.keys()) {
        if (held.size <= cap) break
        held.delete(oldest)
      }
      return value
    })
    flying.set(key, loading)
    return loading
  }
}

async function within<T>(ms: number, run: (signal: AbortSignal) => Promise<T | null>): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  try {
    return await run(controller.signal)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', middot: '·', bull: '•',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™'
}

function decodeEntities(raw: string): string {
  return raw.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? whole
    const point = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16)
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : '\uFFFD'
  })
}

const SPOOFING_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

function clean(raw: string | undefined, max: number): string | null {
  if (raw === undefined) return null
  const flat = decodeEntities(raw).replace(SPOOFING_CHARACTERS, ' ').replace(/\s+/g, ' ').trim()
  return flat === '' ? null : [...flat].slice(0, max).join('')
}

const SPACE = /\s/
const NAME_END = /[\s"'<>/=]/
const BARE_END = /[\s>]/

interface Tag { readonly attributes: ReadonlyMap<string, string>; readonly close: number }

/**
 * The tag whose name ends just before `at`: its attributes, and where its closing `>` is, past any `>` inside a quoted
 * value. Null when the head ends first. Every scan here moves forward only, so a hostile head costs time linear in its
 * length. The work is synchronous in main, where no timeout can stop it.
 */
function tagFrom(head: string, at: number): Tag | null {
  const attributes = new Map<string, string>()
  const end = head.length
  for (;;) {
    while (at < end && (SPACE.test(head[at]!) || head[at] === '/')) at++
    if (at >= end) return null
    if (head[at] === '>') return { attributes, close: at }
    const nameAt = at
    while (at < end && !NAME_END.test(head[at]!)) at++
    if (at === nameAt) {
      at++
      continue
    }
    const name = head.slice(nameAt, at).toLowerCase()
    while (at < end && SPACE.test(head[at]!)) at++
    let value = ''
    if (head[at] === '=') {
      at++
      while (at < end && SPACE.test(head[at]!)) at++
      const quote = head[at]
      if (quote === '"' || quote === "'") {
        const close = head.indexOf(quote, at + 1)
        if (close < 0) return null
        value = head.slice(at + 1, close)
        at = close + 1
      } else {
        const valueAt = at
        while (at < end && !BARE_END.test(head[at]!)) at++
        value = head.slice(valueAt, at)
      }
    }
    if (!attributes.has(name)) attributes.set(name, value)
  }
}

function tagsOf(head: string, name: string): ReadonlyMap<string, string>[] {
  const found: ReadonlyMap<string, string>[] = []
  const opener = new RegExp(`<${name}[\\s/>]`, 'gi')
  for (let open = opener.exec(head); open !== null; open = opener.exec(head)) {
    const tag = tagFrom(head, opener.lastIndex - 1)
    if (tag === null) break
    found.push(tag.attributes)
    opener.lastIndex = tag.close + 1
  }
  return found
}

interface Title { readonly text: string; readonly from: number; readonly to: number }

function titleOf(head: string): Title | undefined {
  const open = /<title[\s>]/i.exec(head)
  const start = open === null ? null : tagFrom(head, open.index + open[0].length - 1)
  if (start === null) return undefined
  const closer = /<\/title[\s>]/gi
  closer.lastIndex = start.close + 1
  const close = closer.exec(head)
  return close === null ? undefined : { text: head.slice(start.close + 1, close.index), from: open!.index, to: close.index }
}

const isSvg = (href: string, type: string | undefined) => type?.trim().toLowerCase() === 'image/svg+xml' || /\.svgz?$/i.test(URL.parse(href)?.pathname ?? '')

function headOf(html: string, base: string): Omit<PageFacts, 'host'> {
  const body = html.search(/<body[\s>]/i)
  const head = html
    .slice(0, body < 0 ? undefined : body)
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
  const titled = titleOf(head)
  // A title's text is text, so a tag-like example in it is not a tag.
  const tags = titled === undefined ? head : head.slice(0, titled.from) + head.slice(titled.to)
  const metas = tagsOf(tags, 'meta')
  const meta = (property: string) => metas.find(tag => (tag.get('property') ?? tag.get('name'))?.toLowerCase() === property)?.get('content')
  const declared = tagsOf(tags, 'link')
    .filter(tag => (tag.get('rel') ?? '').toLowerCase().split(/\s+/).some(rel => rel === 'icon' || rel === 'apple-touch-icon'))
    .map(tag => ({ href: URL.parse(decodeEntities(tag.get('href') ?? '').trim(), base)?.href, type: tag.get('type') }))
    .filter((icon): icon is { href: string; type: string | undefined } => icon.href !== undefined && isWebPage(icon.href) && !isSvg(icon.href, icon.type))
    .map(icon => icon.href)
  const favicon = new URL('/favicon.ico', base).href
  return {
    title: clean(titled?.text, TITLE_MAX) ?? clean(meta('og:title'), TITLE_MAX),
    site: clean(meta('og:site_name'), SITE_MAX),
    icons: [...new Set([...declared, favicon])].slice(0, ICONS_TRIED)
  }
}

function decoderFor(label: string | undefined): TextDecoder {
  try {
    return new TextDecoder(label?.trim() || 'utf-8', { fatal: false })
  } catch {
    return new TextDecoder('utf-8', { fatal: false })
  }
}

function textOf(bytes: Uint8Array, contentType: string | null): string {
  const named = /;\s*charset\s*=\s*"?([\w.:-]+)/i.exec(contentType ?? '')?.[1]
  const early = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  const meta = /<meta\b[^>]*?charset\s*=\s*["']?([\w.:-]+)/i.exec(early)?.[1]
  return decoderFor(named ?? meta).decode(bytes)
}

function sniffIcon(bytes: Uint8Array): IconType | null {
  if (bytes.length >= 6 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0 && (bytes[4]! | bytes[5]!) !== 0) return 'image/x-icon'
  return sniff(bytes)
}

const HTML = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i
const ok = (status: number) => status >= 200 && status <= 299

function withoutFragment(url: string): string {
  const parsed = new URL(url)
  parsed.hash = ''
  return parsed.href
}

export function linkCards(deps: LinkCardDeps): LinkCards {
  const gatedGet: WebGet = (url, signal) => (deps.enabled() ? deps.get(url, signal) : Promise.reject(new Error('Link previews are off')))

  const pages = kept<PageFacts>(PAGES_KEPT, deps.now, deps.enabled, url => within(deps.pageTimeoutMs, async signal => {
    const reply = await gatedGet(url, signal)
    if (!ok(reply.status) || !HTML.test(reply.contentType ?? '')) return null
    const { bytes } = await readUpTo(reply.body, HEAD_CAP)
    return { ...headOf(textOf(bytes, reply.contentType), reply.url), host: new URL(reply.url).host.replace(/^www\./, '') }
  }))

  const icons = kept<Icon>(ICONS_KEPT, deps.now, deps.enabled, url => within(deps.iconTimeoutMs, async signal => {
    const reply = await gatedGet(url, signal)
    if (!ok(reply.status)) return null
    const { bytes, whole } = await readUpTo(reply.body, ICON_CAP)
    const type = whole ? sniffIcon(bytes) : null
    return type && { type, bytes }
  }))

  /** The icon tries share one budget, so a slow icon host delays the card by `iconTimeoutMs` at most, however many icons it tries. */
  async function firstIcon(candidates: readonly string[]): Promise<Icon | null> {
    let spent = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const budget = new Promise<null>(done => {
      timer = setTimeout(() => {
        spent = true
        done(null)
      }, deps.iconTimeoutMs)
    })
    const tries = (async () => {
      for (const candidate of candidates) {
        if (spent) return null
        const icon = await icons(candidate)
        if (icon !== null) return icon
      }
      return null
    })()
    try {
      return await Promise.race([tries, budget])
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async read(url) {
      if (!deps.enabled()) return OFF
      const facts = await pages(withoutFragment(url))
      if (facts === null) return deps.enabled() ? FAILED : OFF
      const icon = await firstIcon(facts.icons)
      return deps.enabled() ? { s: 'page', title: facts.title, site: facts.site, host: facts.host, icon } : OFF
    }
  }
}

export function desktopLinkCardDeps(net: Pick<Electron.Net, 'request'>, allowed: (url: string) => boolean, enabled: () => boolean): LinkCardDeps {
  return { get: webGet(net, allowed), enabled, now: Date.now, pageTimeoutMs: PAGE_TIMEOUT_MS, iconTimeoutMs: ICON_TIMEOUT_MS }
}
