import { describe, expect, it } from 'vitest'
import { HEAD_CAP, ICON_CAP, KEEP_MS, linkCards, MISS_KEEP_MS, PAGES_KEPT } from '../src/main/link-cards'
import type { WebReply } from '../src/main/web-get'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16])

type Answer = Partial<Omit<WebReply, 'body'>> & { readonly body?: string | Uint8Array | AsyncIterable<Uint8Array> }
const html = (body: string, contentType = 'text/html; charset=utf-8'): Answer => ({ body, contentType })
const image = (bytes: Uint8Array): Answer => ({ body: bytes, contentType: 'image/png' })
const MISSING: Answer = { status: 404, body: 'not here', contentType: 'text/html' }

async function* once(bytes: Uint8Array) {
  yield bytes
}

function aborted(signal: AbortSignal): Promise<never> {
  const ended = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
  ended.catch(() => {})
  return ended
}

async function* ending(body: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const stop = aborted(signal)
  const chunks = body[Symbol.asyncIterator]()
  for (;;) {
    const step = await Promise.race([chunks.next(), stop])
    if (step.done) return
    yield step.value
  }
}

function rig(site: Readonly<Record<string, Answer | (() => Promise<Answer>)>>, timeoutMs = 200) {
  let on = true
  let clock = 0
  const gets: string[] = []
  const cards = linkCards({
    get: async (url, signal) => {
      gets.push(url)
      const held = site[url]
      const answer = typeof held === 'function' ? await Promise.race([held(), aborted(signal)]) : held ?? MISSING
      const body = answer.body ?? ''
      return {
        url: answer.url ?? url,
        status: answer.status ?? 200,
        contentType: answer.contentType ?? null,
        body: ending(typeof body === 'string' ? once(new TextEncoder().encode(body)) : body instanceof Uint8Array ? once(body) : body, signal)
      }
    },
    enabled: () => on,
    now: () => clock,
    pageTimeoutMs: timeoutMs,
    iconTimeoutMs: timeoutMs
  })
  return { cards, gets, turn: (next: boolean) => void (on = next), later: (ms: number) => void (clock += ms) }
}

const A = 'https://docs.example.com/guide'
const PAGE_A = '<html><head><title>The guide</title><meta property="og:site_name" content="Example Docs"><link rel="icon" href="/icon.png"></head><body>…</body></html>'

