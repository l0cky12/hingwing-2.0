import type { CallHermes } from '@highwing/hermes'
import type { BotId, Session } from '@highwing/hermes/domain'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseImageRequest } from '../src/ipc-contract'
import { desktopImageDeps, fixtureImageDeps, imageLoader, keptImage, readLocalFile, type ImageContext, type ImageDeps } from '../src/main/images'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])
const GIF = new TextEncoder().encode('GIF89a......')
const WEBP = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')
const AVIF = new TextEncoder().encode('\0\0\0\x1cftypavif\0\0\0\0')
const MIF1_AVIF = new TextEncoder().encode('\0\0\0\x18ftypmif1\0\0\0\0mif1avif')
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const CAP = 64
const UNDER_CAP = (head: Uint8Array) => Uint8Array.from({ length: CAP }, (_, at) => head[at] ?? 0)
const OVER_CAP = (head: Uint8Array) => Uint8Array.from({ length: CAP + 1 }, (_, at) => head[at] ?? 0)

const sessionWith = (image: string | null): Session => ({
  cwd: null,
  history: [{ items: [{ kind: 'tool', status: { s: 'done', diffs: [], image } }] }],
  run: { state: 'idle' }
}) as unknown as Session

const WEB = { kind: 'web', url: 'https://example.com/c.png' } as const
const FAR_CALL: CallHermes = async () => ({ status: 500, body: null })
const LOCAL: ImageContext = { session: sessionWith('/tmp/shot.png'), host: { at: 'here', bot: null, call: FAR_CALL }, watch: null }
const FAR: ImageContext = { ...LOCAL, host: { at: 'far', bot: 'rae' as BotId, call: FAR_CALL } }
const toolRequest = (path = '/tmp/shot.png') => ({ kind: 'tool', sessionId: 's1', path }) as never

function deps(over: Partial<ImageDeps> = {}): ImageDeps {
  return {
    fetchWeb: async () => new Response(PNG),
    readLocal: async () => PNG,
    readFar: async () => 'missing',
    savedShots: async () => new Set(),
    readMedia: async () => 'missing',
    cap: CAP,
    timeoutMs: 1000,
    ...over
  }
}

const streamOf = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk)
    controller.close()
  }
})

describe('parseImageRequest', () => {
  it.each([
    ['an https url', { kind: 'web', url: 'https://example.com/c.png' }],
    ['an http url', { kind: 'web', url: 'http://example.com/c.png' }],
    ['an absolute path of a session', { kind: 'tool', sessionId: 's1', path: '/tmp/shot.png' }],
    ['a Windows path of a session', { kind: 'tool', sessionId: 's1', path: 'C:\\shots\\a.png' }]
  ])('keeps %s', (_, raw) => {
    expect(parseImageRequest(raw)).toEqual(raw)
  })

  it.each([
    ['a file url', { kind: 'web', url: 'file:///etc/passwd' }],
    ['a javascript url', { kind: 'web', url: 'javascript:alert(1)' }],
    ['a data url', { kind: 'web', url: 'data:image/png;base64,AAAA' }],
    ['a mailto url', { kind: 'web', url: 'mailto:a@example.com' }],
    ['a relative url', { kind: 'web', url: '/c.png' }],
    ['a web request with no url', { kind: 'web' }],
    ['a tool request with a relative path', { kind: 'tool', sessionId: 's1', path: 'shot.png' }],
    ['a tool request with no session', { kind: 'tool', path: '/tmp/shot.png' }],
    ['a tool request with a blank session', { kind: 'tool', sessionId: ' ', path: '/tmp/shot.png' }],
    ['a request of another kind', { kind: 'blob', url: 'https://example.com/c.png' }],
    ['a string', 'https://example.com/c.png'],
    ['null', null]
  ])('refuses %s', (_, raw) => {
    expect(parseImageRequest(raw)).toBeNull()
  })

  it('keeps only the known fields', () => {
    expect(parseImageRequest({ kind: 'web', url: 'https://example.com/c.png', extra: 1 })).toEqual({ kind: 'web', url: 'https://example.com/c.png' })
  })
})

