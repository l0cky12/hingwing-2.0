import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RemoteRead } from '@highwing/hermes'
import type { Session, SshHost } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import { sharedTempDir } from '../../../scripts/temp-dir'
import { inlinePages, KEPT_PAGES, READS_PER_HOST, type InlinePageDeps } from '../src/main/inline-page'
import { stepsOf, type Reach } from '../src/main/preview-page'

// The long name of a Windows temp folder, which is what the page scheme serves from.
const home = realpathSync.native(sharedTempDir('inline-home-'))
const site = join(home, 'work/site')
const page = join(site, 'report.html')
const PAGE_HTML = '<!doctype html><title>Q3</title><link rel="stylesheet" href="style.css"><h1>Q3</h1>'
mkdirSync(join(site, '.git'), { recursive: true })
writeFileSync(page, PAGE_HTML)
writeFileSync(join(site, 'style.css'), 'h1 { color: teal }')
writeFileSync(join(site, 'detail.html'), '<h1>Detail</h1>')
writeFileSync(join(site, '.env'), 'TOKEN=secret')
writeFileSync(join(home, 'work/secret.txt'), 'secret')
writeFileSync(join(site, 'notes.md'), '# notes')
const LATIN = join(site, 'latin.html')
const LATIN_BYTES = Buffer.from('<meta charset="windows-1252"><p>Caf\xe9</p>', 'latin1')
writeFileSync(LATIN, LATIN_BYTES)

const wrote = (...paths: string[]) => stepsOf({
  cwd: site,
  history: [{ items: paths.map(path => ({ kind: 'tool', status: { s: 'done', diffs: [{ path }] } })) }],
  run: { state: 'idle' }
} as unknown as Session)

const LOCAL: Reach = { local: true, machine: 'this computer', host: null }
const OVER_SSH: Reach = { local: false, machine: 'hermes-host', host: 'hermes-host' as SshHost }
const REFUSED = { ok: false, reason: "Highwing couldn't show this page." }

const pages = (reach: Reach = LOCAL, read: RemoteRead = { ok: false, why: 'missing' }) => {
  const deps: InlinePageDeps = {
    home, reach: () => reach,
    readRemote: async () => read,
    fetchFile: async url => new Response(readFileSync(fileURLToPath(url)), { headers: { 'content-type': url.endsWith('.css') ? 'text/css' : 'text/html' } })
  }
  return inlinePages(deps)
}

const urlOf = async (outcome: Promise<{ ok: boolean; url?: string }>) => {
  const answered = await outcome
  if (!answered.ok || answered.url === undefined) throw new Error('the page was refused')
  return answered.url
}