describe('linkCards, the previews main reads for links', () => {
  it('answers the title, site, landing host and icon of a page', async () => {
    const { cards, gets } = rig({ [A]: html(PAGE_A), 'https://docs.example.com/icon.png': image(PNG) })
    expect(await cards.read(A)).toEqual({ s: 'page', title: 'The guide', site: 'Example Docs', host: 'docs.example.com', icon: { type: 'image/png', bytes: PNG } })
    expect(gets).toEqual([A, 'https://docs.example.com/icon.png'])
  })

  it('requests only the page asked for and its icon', async () => {
    const { cards, gets } = rig({ [A]: html(PAGE_A), 'https://docs.example.com/icon.png': image(PNG), 'https://b.test/': html('<title>B</title>') })
    await cards.read(A)
    expect(gets.every(url => url.startsWith('https://docs.example.com/'))).toBe(true)
  })

  it('answers off and requests nothing while previews are off, even for a URL it keeps', async () => {
    const { cards, gets, turn } = rig({ [A]: html(PAGE_A), 'https://docs.example.com/icon.png': image(PNG) })
    turn(false)
    expect(await cards.read(A)).toEqual({ s: 'off' })
    expect(gets).toEqual([])
    turn(true)
    await cards.read(A)
    const asked = gets.length
    turn(false)
    expect(await cards.read(A)).toEqual({ s: 'off' })
    expect(gets).toHaveLength(asked)
    turn(true)
    expect(await cards.read(A)).toMatchObject({ s: 'page', title: 'The guide' })
    expect(gets).toHaveLength(asked)
  })

  it('starts no icon request once previews go off during a page read', async () => {
    let land!: (answer: Answer) => void
    const { cards, gets, turn } = rig({ [A]: () => new Promise(resolve => (land = resolve)), 'https://docs.example.com/icon.png': image(PNG) })
    const reading = cards.read(A)
    await Promise.resolve()
    turn(false)
    land(html(PAGE_A))
    expect(await reading).toEqual({ s: 'off' })
    expect(gets).toEqual([A])
  })

  it('does not keep as a miss an icon it did not ask for because previews were off', async () => {
    let land!: (answer: Answer) => void
    const { cards, gets, turn } = rig({ [A]: () => new Promise(resolve => (land = resolve)), 'https://docs.example.com/icon.png': image(PNG) })
    const reading = cards.read(A)
    await Promise.resolve()
    turn(false)
    land(html(PAGE_A))
    expect(await reading).toEqual({ s: 'off' })
    turn(true)
    expect(await cards.read(A)).toMatchObject({ s: 'page', icon: { type: 'image/png' } })
    expect(gets).toEqual([A, 'https://docs.example.com/icon.png'])
  })

  it('still keeps another page whose read was in flight when previews went off', async () => {
    const B = 'https://b.test/'
    let landA!: (answer: Answer) => void
    let landB!: (answer: Answer) => void
    const { cards, gets, turn } = rig({ [A]: () => new Promise(resolve => (landA = resolve)), [B]: () => new Promise(resolve => (landB = resolve)) })
    const readingA = cards.read(A)
    const readingB = cards.read(B)
    await Promise.resolve()
    turn(false)
    landA(html(PAGE_A))
    expect(await readingA).toEqual({ s: 'off' })
    landB(html('<title>B</title>'))
    expect(await readingB).toEqual({ s: 'off' })
    turn(true)
    expect(await cards.read(B)).toMatchObject({ title: 'B' })
    expect(gets.filter(url => url === B)).toHaveLength(1)
  })

  it('does not keep a failure that came while previews were off', async () => {
    let land!: (answer: Answer) => void
    const { cards, gets, turn } = rig({ [A]: () => new Promise(resolve => (land = resolve)) })
    const reading = cards.read(A)
    await Promise.resolve()
    turn(false)
    land({ status: 503, body: 'busy', contentType: 'text/html' })
    expect(await reading).toEqual({ s: 'off' })
    turn(true)
    expect(await cards.read(A)).toEqual({ s: 'failed' })
    expect(gets).toEqual([A, A])
  })

  it('keeps a preview and asks the site once', async () => {
    const { cards, gets } = rig({ [A]: html(PAGE_A), 'https://docs.example.com/icon.png': image(PNG) })
    const first = await cards.read(A)
    expect(await cards.read(A)).toEqual(first)
    expect(await cards.read(`${A}#install`)).toEqual(first)
    expect(gets).toHaveLength(2)
  })

  it('shares one read between asks made at once', async () => {
    let land!: (answer: Answer) => void
    const { cards, gets } = rig({ [A]: () => new Promise(resolve => (land = resolve)) })
    const both = Promise.all([cards.read(A), cards.read(A)])
    await Promise.resolve()
    land(html('<title>Once</title>'))
    const [first, second] = await both
    expect(first).toEqual(second)
    expect(gets.filter(url => url === A)).toHaveLength(1)
  })

  it(`keeps at most ${PAGES_KEPT} pages and drops the least recently asked`, async () => {
    const site = Object.fromEntries(Array.from({ length: PAGES_KEPT + 1 }, (_, at) => [`https://p.test/${at}`, html(`<title>${at}</title>`)]))
    const { cards, gets } = rig(site)
    const pageGets = () => gets.filter(url => !url.endsWith('favicon.ico'))
    for (let at = 0; at < PAGES_KEPT; at++) await cards.read(`https://p.test/${at}`)
    await cards.read('https://p.test/0')
    await cards.read(`https://p.test/${PAGES_KEPT}`)
    expect(pageGets()).toHaveLength(PAGES_KEPT + 1)
    await cards.read('https://p.test/0')
    expect(pageGets()).toHaveLength(PAGES_KEPT + 1)
    await cards.read('https://p.test/1')
    expect(pageGets()).toHaveLength(PAGES_KEPT + 2)
  })

  it('reads a page again after 30 minutes, and a dead link again after a minute', async () => {
    const { cards, gets, later } = rig({ [A]: html('<title>A</title>') })
    const pageGets = (url: string) => gets.filter(asked => asked === url).length
    await cards.read(A)
    await cards.read('https://dead.test/')
    later(MISS_KEEP_MS - 1)
    await cards.read('https://dead.test/')
    expect(pageGets('https://dead.test/')).toBe(1)
    later(1)
    await cards.read('https://dead.test/')
    expect(pageGets('https://dead.test/')).toBe(2)
    later(KEEP_MS - MISS_KEEP_MS - 1)
    await cards.read(A)
    expect(pageGets(A)).toBe(1)
    later(1)
    await cards.read(A)
    expect(pageGets(A)).toBe(2)
  })

  it('asks a site for its icon once for every page on it', async () => {
    const { cards, gets } = rig({ 'https://s.test/1': html('<title>1</title>'), 'https://s.test/2': html('<title>2</title>'), 'https://s.test/favicon.ico': image(ICO) })
    expect(await cards.read('https://s.test/1')).toMatchObject({ icon: { type: 'image/x-icon' } })
    expect(await cards.read('https://s.test/2')).toMatchObject({ icon: { type: 'image/x-icon' } })
    expect(gets.filter(url => url.endsWith('favicon.ico'))).toHaveLength(1)
  })

  it.each([
    ['a 404', MISSING],
    ['a page that is not HTML', { body: '%PDF-1.7', contentType: 'application/pdf' }],
    ['a server error', { status: 500, body: '<title>Oops</title>', contentType: 'text/html' }]
  ])('answers failed for %s', async (_, answer) => {
    expect(await rig({ [A]: answer }).cards.read(A)).toEqual({ s: 'failed' })
  })

  it('answers failed for a request that throws, as a refused redirect does', async () => {
    expect(await rig({ [A]: () => Promise.reject(new Error('Highwing does not follow a redirect to file:///etc/hostname')) }).cards.read(A)).toEqual({ s: 'failed' })
  })

  it('answers failed for a page that hangs past its wait, even one whose body never ends', async () => {
    const stalled: AsyncIterable<Uint8Array> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }
    expect(await rig({ [A]: () => new Promise(() => {}) }, 20).cards.read(A)).toEqual({ s: 'failed' })
    expect(await rig({ [A]: { body: stalled, contentType: 'text/html' } }, 20).cards.read(A)).toEqual({ s: 'failed' })
  })

  it('takes host and icons from where a redirect landed', async () => {
    const { cards, gets } = rig({
      'https://short.test/x': { ...html('<title>Landed</title><link rel=icon href=i.png>'), url: 'https://www.landing.test/a/page' },
      'https://www.landing.test/a/i.png': image(PNG)
    })
    expect(await cards.read('https://short.test/x')).toMatchObject({ host: 'landing.test', title: 'Landed', icon: { type: 'image/png' } })
    expect(gets).toEqual(['https://short.test/x', 'https://www.landing.test/a/i.png'])
  })

  it('reads a long page up to its head and no further', async () => {
    let pulled = 0
    async function* long() {
      yield new TextEncoder().encode('<title>Early</title>')
      for (;;) {
        pulled += 64 * 1024
        yield new Uint8Array(64 * 1024).fill(0x20)
      }
    }
    expect(await rig({ [A]: { body: long(), contentType: 'text/html' } }).cards.read(A)).toMatchObject({ s: 'page', title: 'Early' })
    expect(pulled).toBeLessThanOrEqual(HEAD_CAP + 64 * 1024)
  })

  it('cleans what a page says of itself before it is drawn', async () => {
    const title = `  Café &amp; Bar&#8217;s\n\t&lt;menu&gt; &#x1F37A; &bogus; \u202Egnp.exe\u202C\u0007 ${'x'.repeat(400)}`
    const card = await rig({ [A]: html(`<title>${title}</title><meta content='Th&quot;e\u2066 Site' property=og:site_name>`) }).cards.read(A)
    expect(card).toMatchObject({ s: 'page', site: 'Th"e Site' })
    const drawn = card.s === 'page' ? card.title! : ''
    expect(drawn).toMatch(/^Café & Bar’s <menu> 🍺 &bogus; gnp\.exe x+$/)
    expect([...drawn]).toHaveLength(200)
  })

  it('falls back to og:title, and answers a page with no title by its host', async () => {
    const { cards } = rig({ [A]: html('<meta property="og:title" content="From OG">'), 'https://bare.test/': html('<p>no head') })
    expect(await cards.read(A)).toMatchObject({ s: 'page', title: 'From OG' })
    expect(await cards.read('https://bare.test/')).toEqual({ s: 'page', title: null, site: null, host: 'bare.test', icon: null })
  })

  it('ignores a title inside a script, a comment or the body', async () => {
    const page = '<head><script>document.title = "<title>Script</title>"</script><!-- <title>Comment</title> --></head><body><title>Body</title>'
    expect(await rig({ [A]: html(page) }).cards.read(A)).toMatchObject({ s: 'page', title: null })
  })

  it('answers the title once the icons have had one wait between them, not one each', async () => {
    const hang = () => new Promise<Answer>(() => {})
    const { cards } = rig({ [A]: html(PAGE_A), 'https://docs.example.com/icon.png': hang, 'https://docs.example.com/favicon.ico': hang }, 300)
    const started = performance.now()
    expect(await cards.read(A)).toMatchObject({ s: 'page', title: 'The guide', icon: null })
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('still takes the favicon when the declared icon fails at once', async () => {
    const { cards } = rig({ [A]: html(PAGE_A), 'https://docs.example.com/favicon.ico': image(ICO) })
    expect(await cards.read(A)).toMatchObject({ icon: { type: 'image/x-icon' } })
  })

  it('reads a tag-like example inside the title as the title, not as a tag', async () => {
    const page = '<title>Fixing <meta charset="utf-8></title><meta property="og:site_name" content="Example Docs">'
    expect(await rig({ [A]: html(page) }).cards.read(A)).toMatchObject({ title: 'Fixing <meta charset="utf-8>', site: 'Example Docs' })
  })

  it('reads a > inside a quoted value as part of that value', async () => {
    const page = `<title lang=">">The guide</title><meta property="og:site_name" content="A > B"><link href='/i.png?a>b' rel="icon">`
    const { cards, gets } = rig({ [A]: html(page), 'https://docs.example.com/i.png?a%3Eb': image(PNG), 'https://docs.example.com/i.png?a>b': image(PNG) })
    expect(await cards.read(A)).toMatchObject({ s: 'page', title: 'The guide', site: 'A > B', icon: { type: 'image/png' } })
    expect(gets[1]).toMatch(/\/i\.png\?a(?:>|%3E)b$/)
  })

  it.each([
    ['unclosed meta tags', '<meta '],
    ['unclosed link tags', '<link '],
    ['titles that never close', '<title>'],
    ['unclosed quotes in a tag', '<meta a="x>'],
    ['closers inside quoted values', '<meta content="a > b">'],
    ['title closers with no end', '<title></title ']
  ])('reads a full head of %s without holding main for seconds', async (_, unit) => {
    const page = unit.repeat(Math.floor(HEAD_CAP / unit.length))
    const started = performance.now()
    expect(await rig({ [A]: html(page) }).cards.read(A)).toMatchObject({ s: 'page' })
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it.each([
    ['the Content-Type', 'text/html; charset=windows-1251', '<title>\xcf\xf0\xe8\xe2\xe5\xf2</title>'],
    ['a meta charset', 'text/html', '<meta charset="windows-1251"><title>\xcf\xf0\xe8\xe2\xe5\xf2</title>'],
    ['a meta http-equiv', 'text/html', '<meta http-equiv="Content-Type" content="text/html; charset=windows-1251"><title>\xcf\xf0\xe8\xe2\xe5\xf2</title>']
  ])('decodes the charset %s names', async (_, contentType, page) => {
    const bytes = Uint8Array.from(page, char => char.charCodeAt(0))
    expect(await rig({ [A]: { body: bytes, contentType } }).cards.read(A)).toMatchObject({ title: 'Привет' })
  })

  it('reads an unknown charset as UTF-8', async () => {
    expect(await rig({ [A]: html('<title>Grüße</title>', 'text/html; charset=no-such') }).cards.read(A)).toMatchObject({ title: 'Grüße' })
  })

  it('passes over a declared SVG icon to the site favicon', async () => {
    const { cards, gets } = rig({ [A]: html('<title>A</title><link rel="icon" type="image/svg+xml" href="/i.svg">'), 'https://docs.example.com/favicon.ico': image(ICO) })
    expect(await cards.read(A)).toMatchObject({ icon: { type: 'image/x-icon' } })
    expect(gets).toEqual([A, 'https://docs.example.com/favicon.ico'])
  })

  it('answers a page with no icon when its icon is too big, not an image, or missing', async () => {
    const { cards } = rig({
      'https://big.test/': html('<title>Big</title><link rel="icon" href="/i.png">'),
      'https://big.test/i.png': image(new Uint8Array(ICON_CAP + 1).fill(1).map((byte, at) => PNG[at] ?? byte)),
      'https://svg.test/': html('<title>Svg</title>'),
      'https://svg.test/favicon.ico': { body: '<svg xmlns="http://www.w3.org/2000/svg"/>', contentType: 'image/svg+xml' },
      'https://none.test/': html('<title>None</title>')
    })
    for (const url of ['https://big.test/', 'https://svg.test/', 'https://none.test/']) expect(await cards.read(url)).toMatchObject({ s: 'page', icon: null })
  })
})
