import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import { FAR_IMAGE_MS, readFarImage, readMediaImage } from '../src/wire/far-image'
import { profiled, type CallHermes, type HermesAsk, type HttpAnswer } from '../src/wire/link'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const dataUrl = (bytes: Uint8Array, type = 'image/png') => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`
const SHOT = '/home/rae/.hermes/profiles/rae/cache/images/computer_use_0a1b.png'
const CAP = 64

const refusal = (status: number, detail: string): HttpAnswer => ({ status, body: { detail } })
const OUTSIDE = refusal(403, 'Path outside media roots')

function hermes(answers: Readonly<Record<string, HttpAnswer>>) {
  const asked: HermesAsk[] = []
  const call: CallHermes = async ask => {
    asked.push(ask)
    return answers[new URL(ask.path, 'http://hermes').pathname] ?? refusal(404, 'Not Found')
  }
  return { asked, call, paths: () => asked.map(ask => new URL(ask.path, 'http://hermes').pathname) }
}

const read = (call: CallHermes, path = SHOT, bot: string | null = 'rae') => readFarImage(call, { path, bot: bot as BotId | null }, CAP)

describe('reading an image of the Hermes machine', () => {
  it("asks the media route for the path as the chat's bot, and is the bytes of its data URL", async () => {
    const far = hermes({ '/api/media': { status: 200, body: { data_url: dataUrl(PNG) } } })
    expect(Uint8Array.from(await read(far.call, '/home/rae/a b&c.png') as Uint8Array)).toEqual(PNG)
    expect(far.asked).toHaveLength(1)
    const [ask] = far.asked
    // The JSON around the data URL fits in the 1 KiB past the cap's base64.
    expect(ask).toMatchObject({ method: 'GET', profile: 'rae', ms: FAR_IMAGE_MS, maxBytes: 88 + 1024 })
    const url = new URL(profiled(ask!).path, 'http://hermes')
    expect(url.pathname).toBe('/api/media')
    expect(Object.fromEntries(url.searchParams)).toEqual({ path: '/home/rae/a b&c.png', profile: 'rae' })
  })

  it('names no profile for a chat whose bot it does not know', async () => {
    const far = hermes({ '/api/media': { status: 200, body: { data_url: dataUrl(PNG) } } })
    await read(far.call, SHOT, null)
    expect(profiled(far.asked[0]!).path).toBe(`/api/media?${new URLSearchParams({ path: SHOT })}`)
  })

  it.each([
    ['a path outside its folders', OUTSIDE],
    ['a type it does not serve', refusal(415, 'Unsupported media type')],
    ['a Hermes with no media route', refusal(404, 'No such API endpoint: /api/media')]
  ])('asks the data URL route when the media route passes on the path: %s', async (_, passed) => {
    const far = hermes({ '/api/media': passed, '/api/fs/read-data-url': { status: 200, body: { dataUrl: dataUrl(PNG) } } })
    expect(Uint8Array.from(await read(far.call, '/tmp/shot.png') as Uint8Array)).toEqual(PNG)
    expect(far.paths()).toEqual(['/api/media', '/api/fs/read-data-url'])
    expect(Object.fromEntries(new URL(profiled(far.asked[1]!).path, 'http://hermes').searchParams)).toEqual({ path: '/tmp/shot.png', profile: 'rae' })
  })

  it.each([
    ['a file that is gone', refusal(404, 'File not found'), 'missing'],
    ['a file over Hermes\'s own cap', refusal(413, 'File too large'), 'too-big'],
    ['a ticket Hermes did not take', refusal(401, 'Unauthorized'), 'missing'],
    ['a Hermes that failed', { status: 500, body: null }, 'missing'],
    ['a 404 the route did not write', refusal(404, 'Not Found'), 'missing']
  ] as const)('stops at the media route for %s', async (_, answer, verdict) => {
    const far = hermes({ '/api/media': answer, '/api/fs/read-data-url': { status: 200, body: { dataUrl: dataUrl(PNG) } } })
    await expect(read(far.call)).resolves.toBe(verdict)
    expect(far.paths()).toEqual(['/api/media'])
  })

  it('is missing when both routes pass on the path, and when the second refuses it', async () => {
    await expect(read(hermes({ '/api/media': OUTSIDE }).call)).resolves.toBe('missing')
    await expect(read(hermes({ '/api/media': OUTSIDE, '/api/fs/read-data-url': refusal(403, 'Access to sensitive files is not allowed') }).call)).resolves.toBe('missing')
    await expect(read(hermes({ '/api/media': OUTSIDE, '/api/fs/read-data-url': refusal(404, 'File not found') }).call)).resolves.toBe('missing')
  })

  it('holds a file to the cap by its length, before and after it is decoded', async () => {
    const sized = (length: number) => hermes({ '/api/media': { status: 200, body: { data_url: dataUrl(Uint8Array.from({ length }, (_, at) => PNG[at] ?? 0)) } } }).call
    expect((await read(sized(CAP)) as Uint8Array).byteLength).toBe(CAP)
    // 65 bytes encode to as many characters as 64 do, so only the decoded length tells them apart.
    await expect(read(sized(CAP + 1))).resolves.toBe('too-big')
    await expect(read(sized(CAP * 4))).resolves.toBe('too-big')
  })

  it.each([
    ['no data URL', {}],
    ['the other route\'s key', { dataUrl: dataUrl(PNG) }],
    ['a data URL that is not base64', { data_url: 'data:image/png,%89PNG' }],
    ['a web address', { data_url: 'https://example.com/a.png' }],
    ['a body that is no object', null]
  ])('is missing for a 200 with %s', async (_, body) => {
    await expect(read(hermes({ '/api/media': { status: 200, body } }).call)).resolves.toBe('missing')
  })

  it('rejects when Hermes cannot be asked', async () => {
    await expect(read(async () => { throw new Error('no ticket') })).rejects.toThrow('no ticket')
  })
})

describe('reading an image of the Hermes machine from its media route alone', () => {
  it('asks the media route only, and is missing where it passes the path on', async () => {
    const far = hermes({ '/api/media': OUTSIDE, '/api/fs/read-data-url': { status: 200, body: { dataUrl: dataUrl(PNG) } } })
    expect(await readMediaImage(far.call, { path: '/tmp/shot.png', bot: null }, CAP)).toBe('missing')
    expect(far.paths()).toEqual(['/api/media'])
  })
})
