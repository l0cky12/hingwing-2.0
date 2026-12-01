import { createServer, type AddressInfo, type Socket } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { manualClock } from '../src/testing/clock'
import type { Link } from '../src/domain/session'
import { connect, dialWith, GATEWAY_PROTOCOL, HANDSHAKE_MS, TICKET_PREFIX, type Connection } from '../src/wire/link'

const until = async (done: () => boolean) => {
  while (!done()) await new Promise(resolve => setTimeout(resolve, 10))
}

describe('a gateway that takes the connection and never answers the upgrade', () => {
  const held: Socket[] = []
  const ended: Socket[] = []
  // A paused socket would never see the client hang up.
  const server = createServer(socket => {
    held.push(socket)
    socket.on('close', () => ended.push(socket)).resume()
  })
  let port = 0
  let conn: Connection | null = null
  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as AddressInfo).port
  })
  afterAll(() => {
    conn?.close()
    for (const socket of held) socket.destroy()
    server.close()
  })

  it('gives up after the handshake limit, drops the socket and waits to retry', async () => {
    const clock = manualClock()
    const links: Link[] = []
    const dial = dialWith(async () => ({ url: `ws://127.0.0.1:${port}/api/ws`, protocols: [GATEWAY_PROTOCOL, `${TICKET_PREFIX}x`], reach: 'host' }), clock)
    conn = connect(dial, { onLink: link => void links.push(link), onOnline: () => {}, onEvent: () => {}, onServerRequest: () => {} }, { startOnLaunch: false, clock })
    await until(() => held.length === 1)
    await clock.advance(HANDSHAKE_MS - 1)
    expect(conn.link.state).toBe('connecting')
    await clock.advance(1)
    expect({ upgradesHeld: held.length, link: conn.link, linksHeard: links.map(link => link.state) })
      .toMatchObject({ upgradesHeld: 1, link: { state: 'waiting', why: 'dropped', attempt: 1 }, linksHeard: ['waiting'] })
    await until(() => ended.length === 1)
  }, 10_000)
})