describe('loading a web image', () => {
  const load = (over: Partial<ImageDeps>) => imageLoader(deps(over)).load(WEB, LOCAL)

  it('fetches an https PNG and names its type from the bytes', async () => {
    const asked: string[] = []
    const outcome = await load({ fetchWeb: async url => (asked.push(url), new Response(PNG, { headers: { 'content-type': 'text/plain' } })) })
    expect(outcome).toEqual({ ok: true, type: 'image/png', bytes: PNG })
    expect(asked).toEqual(['https://example.com/c.png'])
  })

  it.each([
    ['JPEG', JPEG, 'image/jpeg'],
    ['GIF', GIF, 'image/gif'],
    ['WebP', WEBP, 'image/webp'],
    ['AVIF', AVIF, 'image/avif'],
    ['AVIF that names avif as a compatible brand', MIF1_AVIF, 'image/avif']
  ])('accepts a %s', async (_, bytes, type) => {
    await expect(load({ fetchWeb: async () => new Response(bytes) })).resolves.toMatchObject({ ok: true, type })
  })

  it('refuses an SVG, even when the server calls it a PNG', async () => {
    await expect(load({ fetchWeb: async () => new Response(SVG, { headers: { 'content-type': 'image/png' } }) })).resolves.toEqual({ ok: false })
  })

  it('refuses bytes that are no image, and an empty body', async () => {
    await expect(load({ fetchWeb: async () => new Response('<html></html>', { headers: { 'content-type': 'image/png' } }) })).resolves.toEqual({ ok: false })
    await expect(load({ fetchWeb: async () => new Response(null) })).resolves.toEqual({ ok: false })
  })

  it('refuses a Content-Length over the cap and stops the transfer', async () => {
    let signal: AbortSignal | undefined
    const fetchWeb = async (_url: string, given: AbortSignal) => (signal = given, new Response(PNG, { headers: { 'content-length': String(CAP + 1) } }))
    await expect(load({ fetchWeb })).resolves.toEqual({ ok: false })
    expect(signal?.aborted).toBe(true)
  })

  it('refuses a stream that grows past the cap and stops reading it', async () => {
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({ pull: controller => { pulled++; controller.enqueue(UNDER_CAP(PNG)) } })
    let signal: AbortSignal | undefined
    await expect(load({ fetchWeb: async (_url, given) => (signal = given, new Response(body)) })).resolves.toEqual({ ok: false })
    expect(pulled).toBeLessThan(5)
    expect(signal?.aborted).toBe(true)
  })

  it('accepts a stream of exactly the cap in several chunks', async () => {
    const whole = UNDER_CAP(PNG)
    const outcome = await load({ fetchWeb: async () => new Response(streamOf(whole.slice(0, 20), whole.slice(20))) })
    expect(outcome).toEqual({ ok: true, type: 'image/png', bytes: whole })
  })

  it('refuses an error status, a network failure and a timeout', async () => {
    await expect(load({ fetchWeb: async () => new Response(PNG, { status: 404 }) })).resolves.toEqual({ ok: false })
    await expect(load({ fetchWeb: async () => { throw new Error('offline') } })).resolves.toEqual({ ok: false })
    await expect(load({
      timeoutMs: 10,
      fetchWeb: (_url, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    })).resolves.toEqual({ ok: false })
  })

  it('refuses a response that redirected to a url that is not a web link', async () => {
    const response = new Response(PNG)
    Object.defineProperty(response, 'url', { value: 'file:///tmp/shot.png' })
    await expect(load({ fetchWeb: async () => response })).resolves.toEqual({ ok: false })
  })
})

/** Electron 45's `net` as a probe measured it: `fetch` follows a redirect into the app's own scheme and answers with url '', `request` reports each hop first. */
function electronNet(hops: readonly string[]) {
  const followed: string[] = []
  const request = () => {
    const emitter = new EventEmitter() as EventEmitter & Record<string, unknown>
    let follow = false
    emitter.setHeader = () => {}
    emitter.followRedirect = () => void (follow = true)
    emitter.abort = () => {}
    emitter.end = () => queueMicrotask(() => {
      for (const to of hops) {
        follow = false
        emitter.emit('redirect', 302, 'GET', to, {})
        if (!follow) return void emitter.emit('error', new Error('Redirect was cancelled'))
        followed.push(to)
      }
      emitter.emit('response', Object.assign(Readable.from([Buffer.from(PNG)]), { statusCode: 200, headers: { 'content-type': 'image/png' } }))
    })
    return emitter
  }
  const fetch = async () => (followed.push(...hops), new Response(PNG))
  return { net: { fetch, request } as unknown as Electron.Net, followed }
}

describe("loading a web image through Electron's net", () => {
  it("refuses a redirect into the app's own scheme before it is followed", async () => {
    const { net, followed } = electronNet(['https://example.com/next', 'highwing-inline://page/x.png'])
    await expect(imageLoader(desktopImageDeps(net)).load(WEB, LOCAL)).resolves.toEqual({ ok: false })
    expect(followed).toEqual(['https://example.com/next'])
  })

  it('loads an image a web redirect leads to', async () => {
    const { net } = electronNet(['https://example.com/next'])
    await expect(imageLoader(desktopImageDeps(net)).load(WEB, LOCAL)).resolves.toEqual({ ok: true, type: 'image/png', bytes: PNG })
  })
})

describe('loading a tool image', () => {
  const load = (context: ImageContext, over: Partial<ImageDeps> = {}, path?: string) => imageLoader(deps(over)).load(toolRequest(path), context)

  it('reads a path a finished step named, on a local connection', async () => {
    await expect(load(LOCAL)).resolves.toEqual({ ok: true, type: 'image/png', bytes: PNG })
  })

  it("reads a far Hermes's path from its machine as the chat's bot, and never from this disk", async () => {
    const asked: unknown[] = []
    let read = false
    const over: Partial<ImageDeps> = { readLocal: async () => (read = true, PNG), readFar: async (call, file, cap) => (asked.push({ call, file, cap }), JPEG) }
    await expect(load(FAR, over)).resolves.toEqual({ ok: true, type: 'image/jpeg', bytes: JPEG })
    expect(asked).toEqual([{ call: FAR_CALL, file: { path: '/tmp/shot.png', bot: 'rae' }, cap: CAP }])
    expect(read).toBe(false)
  })

  it('reads nothing for a session the live connection does not serve', async () => {
    let read = false
    const over: Partial<ImageDeps> = { readLocal: async () => (read = true, PNG), readFar: async () => (read = true, PNG) }
    await expect(load({ ...LOCAL, host: null }, over)).resolves.toEqual({ ok: false })
    expect(read).toBe(false)
  })

  it.each([['on this computer', LOCAL], ['on a far machine', FAR]])('refuses a path no step named, and a session the window does not watch, %s', async (_, context) => {
    let read = false
    const over: Partial<ImageDeps> = { readLocal: async () => (read = true, PNG), readFar: async () => (read = true, PNG) }
    await expect(load(context, over, '/etc/passwd')).resolves.toEqual({ ok: false })
    await expect(load({ ...context, session: sessionWith(null) }, over)).resolves.toEqual({ ok: false })
    await expect(load({ ...context, session: undefined }, over)).resolves.toEqual({ ok: false })
    expect(read).toBe(false)
  })

  it('refuses a step that is still running', async () => {
    const running = { cwd: null, history: [], run: { state: 'running', turn: { items: [{ kind: 'tool', status: { s: 'running', note: null } }] } } } as unknown as Session
    await expect(load({ ...LOCAL, session: running })).resolves.toEqual({ ok: false })
  })

  it('refuses a relative path even when a step named it', async () => {
    await expect(load({ ...LOCAL, session: sessionWith('shot.png') }, {}, 'shot.png')).resolves.toEqual({ ok: false })
  })

  it('refuses an SVG, a missing file and a file over the cap', async () => {
    await expect(load(LOCAL, { readLocal: async () => SVG })).resolves.toEqual({ ok: false })
    await expect(load(LOCAL, { readLocal: async () => 'missing' })).resolves.toEqual({ ok: false })
    await expect(load(LOCAL, { readLocal: async () => 'too-big' })).resolves.toEqual({ ok: false })
  })

  it('refuses the same of a far machine, and a Hermes that cannot be asked', async () => {
    await expect(load(FAR, { readFar: async () => SVG })).resolves.toEqual({ ok: false })
    await expect(load(FAR, { readFar: async () => 'missing' })).resolves.toEqual({ ok: false })
    await expect(load(FAR, { readFar: async () => 'too-big' })).resolves.toEqual({ ok: false })
    await expect(load(FAR, { readFar: async () => { throw new Error('no ticket') } })).resolves.toEqual({ ok: false })
  })

  const WINDOWS_SHOT = 'C:\\Users\\rae\\.hermes\\cache\\images\\shot.png'
  const namedOnWindows = { session: sessionWith(WINDOWS_SHOT), watch: null }
  const HERE = { at: 'here', bot: null, call: null } as const

  it("takes a far machine's Windows path", async () => {
    await expect(load({ ...namedOnWindows, host: { at: 'far', bot: null, call: FAR_CALL } }, { readFar: async () => PNG }, WINDOWS_SHOT)).resolves.toMatchObject({ ok: true })
  })

  // On Windows such a path is one of this computer's.
  it.skipIf(process.platform === 'win32')('refuses a Windows path of this computer, which names no file here', async () => {
    await expect(load({ ...namedOnWindows, host: HERE }, {}, WINDOWS_SHOT)).resolves.toEqual({ ok: false })
  })

  it.runIf(process.platform === 'win32')('takes a path from a drive of this computer', async () => {
    await expect(load({ ...namedOnWindows, host: HERE }, {}, WINDOWS_SHOT)).resolves.toMatchObject({ ok: true })
  })
})

describe("loading a reply's MEDIA file", () => {
  const SHOT = '/home/rae/.hermes/cache/images/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png'
  const mediaRequest = (path: string) => ({ kind: 'media', sessionId: 's1', path }) as never
  const UNMADE = '/home/rae/.hermes/cache/images/computer_use_0f1e2d3c4b5a69788796a5b4c3d2e1f0.png'
  const replying = (...paths: string[]): Session => ({
    cwd: null,
    history: [{ items: [{ kind: 'tool', status: { s: 'done', diffs: [], image: null } }, { kind: 'text', markdown: ['Here it is.', ...paths.map(path => `MEDIA:${path}`)].join('\n\n') }] }],
    run: { state: 'idle' }
  }) as unknown as Session
  const NOT_A_SHOT = '/home/rae/.hermes/cache/images/report.png'
  const reopened: ImageContext = { session: replying(SHOT, UNMADE, '/etc/passwd', NOT_A_SHOT), host: { at: 'far', bot: 'rae' as BotId, call: FAR_CALL }, watch: null }
  const load = (context: ImageContext, over: Partial<ImageDeps>, path = SHOT) => imageLoader(deps(over)).load(mediaRequest(path), context)

  function machine(saved: readonly string[]) {
    const read: unknown[] = []
    const asked: unknown[] = []
    const over: Partial<ImageDeps> = {
      readLocal: async path => (read.push(path), PNG),
      readFar: async (_, file) => (read.push(file), PNG),
      readMedia: async (_, file) => (read.push({ media: file }), PNG),
      savedShots: async (_, chat) => (asked.push(chat), new Set(saved))
    }
    return { read, asked, over }
  }

  it('reads a path a finished step of the chat named, without asking Hermes what its steps saved', async () => {
    const far = machine([])
    await expect(load({ ...FAR, session: sessionWith(SHOT) }, far.over)).resolves.toMatchObject({ ok: true })
    expect(far.read).toEqual([{ path: SHOT, bot: 'rae' }])
    expect(far.asked).toEqual([])
  })

  it("reads a screenshot a stored computer_use step of the chat says it saved from the media route alone, asking as the chat's bot", async () => {
    const far = machine([SHOT])
    await expect(load(reopened, far.over)).resolves.toMatchObject({ ok: true, type: 'image/png' })
    expect(far.asked).toEqual([{ sessionId: 's1', bot: 'rae' }])
    expect(far.read).toEqual([{ media: { path: SHOT, bot: 'rae' } }])
  })

  it('asks the media route for it when Hermes runs here too, and never reads this disk', async () => {
    const here = machine([SHOT])
    await expect(load({ ...reopened, host: { at: 'here', bot: null, call: FAR_CALL } }, here.over)).resolves.toMatchObject({ ok: true })
    expect(here.read).toEqual([{ media: { path: SHOT, bot: null } }])
  })

  it('asks for the stored steps and the file on the connection that served the chat', async () => {
    const served: CallHermes = async () => ({ status: 500, body: null })
    const used: CallHermes[] = []
    await load({ ...reopened, host: { at: 'far', bot: 'rae' as BotId, call: served } }, {
      savedShots: async call => (used.push(call), new Set([SHOT])),
      readMedia: async call => (used.push(call), PNG)
    })
    expect(used).toEqual([served, served])
  })

  it('asks nothing when the connection that served the chat has no route', async () => {
    const here = machine([SHOT])
    await expect(load({ ...reopened, host: { at: 'here', bot: null, call: null } }, here.over)).resolves.toEqual({ ok: false })
    expect(here.asked).toEqual([])
    expect(here.read).toEqual([])
  })

  it('refuses what the media route will not serve', async () => {
    const far = machine([SHOT])
    await expect(load(reopened, { ...far.over, readMedia: async () => 'missing' })).resolves.toEqual({ ok: false })
    await expect(load(reopened, { ...far.over, readMedia: async () => SVG })).resolves.toEqual({ ok: false })
    await expect(load(reopened, { ...far.over, readMedia: async () => { throw new Error('no ticket') } })).resolves.toEqual({ ok: false })
  })

  it('fetches nothing for a path no step of the chat made', async () => {
    const far = machine([SHOT])
    await expect(load(reopened, far.over, UNMADE)).resolves.toEqual({ ok: false })
    await expect(load(reopened, far.over, '/etc/passwd')).resolves.toEqual({ ok: false })
    expect(far.read).toEqual([])
  })

  it('reads what the stored steps saved once while the window watches the chat, and again once a failed read or the watch is gone', async () => {
    const far = machine([SHOT, UNMADE])
    let failing = true
    const loader = imageLoader(deps({ ...far.over, savedShots: async (call, chat) => (failing ? Promise.reject(new Error('no ticket')) : far.over.savedShots!(call, chat)) }))
    const watch = {}
    const watching = { ...reopened, watch }
    await expect(loader.load(mediaRequest(SHOT), watching)).resolves.toEqual({ ok: false })
    failing = false
    await expect(Promise.all([loader.load(mediaRequest(SHOT), watching), loader.load(mediaRequest(UNMADE), watching)])).resolves.toMatchObject([{ ok: true }, { ok: true }])
    await expect(loader.load(mediaRequest(SHOT), watching)).resolves.toMatchObject({ ok: true })
    expect(far.asked).toHaveLength(1)
    await expect(loader.load(mediaRequest(SHOT), { ...reopened, watch: {} })).resolves.toMatchObject({ ok: true })
    expect(far.asked).toHaveLength(2)
  })

  it('asks Hermes nothing for a path that cannot be a capture, even one a reply names', async () => {
    const far = machine([NOT_A_SHOT])
    await expect(load(reopened, far.over, NOT_A_SHOT)).resolves.toEqual({ ok: false })
    expect(far.asked).toEqual([])
  })

  it('asks Hermes nothing for a path no reply of the chat names', async () => {
    const far = machine([SHOT])
    await expect(load({ ...reopened, session: replying() }, far.over)).resolves.toEqual({ ok: false })
    expect(far.asked).toEqual([])
    expect(far.read).toEqual([])
  })

  it('fetches nothing when Hermes cannot say what the steps saved, or the window does not watch the chat', async () => {
    const far = machine([SHOT])
    await expect(load(reopened, { ...far.over, savedShots: async () => { throw new Error('no ticket') } })).resolves.toEqual({ ok: false })
    await expect(load({ ...reopened, host: null }, far.over)).resolves.toEqual({ ok: false })
    await expect(load({ ...reopened, session: undefined }, far.over)).resolves.toEqual({ ok: false })
    expect(far.read).toEqual([])
    expect(far.asked).toEqual([])
  })

  it('parses a media request as main gets it', () => {
    expect(parseImageRequest({ kind: 'media', sessionId: 's1', path: SHOT })).toEqual({ kind: 'media', sessionId: 's1', path: SHOT })
    expect(parseImageRequest({ kind: 'media', sessionId: 's1', path: 'shot.png' })).toBeNull()
  })
})

describe('readLocalFile', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'highwing-images-'))
    await writeFile(join(folder, 'fits.png'), UNDER_CAP(PNG))
    await writeFile(join(folder, 'big.png'), OVER_CAP(PNG))
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  it('reads a file at the cap, refuses one over it by its size, and calls a missing path and a folder missing', async () => {
    expect(Uint8Array.from(await readLocalFile(join(folder, 'fits.png'), CAP) as Uint8Array)).toEqual(UNDER_CAP(PNG))
    await expect(readLocalFile(join(folder, 'big.png'), CAP)).resolves.toBe('too-big')
    await expect(readLocalFile(join(folder, 'gone.png'), CAP)).resolves.toBe('missing')
    await expect(readLocalFile(folder, CAP)).resolves.toBe('missing')
  })

  it('loads a real file through the loader, and refuses one over the cap', async () => {
    const loader = imageLoader(deps({ readLocal: readLocalFile }))
    const named = (path: string): ImageContext => ({ session: sessionWith(path), host: { at: 'here', bot: null, call: null }, watch: null })
    const fits = join(folder, 'fits.png')
    const big = join(folder, 'big.png')
    await expect(loader.load(toolRequest(fits), named(fits))).resolves.toMatchObject({ ok: true, type: 'image/png' })
    await expect(loader.load(toolRequest(big), named(big))).resolves.toEqual({ ok: false })
  })
})

