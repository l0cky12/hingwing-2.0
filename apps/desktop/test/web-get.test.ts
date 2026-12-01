import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { isWebPage } from '../src/ipc-contract'
import { isLoopbackPage, MAX_HOPS, readUpTo, webGet } from '../src/main/web-get'

function fakeNet(hops: readonly string[], page = '<title>landed</title>') {
  const opened: Electron.ClientRequestConstructorOptions[] = []
  const followed: string[] = []
  let aborted = 0
  const request = (options: Electron.ClientRequestConstructorOptions) => {
    opened.push(options)
    const emitter = new EventEmitter() as EventEmitter & Record<string, unknown>
    let follow = false
    emitter.setHeader = () => {}
    emitter.followRedirect = () => void (follow = true)
    emitter.abort = () => void aborted++
    emitter.end = () => queueMicrotask(() => {
      for (const to of hops) {
        follow = false
        emitter.emit('redirect', 302, 'GET', to, {})
        if (!follow) return void emitter.emit('error', new Error('Redirect was cancelled'))
        followed.push(to)
      }
      emitter.emit('response', Object.assign(Readable.from([Buffer.from(page)]), { statusCode: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    })
    return emitter as unknown as Electron.ClientRequest
  }
  return { net: { request } as Pick<Electron.Net, 'request'>, opened, followed, aborts: () => aborted }
}

const text = async (body: AsyncIterable<Uint8Array>) => Buffer.from((await readUpTo(body, 1024)).bytes).toString()
const signal = () => new AbortController().signal

describe('webGet, the one way main fetches a page a bot named', () => {
  it('asks with no cookies and judges redirects itself', async () => {
    const { net, opened } = fakeNet([])
    await webGet(net, isWebPage)('https://a.test/', signal())
    expect(opened).toEqual([{ url: 'https://a.test/', method: 'GET', redirect: 'manual', credentials: 'omit' }])
  })

  it('follows an allowed hop and says where it landed', async () => {
    const { net, followed } = fakeNet(['https://a.test/next', 'https://b.test/end'])
    const reply = await webGet(net, isWebPage)('http://a.test/', signal())
    expect(followed).toEqual(['https://a.test/next', 'https://b.test/end'])
    expect(reply).toMatchObject({ url: 'https://b.test/end', status: 200, contentType: 'text/html; charset=utf-8' })
    expect(await text(reply.body)).toBe('<title>landed</title>')
  })

  it.each(['file:///etc/hostname', 'highwing-inline://page/x', 'javascript:alert(1)', 'data:text/html,hi'])('refuses a hop to %s before it is followed', async to => {
    const { net, followed, aborts } = fakeNet(['https://a.test/next', to])
    await expect(webGet(net, isWebPage)('https://a.test/', signal())).rejects.toThrow(to)
    expect(followed).toEqual(['https://a.test/next'])
    expect(aborts()).toBe(1)
  })

  it('follows http up to https and refuses https down to http', async () => {
    const up = fakeNet(['https://a.test/secure'])
    await expect(webGet(up.net, isWebPage)('http://a.test/', signal())).resolves.toMatchObject({ url: 'https://a.test/secure' })
    const down = fakeNet(['https://a.test/next', 'http://a.test/plain'])
    await expect(webGet(down.net, isWebPage)('https://a.test/', signal())).rejects.toThrow('http://a.test/plain')
    expect(down.followed).toEqual(['https://a.test/next'])
    const shouted = fakeNet(['http://a.test/plain'])
    await expect(webGet(shouted.net, isWebPage)('HTTPS://a.test/', signal())).rejects.toThrow('http://a.test/plain')
  })

  it(`follows ${MAX_HOPS} hops and refuses the next`, async () => {
    const hops = Array.from({ length: MAX_HOPS + 1 }, (_, at) => `https://a.test/${at}`)
    const { net, followed } = fakeNet(hops)
    await expect(webGet(net, isWebPage)('https://a.test/', signal())).rejects.toThrow()
    expect(followed).toEqual(hops.slice(0, MAX_HOPS))
  })

  it('never opens a request for a refused start URL', async () => {
    const { net, opened } = fakeNet([])
    await expect(webGet(net, isWebPage)('file:///etc/passwd', signal())).rejects.toThrow()
    await expect(webGet(net, isLoopbackPage)('https://a.test/', signal())).rejects.toThrow()
    expect(opened).toEqual([])
  })

  it('aborts the request when the signal fires', async () => {
    const { net, aborts } = fakeNet([])
    const controller = new AbortController()
    const asked = webGet(net, isWebPage)('https://a.test/', controller.signal)
    controller.abort(new Error('late'))
    await expect(asked).rejects.toThrow('late')
    expect(aborts()).toBe(1)
  })
})

describe('isLoopbackPage, what a fixture run may fetch', () => {
  it.each([
    ['http://127.0.0.1:4000/a.html', true],
    ['http://localhost/', true],
    ['http://[::1]:8080/', true],
    ['http://unreachable.invalid/', false],
    ['https://example.com/', false],
    ['file:///tmp/a.html', false]
  ])('%s is %s', (url, loopback) => {
    expect(isLoopbackPage(url)).toBe(loopback)
  })
})

describe('readUpTo', () => {
  const chunks = (...sizes: number[]) => Readable.from(sizes.map((size, at) => Buffer.alloc(size, at + 1)))

  it('answers a body under the cap whole', async () => {
    expect(await readUpTo(chunks(3, 4), 10)).toEqual({ bytes: new Uint8Array([1, 1, 1, 2, 2, 2, 2]), whole: true })
  })

  it('answers a body of exactly the cap whole', async () => {
    expect((await readUpTo(chunks(5, 5), 10)).whole).toBe(true)
  })

  it('cuts at the cap and stops reading', async () => {
    let pulled = 0
    async function* endless() {
      for (;;) {
        pulled++
        yield new Uint8Array(4).fill(7)
      }
    }
    expect(await readUpTo(endless(), 10)).toEqual({ bytes: new Uint8Array(10).fill(7), whole: false })
    expect(pulled).toBe(3)
  })
})
