/**
 * Everything Highwing knows about a Hermes gateway reached by its address. The gateway's Webapp
 * listener (Hermes's gateway/webapp_listener.py) is the only door: a public status, a sign-in in
 * the user's own browser (RFC 8252 with PKCE, hermes_cli/dashboard_auth/routes.py:307-355), a
 * bearer that mints one-use socket tickets (routes.py:583-595), and `/api/ws` with the ticket as a
 * subprotocol.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { inspect } from 'node:util'
import type { Outcome } from '../domain/command'
import { proxyHeadersFor, proxyHeadersOf, type ProxyHeaders } from '../domain/proxy'
import { gatewayHost, URL_FAILURES, type GatewayUrl, type UrlFailure } from '../domain/reach'
import type { CheckOptions } from './check'
import { bodyWithin, DialError, dialWith, GATEWAY_PROTOCOL, HANDSHAKE_MS, profiled, sessionAuthorityOf, systemClock, TICKET_PREFIX, type CallHermes, type Clock, type HermesAsk, type Endpoint, type Mint } from './link'
import type { Route } from './remote'
import { cantReach as cantGet, downloadAsk, downloadedOf, WHOLE_DOWNLOAD_MS, type Download } from './download'
import { CANT_REACH, TRANSCRIBE_MS, TRANSCRIBE_PATH, transcribeBody, transcriptOf, type Transcribe } from './transcribe'

/**
 * Where a sign-in is kept between runs, one per gateway address. `secret` is text this module wrote
 * and will read back. A keeper encrypts it before it reaches a disk, or holds it in memory, and
 * never logs it or sends it anywhere.
 */
export interface Keep {
  /** false: a sign-in lasts for this run only, because this computer has nowhere safe to write one. */
  readonly durable: boolean
  /** null: none is kept for the address, or what was kept can no longer be read. */
  load(url: GatewayUrl): Promise<string | null>
  /** Keeps `secret` for the address in place of what it held. null: keeps nothing for it. */
  save(url: GatewayUrl, secret: string | null): Promise<void>
  /** Forgets every address but those of `urls`. */
  keepOnly(urls: readonly GatewayUrl[]): Promise<void>
}

/** A keeper that writes nothing. For tests, and for a computer with no keyring. */
export function memoryKeep(): Keep {
  const kept = new Map<GatewayUrl, string>()
  return {
    durable: false,
    load: async url => kept.get(url) ?? null,
    save: async (url, secret) => void (secret === null ? kept.delete(url) : kept.set(url, secret)),
    keepOnly: async urls => {
      for (const held of [...kept.keys()]) if (!urls.includes(held)) kept.delete(held)
    }
  }
}

export interface GatewayDeps {
  readonly keep: Keep
  /** Where each address's proxy headers are kept, sealed as its sign-in is. Default: in memory, for this run. */
  readonly proxies?: Keep
  /** Opens a page in the user's own browser. Highwing shows no sign-in page itself, so it never sees a password. */
  readonly browse: (url: string) => Promise<void>
  /** How long a check waits for the user to sign in. Default 10 minutes, the life of Hermes's pending sign-in (native_flow.py:28). */
  readonly signInMs?: number
  readonly clock?: Clock
  readonly fetch?: typeof fetch
}

export type UrlCheckResult = { readonly ok: true } | { readonly ok: false; readonly failure: UrlFailure | 'hermes-too-old' }

/** The addresses that have proxy headers kept, and whether they outlast this run. */
export interface Proxied { readonly urls: readonly GatewayUrl[]; readonly durable: boolean }

export interface Gateways {
  /**
   * Whether Highwing can chat through the gateway at `url`, one step at a time, stopping at the
   * first that fails. `hermes` reads the status. `sign-in` uses the sign-in kept for the address
   * when Hermes still takes it, and otherwise opens the browser and waits. `gateway` opens one
   * socket and waits for the gateway to say it owns its sessions. A sign-in this check made is
   * forgotten again when `gateway` fails. An aborted check ends as `sign-in-cancelled` while it
   * waits for the browser. Aborted at another step, its result means nothing. Every request and the
   * socket carry the proxy headers `proxy` names, the kept ones when absent, and a check that passes
   * keeps the ones it was given in place of the old.
   */
  check(url: GatewayUrl, options: Pick<CheckOptions, 'signal' | 'onStep' | 'proxy'>): Promise<UrlCheckResult>
  /**
   * The way to chat through the gateway at `url`. Each dial mints a ticket with the address's
   * sign-in and never opens a browser. It fails as `signed-out` when no sign-in is held or Hermes
   * ended it, and as `unreachable` when nothing answers. `start` is ignored, because nothing can be
   * started over HTTP, so no dial fails as `not-running`.
   */
  route(url: GatewayUrl): Route
  /** Forgets every sign-in and proxy header but those of `urls`. Never rejects. */
  keepOnly(urls: readonly GatewayUrl[]): Promise<void>
  /** Which of `urls` have proxy headers kept. Never rejects. */
  proxied(urls: readonly GatewayUrl[]): Promise<Proxied>
  /** A fetch with the proxy headers kept for `url`, for a request that is no Hermes call, such as a timing. */
  fetchAt(url: GatewayUrl): typeof fetch
}