describe('the fixture loader', () => {
  const media = { 'https://example.com/c.png': Buffer.from(PNG).toString('base64'), '/tmp/shot.png': Buffer.from(PNG).toString('base64'), 'https://example.com/v.svg': Buffer.from(SVG).toString('base64') }
  const loader = imageLoader({ ...fixtureImageDeps(media), cap: CAP })

  it('answers a web url and a named path from the header, and a key that is not there as missing', async () => {
    await expect(loader.load(WEB, LOCAL)).resolves.toMatchObject({ ok: true, type: 'image/png' })
    await expect(loader.load(toolRequest(), LOCAL)).resolves.toMatchObject({ ok: true, type: 'image/png' })
    await expect(loader.load({ kind: 'web', url: 'https://example.com/other.png' }, LOCAL)).resolves.toEqual({ ok: false })
  })

  it('still sniffs and caps the fixture bytes', async () => {
    await expect(loader.load({ kind: 'web', url: 'https://example.com/v.svg' }, LOCAL)).resolves.toEqual({ ok: false })
    const big = imageLoader({ ...fixtureImageDeps({ 'https://example.com/c.png': Buffer.from(OVER_CAP(PNG)).toString('base64') }), cap: CAP })
    await expect(big.load(WEB, LOCAL)).resolves.toEqual({ ok: false })
  })

  it('has no media without a header field', async () => {
    await expect(imageLoader(fixtureImageDeps(undefined)).load(WEB, LOCAL)).resolves.toEqual({ ok: false })
  })
})

