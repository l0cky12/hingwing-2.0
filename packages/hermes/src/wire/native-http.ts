import { request, type IncomingMessage } from 'node:http'
import { bodyWithin, type HttpAnswer } from './link'

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export interface TicketRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  /** The path and query on the gateway's origin. */
  readonly path: string
  readonly json?: Readonly<Record<string, unknown>> | undefined
  /** How long the gateway has to answer, its body included. */
  readonly ms: number
  readonly signal?: AbortSignal | undefined
  /** The longest body `sendWithTicket` reads. */
  readonly maxBytes?: number | undefined
}

/**
 * One request to a gateway's loopback listener with a `native-http` ticket, resolved once the gateway answers with a status. The
 * body is the caller's to read, and `ms` covers it too. Hermes's gate refuses a ticket that comes with an `Origin` header
 * (dashboard_auth/native_http.py:200), which `fetch` may add, so this goes through `node:http`. One request per connection, so a
 * relay that carries one connection carries all of it. A redirect is never followed, so the ticket goes only to the address the
 * gateway named.
 */
export function askWithTicket(origin: string, ticket: string, { method, path, json, ms, signal }: TicketRequest, accept: string): Promise<IncomingMessage> {
  const body = json === undefined ? null : JSON.stringify(json)
  const deadline = AbortSignal.timeout(ms)
  return new Promise((resolve, reject) => {
    const asked = request(new URL(path, origin), {
      method,
      signal: signal === undefined ? deadline : AbortSignal.any([signal, deadline]),
      headers: {
        accept,
        ...(body === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        'x-hermes-gateway-ticket': ticket,
        connection: 'close'
      }
    }, resolve)
    asked.on('error', reject)
    asked.end(body)
  })
}

/** The same request, with the gateway's answer read as JSON. */
export async function sendWithTicket(origin: string, ticket: string, asked: TicketRequest): Promise<HttpAnswer> {
  const response = await askWithTicket(origin, ticket, asked, 'application/json')
  try {
    return { status: response.statusCode ?? 0, body: jsonOf(await bodyWithin(response, asked.maxBytes)) }
  } finally {
    response.destroy()
  }
}