const SIGN_IN_MS = 600_000
const REQUEST_MS = 10_000
const HIDDEN = '•••'

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export class Credential {
  constructor(
    readonly access: string | null,
    readonly refresh: string,
    /** The Hermes provider that signed the user in. A refresh names it, so Hermes asks that provider first (request_utils.py:146-148). */
    readonly provider: string
  ) {}

  toString(): string {
    return HIDDEN
  }

  toJSON(): string {
    return HIDDEN
  }

  [inspect.custom](): string {
    return HIDDEN
  }
}

function credentialOf(reply: unknown): Credential | null {
  if (!isObject(reply)) return null
  const { access_token: access, refresh_token: refresh, provider } = reply
  return isText(access) && isText(refresh) ? new Credential(access, refresh, typeof provider === 'string' ? provider : '') : null
}

const keptOf = ({ refresh, provider }: Credential): string => JSON.stringify({ refresh, provider })

function fromKept(secret: string | null): Credential | null {
  const kept = secret === null ? null : jsonOf(secret)
  return isObject(kept) && isText(kept.refresh) && typeof kept.provider === 'string' ? new Credential(null, kept.refresh, kept.provider) : null
}

interface Asked {
  readonly json?: unknown
  readonly bearer?: string
  /** Default `application/json`. */
  readonly accept?: string
  readonly signal?: AbortSignal
  /** How long the request may take. Default `REQUEST_MS`. */
  readonly ms?: number
}

interface Answer {
  readonly status: number
  readonly body: unknown
}

/** An address, and the proxy headers its requests carry. */
interface Door { readonly url: GatewayUrl; readonly headers: ProxyHeaders | null }

type Init = Omit<RequestInit, 'headers' | 'redirect'> & { readonly headers?: Readonly<Record<string, string>> }

/**
 * What the status says about the address. null: the gateway's Webapp, with a sign-in an app can use.
 * A gated dashboard answers a signed-out caller with keys the gated Webapp never sends
 * (hermes_cli/web_routers/status.py:533-535). An ungated listener sends every caller the full body
 * (status.py:662-672), so there those keys tell nothing, and its empty `auth_flows` decides.
 * `auth_providers` is not read: it lists a provider whether or not it has a sign-in page.
 */
function statusVerdict({ status, body }: Answer): UrlFailure | 'hermes-too-old' | null {
  if (status !== 200 || !isObject(body) || typeof body.version !== 'string' || typeof body.gateway_running !== 'boolean') return 'not-hermes'
  if (body.auth_required === true && ('config_version' in body || 'gateway_mode' in body)) return 'dashboard'
  if (!Array.isArray(body.auth_flows)) return 'hermes-too-old'
  return body.auth_flows.includes('native_pkce') ? null : 'no-sign-in'
}

/**
 * Whether a status answer came from a proxy that turned Highwing away: Hermes answers its status to anyone, so a 401 or 403
 * is the proxy's, and so is a redirect to another origin, such as Cloudflare Access's to its sign-in page.
 */
function proxyRefused(url: GatewayUrl, { status, headers }: Response): boolean {
  if (status === 401 || status === 403) return true
  const location = status >= 300 && status < 400 ? headers.get('location') : null
  return location !== null && URL.parse(location, url)?.origin !== new URL(url).origin
}

/** Node's codes for a certificate it does not trust, such as DEPTH_ZERO_SELF_SIGNED_CERT, UNABLE_TO_VERIFY_LEAF_SIGNATURE and CERT_HAS_EXPIRED. */
const UNTRUSTED = /CERT|UNABLE_TO_VERIFY/