describe('a picture the window asks main to keep', () => {
  it('takes its extension from its bytes, so JPEG bytes named photo.png save as photo.jpg', () => {
    expect(keptImage({ name: 'photo.png', bytes: JPEG }, CAP)).toEqual({ type: 'image/jpeg', bytes: JPEG, filename: 'photo.jpg' })
    expect(keptImage({ name: 'clip', bytes: GIF }, CAP)?.filename).toBe('clip.gif')
  })

  it('keeps a dot that is not an image extension, as alt text has', () => {
    expect(keptImage({ name: 'Sales vs. forecast', bytes: PNG }, CAP)?.filename).toBe('Sales vs. forecast.png')
    expect(keptImage({ name: 'v1.2 chart', bytes: PNG }, CAP)?.filename).toBe('v1.2 chart.png')
  })

  it('loses folders, so ../../x.png saves as x.png', () => {
    expect(keptImage({ name: '../../x.png', bytes: PNG }, CAP)?.filename).toBe('x.png')
    expect(keptImage({ name: 'C:\\Users\\me\\x.png', bytes: PNG }, CAP)?.filename).toBe('x.png')
  })

  it('drops characters a file name cannot hold, and keeps a long name to 80 characters', () => {
    expect(keptImage({ name: 'q3: "sales" <final>?.png', bytes: PNG }, CAP)?.filename).toBe('q3 sales final.png')
    expect(keptImage({ name: `${'a'.repeat(200)}.png`, bytes: PNG }, CAP)?.filename).toBe(`${'a'.repeat(80)}.png`)
  })

  it.each(['', '   ', '\u0001\u0002', '..', '/'])('saves an empty or unprintable name %j as image.png', name => {
    expect(keptImage({ name, bytes: PNG }, CAP)?.filename).toBe('image.png')
  })

  it.each([
    ['bytes that are not an image', { name: 'v.svg', bytes: SVG }],
    ['bytes over the cap', { name: 'big.png', bytes: OVER_CAP(PNG) }],
    ['bytes that are not a Uint8Array', { name: 'x.png', bytes: [...PNG] }],
    ['a name that is not a string', { name: 7, bytes: PNG }],
    ['no object at all', null]
  ])('refuses %s', (_, raw) => {
    expect(keptImage(raw, CAP)).toBeNull()
  })

  it('takes bytes right at the cap', () => {
    expect(keptImage({ name: 'x', bytes: UNDER_CAP(PNG) }, CAP)?.filename).toBe('x.png')
  })
})
