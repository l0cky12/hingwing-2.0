/**
 * Headers that a proxy in front of a gateway address checks before Hermes sees a request, such as a
 * Cloudflare Access service token. Plain data and pure functions, read by Electron main and by the
 * setup screen alike. A value is a secret: no words here ever hold one.
 */
import type { GatewayUrl } from './reach'

export interface ProxyHeader { readonly name: string; readonly value: string }

declare const proxyHeaders: unique symbol
/** One or more headers, each name sendable, not one Highwing sets itself, and given once. Only `parseProxyHeaders` and `proxyHeadersOf` make one. */
export type ProxyHeaders = readonly ProxyHeader[] & { readonly [proxyHeaders]: true }

/** The proxy fields of the setup form, as typed. `other` holds one `Name: value` per line. */
export interface ProxyForm { readonly clientId: string; readonly clientSecret: string; readonly other: string }

/** What a check does with an address's proxy headers: uses the ones kept for it, or puts `headers` in their place, null for none. */
export type ProxyChange = 'kept' | { readonly headers: ProxyHeaders | null }

/** Where a problem is: one of the two Cloudflare Access fields, or a line of Other headers, from 1. */
export type ProxyPlace = 'client-id' | 'client-secret' | number

export type ProxyProblem =
  | { readonly kind: 'not-a-header'; readonly line: number }
  | { readonly kind: 'own-header'; readonly line: number; readonly name: string }
  | { readonly kind: 'repeated'; readonly line: number; readonly name: string }
  | { readonly kind: 'line-break'; readonly at: ProxyPlace }
  | { readonly kind: 'half-token' }
  | { readonly kind: 'plain-http' }
  | { readonly kind: 'too-long' }

export type ParsedProxy = { readonly ok: true; readonly headers: ProxyHeaders | null } | { readonly ok: false; readonly problem: ProxyProblem }

export const CF_ACCESS_ID = 'CF-Access-Client-Id'
export const CF_ACCESS_SECRET = 'CF-Access-Client-Secret'

/** RFC 9110's token. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/** Any control character but a tab. */
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f]/
/** What Highwing, Node or the socket set themselves. A proxy header sent in place of one would break the request, not pass the proxy. */
const OWN = new Set([
  'accept', 'accept-charset', 'accept-encoding', 'authorization', 'connection', 'content-length', 'content-type', 'cookie', 'cookie2', 'date',
  'expect', 'host', 'keep-alive', 'origin', 'referer', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'user-agent', 'via'
])
const OWN_PREFIXES = ['sec-', 'proxy-', 'x-hermes-']
/** More than any proxy asks for, and less than a server takes in one request's headers. */
const MAX_CHARS = 8192

const isOwn = (name: string): boolean => {
  const lower = name.toLowerCase()
  return OWN.has(lower) || OWN_PREFIXES.some(prefix => lower.startsWith(prefix))
}

type Fault = 'not-a-header' | 'own-header' | 'line-break'

const faultOf = ({ name, value }: ProxyHeader): Fault | null =>
  !TOKEN.test(name) || value === '' ? 'not-a-header' : CONTROL.test(value) ? 'line-break' : isOwn(name) ? 'own-header' : null

const branded = (headers: readonly ProxyHeader[]): ProxyHeaders | null => (headers.length === 0 ? null : headers as ProxyHeaders)

const tooLong = (headers: readonly ProxyHeader[]): boolean => headers.reduce((sum, { name, value }) => sum + name.length + value.length, 0) > MAX_CHARS