function reachFailure(error: unknown): 'url-unreachable' | 'url-certificate' {
  for (let at = error; at instanceof Error; at = at.cause) {
    const { code } = at as { readonly code?: unknown }
    if (typeof code === 'string' && UNTRUSTED.test(code)) return 'url-certificate'
  }
  return 'url-unreachable'
}

class Failed extends Error {
  constructor(readonly failure: UrlFailure | 'hermes-too-old') {
    super(failure)
  }
}

const CHECK_KINDS: Readonly<Partial<Record<DialError['kind'], UrlFailure>>> = { unreachable: 'url-unreachable', 'signed-out': 'sign-in-refused' }

const cantReach = (url: GatewayUrl) => new DialError('unreachable', URL_FAILURES['url-unreachable'].words(gatewayHost(url)))
const ended = (url: GatewayUrl) => new DialError('signed-out', `Your sign-in to the Hermes on ${gatewayHost(url)} has ended.`)
const noKeyring = (url: GatewayUrl) =>
  new DialError('signed-out', `Sign in to the Hermes on ${gatewayHost(url)}. This computer has no keyring, so Highwing asks each time it starts.`)

const page = (words: string) => `<!doctype html><meta charset="utf-8"><title>Highwing</title><p>${words}</p>`
const SIGNED_IN = page("You're signed in to Hermes. You can close this tab and go back to Highwing.")
const NOT_SIGNED_IN = page("Highwing couldn't finish this sign-in. Go back to Highwing and press Connect to try again.")

/** An address's sign-in. A refresh goes through `door`, so it carries the proxy headers of the request that needed it. */
interface Login {
  bearer(door: Door): Promise<string>
  replaceRefused(door: Door, bearer: string): Promise<void>
  take(credential: Credential): Promise<void>
  forget(): Promise<void>
}

/** One per process. Its sign-ins, one per address, are what a check and a route share. */
/**
 * The routes that resolve `?profile=` through the dashboard's profile scope, which over a web address reads `current` as
 * the profile Hermes runs as (hermes_cli/web_server_profiles.py, and web_routers/files.py:1350 for files), yet `current` is
 * a valid profile name. A read for a bot named `current` there would answer with another bot's data. The cron routes look
 * the name up as it is, and a ticket read is bound by the ticket's own profile, so neither has the doubt.
 */
const SCOPED_ROUTES = ['/api/learning/', '/api/config', '/api/fs/']
const namesCurrent = ({ path, profile }: HermesAsk): boolean => {
  const url = new URL(path, 'http://hermes.invalid')
  const names = profile === null ? url.searchParams.getAll('profile') : [profile, ...url.searchParams.getAll('profile')]
  return SCOPED_ROUTES.some(route => url.pathname.startsWith(route)) && names.some(name => name.trim().toLowerCase() === 'current')
}
const CURRENT_IS_OWN = 'Over a web address, Hermes reads a bot named current as the bot it runs as.'