describe('a page drawn in the thread', () => {
  it('refuses a path no step named, a web URL and a file that is not a page', async () => {
    const inline = pages()
    await expect(inline.ask(wrote(page), join(site, 'other.html'))).resolves.toEqual(REFUSED)
    await expect(inline.ask(wrote(page), 'https://example.com/report.html')).resolves.toEqual(REFUSED)
    await expect(inline.ask(wrote(join(site, 'notes.md')), join(site, 'notes.md'))).resolves.toEqual(REFUSED)
  })

  it('says so when the page a step wrote is gone', async () => {
    await expect(pages().ask(wrote(join(site, 'gone.html')), join(site, 'gone.html'))).resolves.toEqual({ ok: false, reason: "This file isn't there any more." })
  })

  it('sizes a page the frame follows a link to in the folder, and leaves its other files as they are', async () => {
    const inline = pages()
    const url = await urlOf(inline.ask(wrote(page), page))
    expect(await (await inline.handle(new Request(new URL('detail.html', url)))).text()).toMatch(/^<h1>Detail<\/h1><script>/)
    expect(await (await inline.handle(new Request(new URL('style.css', url)))).text()).toBe('h1 { color: teal }')
  })

  it("keeps the page's own bytes, so the charset it declares still holds", async () => {
    const inline = pages()
    const body = Buffer.from(await (await inline.handle(new Request(await urlOf(inline.ask(wrote(LATIN), LATIN))))).arrayBuffer())
    expect(body.subarray(0, LATIN_BYTES.length).equals(LATIN_BYTES)).toBe(true)
  })

  it('serves the page as HTML with the sizing script after it', async () => {
    const inline = pages()
    const url = await urlOf(inline.ask(wrote(page), page))
    expect(url).toMatch(/^highwing-inline:\/\/[0-9a-f-]{36}\//)
    const answer = await inline.handle(new Request(url))
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-type')).toBe('text/html')
    const body = await answer.text()
    expect(body.startsWith(PAGE_HTML)).toBe(true)
    expect(body.slice(PAGE_HTML.length)).toMatch(/^<script>.*highwing: 'inline-page'.*<\/script>$/s)
  })

  it('serves a file beside the page by its relative link, as it is', async () => {
    const inline = pages()
    const url = await urlOf(inline.ask(wrote(page), page))
    const answer = await inline.handle(new Request(new URL('style.css', url)))
    expect(await answer.text()).toBe('h1 { color: teal }')
  })

  it('refuses a dot file, a file outside the folder and a token it never gave', async () => {
    const inline = pages()
    const url = await urlOf(inline.ask(wrote(page), page))
    for (const asked of [new URL('.env', url), new URL('.git/config', url), new URL('../secret.txt', url), url.replace(/\/\/[0-9a-f-]{36}/, '//00000000-0000-4000-8000-000000000000')]) {
      expect((await inline.handle(new Request(asked))).status, String(asked)).toBe(404)
    }
  })

  it('serves a page on the ssh machine Hermes runs on once read, and nothing beside it', async () => {
    const inline = pages(OVER_SSH, { ok: true, text: '<h1>far</h1>' })
    const url = await urlOf(inline.ask(wrote(page), page))
    const body = await (await inline.handle(new Request(url))).text()
    expect(body).toMatch(/^<h1>far<\/h1><script>/)
    expect((await inline.handle(new Request(new URL('style.css', url)))).status).toBe(404)
  })

  it.each([
    ['a POSIX machine', '/home/rae/my site/report.html'],
    ['a Windows machine', 'C:\\Users\\rae\\my site\\report.html']
  ])("serves a page of %s by that machine's path, whatever this computer is", async (_, far) => {
    const inline = pages(OVER_SSH, { ok: true, text: '<h1>far</h1>' })
    const named = stepsOf({ cwd: null, history: [{ items: [{ kind: 'tool', status: { s: 'done', diffs: [{ path: far }] } }] }], run: { state: 'idle' } } as unknown as Session)
    const url = await urlOf(inline.ask(named, far))
    expect(await (await inline.handle(new Request(url))).text()).toMatch(/^<h1>far<\/h1><script>/)
    expect((await inline.handle(new Request(new URL('other.html', url)))).status).toBe(404)
  })

  it('reads at most a few pages at once from one ssh machine, and every page in the end', async () => {
    let now = 0
    let most = 0
    const inline = inlinePages({
      home, reach: () => OVER_SSH, fetchFile: async () => new Response(null),
      readRemote: async () => {
        most = Math.max(most, ++now)
        await new Promise(resolve => setTimeout(resolve, 5))
        now--
        return { ok: true, text: '<h1>far</h1>' }
      }
    })
    const asked = await Promise.all(Array.from({ length: 16 }, () => inline.ask(wrote(page), page)))
    expect(most).toBe(READS_PER_HOST)
    expect(asked.every(outcome => outcome.ok)).toBe(true)
  })

  it("says why a far page didn't come", async () => {
    await expect(pages(OVER_SSH, { ok: false, why: 'unreachable' }).ask(wrote(page), page)).resolves.toEqual({ ok: false, reason: "Highwing couldn't reach hermes-host to read this page." })
  })

  it('keeps the newest versions loadable and lets the oldest go', async () => {
    const inline = pages()
    const urls = await Promise.all(Array.from({ length: KEPT_PAGES.folder + 1 }, () => urlOf(inline.ask(wrote(page), page))))
    expect((await inline.handle(new Request(urls[0]!))).status).toBe(404)
    expect((await inline.handle(new Request(urls[1]!))).status).toBe(200)
    expect((await inline.handle(new Request(urls.at(-1)!))).status).toBe(200)
  })
})