/** The headers of the form, or the first problem, named by its place. A form with nothing in it gives null. */
export function parseProxyHeaders(form: ProxyForm, url: GatewayUrl): ParsedProxy {
  const headers: (ProxyHeader & { readonly at: ProxyPlace })[] = []
  const clientId = form.clientId.trim()
  const clientSecret = form.clientSecret.trim()
  if ((clientId === '') !== (clientSecret === '')) return { ok: false, problem: { kind: 'half-token' } }
  if (clientId !== '') headers.push({ name: CF_ACCESS_ID, value: clientId, at: 'client-id' }, { name: CF_ACCESS_SECRET, value: clientSecret, at: 'client-secret' })
  const lines = form.other.split('\n')
  for (const [index, text] of lines.entries()) {
    const line = text.replace(/\r$/, '')
    if (line.trim() === '') continue
    const colon = line.indexOf(':')
    if (colon === -1) return { ok: false, problem: { kind: 'not-a-header', line: index + 1 } }
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim(), at: index + 1 })
  }
  const seen = new Set<string>()
  for (const header of headers) {
    const { name, at } = header
    const fault = faultOf(header)
    if (fault === 'line-break') return { ok: false, problem: { kind: 'line-break', at } }
    // The two fields make only sendable, unreserved names, so any other fault is a line's.
    if (typeof at === 'number' && fault !== null) return { ok: false, problem: fault === 'own-header' ? { kind: fault, line: at, name } : { kind: fault, line: at } }
    if (typeof at === 'number' && seen.has(name.toLowerCase())) return { ok: false, problem: { kind: 'repeated', line: at, name } }
    seen.add(name.toLowerCase())
  }
  if (tooLong(headers)) return { ok: false, problem: { kind: 'too-long' } }
  if (headers.length > 0 && new URL(url).protocol !== 'https:') return { ok: false, problem: { kind: 'plain-http' } }
  return { ok: true, headers: branded(headers.map(({ name, value }) => ({ name, value }))) }
}

/** Headers read back from storage or from the window: null unless each would pass `parseProxyHeaders`. */
export function proxyHeadersOf(raw: unknown): ProxyHeaders | null {
  if (!Array.isArray(raw)) return null
  const headers: ProxyHeader[] = []
  const seen = new Set<string>()
  for (const item of raw as readonly unknown[]) {
    if (item === null || typeof item !== 'object') return null
    const { name, value } = item as { readonly name?: unknown; readonly value?: unknown }
    if (typeof name !== 'string' || typeof value !== 'string' || value !== value.trim()) return null
    const header = { name, value }
    if (faultOf(header) !== null || seen.has(name.toLowerCase())) return null
    seen.add(name.toLowerCase())
    headers.push(header)
  }
  return tooLong(headers) ? null : branded(headers)
}

const SCHEMES: Readonly<Record<string, string>> = { 'https:': 'https:', 'wss:': 'https:' }

/**
 * The headers `address` carries: all of them when it is on `url`'s own scheme, host and port over
 * https or wss, and none otherwise, so a request anywhere else, or over plain http, never sees one.
 */
export function proxyHeadersFor(headers: ProxyHeaders | null, url: GatewayUrl, address: string): Readonly<Record<string, string>> {
  const to = URL.parse(address)
  const own = new URL(url)
  if (headers === null || to === null || own.protocol !== 'https:' || SCHEMES[to.protocol] !== own.protocol || to.host !== own.host) return {}
  return Object.fromEntries(headers.map(({ name, value }) => [name, value]))
}

const placeOf = (at: ProxyPlace): string =>
  (at === 'client-id' ? 'The Cloudflare Access client ID' : at === 'client-secret' ? 'The Cloudflare Access client secret' : `Line ${at} of Other headers`)

/** What the setup screen says of a problem, and the one thing to do about it. Never a value. */
export function proxyProblemWords(problem: ProxyProblem): { readonly words: string; readonly fix: string } {
  switch (problem.kind) {
    case 'not-a-header': return { words: `Line ${problem.line} of Other headers isn't a header.`, fix: 'Write each header on its own line as Name: value.' }
    case 'own-header': return {
      words: `Line ${problem.line} of Other headers sets ${problem.name}, which Highwing sets itself.`,
      fix: 'Take that line out. Highwing sends Host, Cookie, Authorization, Origin, Upgrade and the other headers of the connection itself.'
    }
    case 'repeated': return { words: `Line ${problem.line} of Other headers sets ${problem.name} a second time.`, fix: 'Give each header once.' }
    case 'line-break': return { words: `${placeOf(problem.at)} has a line break in its value.`, fix: 'Give the value on one line.' }
    case 'half-token': return { words: 'A Cloudflare Access service token needs both its client ID and its client secret.', fix: 'Fill in both, or leave both empty.' }
    case 'plain-http': return {
      words: 'Highwing sends proxy headers only over HTTPS, and this address uses plain http.',
      fix: 'Use the https:// address of the proxy, or leave the proxy fields empty.'
    }
    case 'too-long': return { words: 'These proxy headers are longer than Highwing sends.', fix: 'Give only the headers the proxy checks.' }
  }
}