export function gatewaysByUrl(deps: GatewayDeps): Gateways {
  const clock = deps.clock ?? systemClock
  const fetcher = deps.fetch ?? fetch
  const signInMs = deps.signInMs ?? SIGN_IN_MS
  const proxies = deps.proxies ?? memoryKeep()

  /**
   * The one way a request reaches a gateway address. The proxy headers go only to the door's own origin over https, and
   * Highwing's own headers are never replaced by one. A redirect is never followed, so neither a bearer nor a proxy header
   * leaves the address the user gave.
   */
  const reach = (door: Door, address: string, init: Init): Promise<Response> =>
    fetcher(address, { ...init, redirect: 'manual', headers: { ...proxyHeadersFor(door.headers, door.url, address), ...init.headers } })

  const keptProxies = new Map<GatewayUrl, Promise<ProxyHeaders | null>>()
  const keptProxy = (url: GatewayUrl): Promise<ProxyHeaders | null> => {
    const held = keptProxies.get(url) ?? proxies.load(url).then(text => (text === null ? null : proxyHeadersOf(jsonOf(text))), () => null)
    keptProxies.set(url, held)
    return held
  }
  const keepProxy = async (url: GatewayUrl, headers: ProxyHeaders | null) => {
    keptProxies.set(url, Promise.resolve(headers))
    await proxies.save(url, headers === null ? null : JSON.stringify(headers)).catch(() => {})
  }
  const doorOf = async (url: GatewayUrl): Promise<Door> => ({ url, headers: await keptProxy(url) })

  /** The deadline covers the body too, which the caller reads. */
  const request = (door: Door, method: HermesAsk['method'], path: string, asked: Asked): Promise<Response> => {
    const deadline = AbortSignal.timeout(asked.ms ?? REQUEST_MS)
    return reach(door, `${door.url}${path}`, {
      method,
      signal: asked.signal === undefined ? deadline : AbortSignal.any([asked.signal, deadline]),
      headers: {
        accept: asked.accept ?? 'application/json',
        ...(asked.json === undefined ? {} : { 'content-type': 'application/json' }),
        ...(asked.bearer === undefined ? {} : { authorization: `Bearer ${asked.bearer}` })
      },
      ...(asked.json === undefined ? {} : { body: JSON.stringify(asked.json) })
    })
  }

  const answerOf = async (response: Response, maxBytes?: number): Promise<Answer> =>
    ({ status: response.status, body: jsonOf(maxBytes === undefined ? await response.text() : await bodyWithin(chunksOf(response.body), maxBytes)) })
  const send = async (door: Door, method: HermesAsk['method'], path: string, asked: Asked): Promise<Answer> => answerOf(await request(door, method, path, asked))

  const answered = async (door: Door, path: string, asked: Asked): Promise<Obj | 'refused'> => {
    const { url } = door
    const { status, body } = await send(door, 'POST', path, asked).catch(() => { throw cantReach(url) })
    if (status === 401) return 'refused'
    if (status >= 500) throw cantReach(url)
    if (status !== 200 || !isObject(body)) throw new DialError('incompatible')
    return body
  }

  const within = async <T extends boolean | object>(ms: number, signal: AbortSignal, wait: Promise<T>): Promise<T | 'aborted' | 'timed-out'> => {
    let stop = () => {}
    const cut = new Promise<'aborted' | 'timed-out'>(resolve => {
      const aborted = () => resolve('aborted')
      const cancel = clock.setTimeout(() => resolve('timed-out'), ms)
      signal.addEventListener('abort', aborted)
      if (signal.aborted) aborted()
      stop = () => {
        cancel()
        signal.removeEventListener('abort', aborted)
      }
    })
    try {
      return await Promise.race([wait, cut])
    } finally {
      stop()
    }
  }

  const logins = new Map<GatewayUrl, Login>()

  const login = (url: GatewayUrl): Login => {
    let held: Credential | null = null
    let loaded: Promise<void> | null = null
    let renewing: Promise<void> | null = null

    const load = () => (loaded ??= deps.keep.load(url).then(secret => { held = fromKept(secret) }, () => {}))

    const stillHeld = () => logins.get(url) === self

    const hold = async (next: Credential | null) => {
      await load()
      held = next
      if (stillHeld()) await deps.keep.save(url, next === null ? null : keptOf(next)).catch(() => {})
    }

    /**
     * No caller's signal reaches this request. Hermes ends the old refresh token as it answers, so
     * a request cut short after that would lose the sign-in.
     */
    const renew = async (door: Door, from: Credential) => {
      const reply = await answered(door, '/auth/native/refresh', { json: { refresh_token: from.refresh, provider: from.provider } })
      if (reply === 'refused') {
        await hold(null)
        throw ended(url)
      }
      const next = credentialOf(reply)
      if (next === null) throw new DialError('incompatible')
      await hold(next)
    }

    const refresh = (door: Door, from: Credential) => (renewing ??= renew(door, from).finally(() => { renewing = null }))

    const bearer = async (door: Door): Promise<string> => {
      await load()
      if (held === null) throw deps.keep.durable ? ended(url) : noKeyring(url)
      if (held.access !== null) return held.access
      await refresh(door, held)
      return bearer(door)
    }

    const self: Login = {
      bearer,
      replaceRefused: async (door, refusedBearer) => {
        if (held !== null && held.access === refusedBearer) await refresh(door, held)
      },
      take: hold,
      forget: () => hold(null)
    }
    return self
  }

  const loginOf = (url: GatewayUrl): Login => {
    const held = logins.get(url) ?? login(url)
    logins.set(url, held)
    return held
  }

  const mint = async (door: Door, signal: AbortSignal): Promise<Endpoint> => {
    const { url } = door
    const held = loginOf(url)
    const ticketWith = (bearer: string) => answered(door, '/api/auth/ws-ticket', { bearer, signal })
    const bearer = await held.bearer(door)
    let reply = await ticketWith(bearer)
    if (reply === 'refused') {
      await held.replaceRefused(door, bearer)
      reply = await ticketWith(await held.bearer(door))
    }
    if (reply === 'refused') {
      await held.forget()
      throw ended(url)
    }
    if (!isText(reply.ticket)) throw new DialError('incompatible')
    const socket = `${url.replace(/^http/, 'ws')}/api/ws`
    // The Webapp's gate authorizes the whole host, so its socket reaches every profile (hermes_cli/web_routers/chat_ws.py:674-677).
    return { url: socket, protocols: [GATEWAY_PROTOCOL, TICKET_PREFIX + reply.ticket], reach: 'host', headers: proxyHeadersFor(door.headers, url, socket) }
  }

  /**
   * One request with the address's sign-in, which Hermes's gate takes on any route (dashboard_auth/middleware.py:299-305). A 401
   * drops its answer, renews the sign-in once and asks again. Rejects as `signed-out` when no sign-in is held.
   */
  const authed = async (door: Door, ask: (bearer: string) => Promise<Response>): Promise<Response> => {
    const held = loginOf(door.url)
    const bearer = await held.bearer(door)
    const answer = await ask(bearer)
    if (answer.status !== 401) return answer
    void answer.body?.cancel().catch(() => {})
    await held.replaceRefused(door, bearer)
    return ask(await held.bearer(door))
  }

  const signedOutOr = <T>(error: unknown, otherwise: Outcome<T>): Outcome<T> =>
    (error instanceof DialError && error.kind === 'signed-out' ? { ok: false, refusal: { kind: 'offline', message: error.message } } : otherwise)

  const transcribeAt = (url: GatewayUrl): Transcribe => async (recording, signal) => {
    try {
      const door = await doorOf(url)
      const answer = await answerOf(await authed(door, bearer =>
        request(door, 'POST', TRANSCRIBE_PATH, { json: transcribeBody(recording), bearer, ms: TRANSCRIBE_MS, ...(signal === undefined ? {} : { signal }) })))
      if (answer.status === 401) throw ended(url)
      return transcriptOf(answer.status, answer.body)
    } catch (error) {
      return signedOutOr(error, CANT_REACH)
    }
  }

  async function* chunksOf(body: ReadableStream<Uint8Array> | null): AsyncIterable<Uint8Array> {
    if (body === null) return
    const reader = body.getReader()
    try {
      for (let read = await reader.read(); !read.done; read = await reader.read()) yield read.value
    } finally {
      void reader.cancel().catch(() => {})
    }
  }

  /** A bearer reaches every profile, so `?profile=` alone picks the bot. */
  const downloadAt = (url: GatewayUrl, life: AbortSignal): Download => async (file, signal) => {
    const ask = downloadAsk(file)
    if (namesCurrent(ask)) return { ok: false, refusal: { kind: 'unsupported', message: CURRENT_IS_OWN } }
    try {
      const door = await doorOf(url)
      const answer = await authed(door, bearer =>
        request(door, ask.method, profiled(ask).path, { bearer, accept: '*/*', ms: WHOLE_DOWNLOAD_MS, signal: signal === undefined ? life : AbortSignal.any([signal, life]) }))
      if (answer.status === 401) throw ended(url)
      return await downloadedOf({ status: answer.status, header: name => answer.headers.get(name), body: chunksOf(answer.body) }, file)
    } catch (error) {
      return signedOutOr(error, cantGet(file))
    }
  }

  /** The browser's part is the user's own: a proxy may ask them to sign in to it there first, and Highwing sends it nothing. */
  const signIn = async (door: Door, signal: AbortSignal): Promise<Credential> => {
    const { url } = door
    const server = createServer()
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    // Hermes takes a loopback IP literal and never `localhost` (routes.py:257-289).
    const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const authorize = `${url}/auth/native/authorize?${new URLSearchParams({ code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: redirect, state })}`
    try {
      const back = await within(signInMs, signal, new Promise<{ readonly code: string }>((resolve, reject) => {
        const refuse = () => reject(new Failed('sign-in-refused'))
        server.on('request', (request, response) => {
          const asked = URL.parse(request.url ?? '/', redirect)
          if (asked?.pathname !== '/callback') return void response.writeHead(404, { connection: 'close' }).end()
          const code = asked.searchParams.get('code') ?? ''
          const good = code !== '' && asked.searchParams.get('state') === state
          response.writeHead(good ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', connection: 'close' }).end(good ? SIGNED_IN : NOT_SIGNED_IN)
          if (good) resolve({ code })
          else refuse()
        })
        deps.browse(authorize).catch(refuse)
      }))
      if (back === 'aborted') throw new Failed('sign-in-cancelled')
      if (back === 'timed-out') throw new Failed('sign-in-timed-out')
      const { status, body } = await send(door, 'POST', '/auth/native/token', { json: { code: back.code, code_verifier: verifier }, signal })
        .catch(() => { throw new Failed('url-unreachable') })
      const credential = status === 200 ? credentialOf(body) : null
      if (credential === null) throw new Failed('sign-in-refused')
      return credential
    } finally {
      server.closeAllConnections()
      server.close()
    }
  }

  const proven = async (endpoint: Endpoint, signal: AbortSignal): Promise<void> => {
    const dialing = dialWith(async () => endpoint)({ start: false })
    const socket = await within(HANDSHAKE_MS, signal, dialing.catch(() => { throw new Failed('url-no-socket') }))
    if (socket === 'aborted' || socket === 'timed-out') {
      void dialing.then(late => late.close(), () => {})
      throw new Failed('url-no-socket')
    }
    try {
      const authority = await within(HANDSHAKE_MS, signal, new Promise<boolean>((resolve, reject) => {
        socket.onClose = () => reject(new Failed('url-no-socket'))
        socket.onText = text => {
          const said = sessionAuthorityOf(jsonOf(text))
          if (said !== null) resolve(said)
        }
      }))
      if (authority !== true) throw new Failed(authority === false ? 'url-legacy' : 'url-no-socket')
    } finally {
      socket.onText = null
      socket.onClose = null
      socket.close()
    }
  }

  return {
    check: async (url, { signal, onStep, proxy = 'kept' }) => {
      try {
        onStep('hermes')
        const door = proxy === 'kept' ? await doorOf(url) : { url, headers: proxy.headers }
        const status = await request(door, 'GET', '/api/status', { signal }).catch((error: unknown) => { throw new Failed(reachFailure(error)) })
        if (proxyRefused(url, status)) {
          void status.body?.cancel().catch(() => {})
          throw new Failed('proxy-refused')
        }
        const verdict = statusVerdict(await answerOf(status))
        if (verdict !== null) throw new Failed(verdict)

        onStep('sign-in')
        let made = false
        const endpoint = await mint(door, signal).catch(async (error: unknown) => {
          if (!(error instanceof DialError) || error.kind !== 'signed-out') throw error
          await loginOf(url).take(await signIn(door, signal))
          made = true
          return mint(door, signal)
        })

        onStep('gateway')
        await proven(endpoint, signal).catch(async (error: unknown) => {
          if (made) await loginOf(url).forget()
          throw error
        })
        if (proxy !== 'kept') await keepProxy(url, proxy.headers)
        return { ok: true }
      } catch (error) {
        if (error instanceof Failed) return { ok: false, failure: error.failure }
        if (error instanceof DialError) return { ok: false, failure: CHECK_KINDS[error.kind] ?? 'not-hermes' }
        throw error
      }
    },

    route: url => {
      const life = new AbortController()
      const minted: Mint = async () => {
        try {
          life.signal.throwIfAborted()
          return await mint(await doorOf(url), life.signal)
        } catch (error) {
          throw life.signal.aborted ? new DialError('dropped') : error
        }
      }
      const call: CallHermes = async ask => {
        if (namesCurrent(ask)) throw new Error(CURRENT_IS_OWN)
        const { path, json } = profiled(ask)
        const door = await doorOf(url)
        return answerOf(await authed(door, bearer => request(door, ask.method, path, { bearer, signal: life.signal, ...(json === undefined ? {} : { json }), ...(ask.ms === undefined ? {} : { ms: ask.ms }) })), ask.maxBytes)
      }
      return { dial: dialWith(minted), call, transcribe: transcribeAt(url), download: downloadAt(url, life.signal), dispose: () => life.abort() }
    },

    keepOnly: async urls => {
      for (const held of [...logins.keys()]) if (!urls.includes(held)) logins.delete(held)
      for (const held of [...keptProxies.keys()]) if (!urls.includes(held)) keptProxies.delete(held)
      await Promise.all([deps.keep.keepOnly(urls).catch(() => {}), proxies.keepOnly(urls).catch(() => {})])
    },

    proxied: async urls => {
      const held = await Promise.all(urls.map(async url => ((await keptProxy(url)) === null ? [] : [url])))
      return { urls: held.flat(), durable: proxies.durable }
    },

    fetchAt: url => async (input, init) => {
      const address = input instanceof Request ? input.url : String(input)
      return reach(await doorOf(url), address, { ...init, headers: Object.fromEntries(new Headers(init?.headers)) })
    }
  }
}
