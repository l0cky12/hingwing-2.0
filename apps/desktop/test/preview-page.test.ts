import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerId, Session, SessionId, SshHost, Target } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import type { PaneLayout, Setup } from '../src/ipc-contract'
import { sharedTempDir } from '../../../scripts/temp-dir'
import { failureOf, nextPane, pageFor, pageInView, pageUrlOf, pathOfPageUrl, previewOf, reachable, reachOf, servedPath, stepsOf, type Pane, type PaneEvent, type Source } from '../src/main/preview-page'

const SITE = '/tmp/hermes-proto-work/site/index.html'
const wrote = (path: string) => ({
  cwd: '/tmp/hermes-proto-work',
  history: [{ items: [{ kind: 'tool', status: { s: 'done', diffs: [{ path }] } }] }],
  run: { state: 'idle' }
}) as unknown as Session

const local = { local: true, machine: 'this computer', host: null }
const remote = { local: false, machine: 'hermes-host', host: null }
const overSsh = { ...remote, host: 'hermes-host' as SshHost }
const steps = stepsOf(wrote(SITE))

describe('pageFor', () => {
  it.each(['http://localhost:5173/', 'https://example.com/docs?page=2', 'http://127.0.0.1:8000/'])('loads the web page %s from a local Hermes', url => {
    expect(pageFor(url, undefined, local)).toEqual({ address: url, page: { kind: 'web', url } })
  })

  it.each(['http://localhost:5173/', 'http://127.0.0.1:8000/', 'http://[::1]:3000/', 'http://0.0.0.0:4000/', 'http://app.localhost/'])(
    "says a remote Hermes's loopback page %s is out of reach",
    url => {
      expect(pageFor(url, undefined, remote)).toEqual({ address: url, failed: "This page runs on hermes-host. Highwing can't reach that machine's localhost." })
    }
  )

  it('loads a page on another host from a remote Hermes', () => {
    expect(pageFor('https://example.com/', undefined, remote)).toEqual({ address: 'https://example.com/', page: { kind: 'web', url: 'https://example.com/' } })
  })

  it('loads a file a finished step named, as a path or a file url, from a local Hermes', () => {
    expect(pageFor(SITE, steps, local)).toEqual({ address: SITE, page: { kind: 'file', path: SITE } })
    expect(pageFor(`file://${SITE}`, steps, local)).toEqual({ address: SITE, page: { kind: 'file', path: SITE } })
    expect(pageFor('site/index.html', stepsOf(wrote('site/index.html')), local)).toEqual({ address: SITE, page: { kind: 'file', path: SITE } })
  })

  const WINDOWS_SITE = 'C:\\work\\site\\index.html'
  const onWindows = (path: string) => stepsOf({ ...wrote(path), cwd: 'C:\\work' })

  it('loads a file from a Windows drive, which is no URL, over ssh from a Hermes on Windows', () => {
    const loaded = { address: WINDOWS_SITE, page: { kind: 'ssh', host: 'hermes-host', path: WINDOWS_SITE } }
    expect(pageFor(WINDOWS_SITE, onWindows(WINDOWS_SITE), overSsh)).toEqual(loaded)
    expect(pageFor('site/index.html', onWindows('site/index.html'), overSsh)).toEqual(loaded)
    expect(pageFor('file:///C:/work/site/index.html', onWindows(WINDOWS_SITE), overSsh)).toEqual(loaded)
    expect(pageFor('C:\\work\\other.html', onWindows(WINDOWS_SITE), overSsh)).toBeNull()
  })

  it.runIf(process.platform === 'win32')('loads a file from a drive of this computer from a local Hermes', () => {
    expect(pageFor(WINDOWS_SITE, onWindows(WINDOWS_SITE), local)).toEqual({ address: WINDOWS_SITE, page: { kind: 'file', path: WINDOWS_SITE } })
  })

  // On Windows such a path is one of this computer's.
  it.skipIf(process.platform === 'win32')('refuses a Windows path from a local Hermes, which names no file of this computer', () => {
    expect(pageFor(WINDOWS_SITE, onWindows(WINDOWS_SITE), local)).toBeNull()
  })

  it("says a remote Hermes's file is on that machine", () => {
    expect(pageFor(SITE, steps, remote)).toEqual({ address: SITE, failed: 'This file is on hermes-host.' })
  })

  it('reads an HTML page a finished step named over ssh, and only a page', () => {
    expect(pageFor(SITE, steps, overSsh)).toEqual({ address: SITE, page: { kind: 'ssh', host: 'hermes-host', path: SITE } })
    const csv = '/tmp/hermes-proto-work/report.csv'
    expect(pageFor(csv, stepsOf(wrote(csv)), overSsh)).toEqual({ address: csv, failed: 'This file is on hermes-host.' })
    expect(pageFor('/etc/passwd.html', steps, overSsh)).toBeNull()
  })

  it.each([
    ['a path no step named', '/etc/passwd'],
    ['a file url no step named', 'file:///etc/passwd'],
    ['a file url on another host', `file://server${SITE}`],
    ['a script', 'javascript:alert(1)'],
    ['a mail link', 'mailto:someone@example.com'],
    ['inline data', 'data:text/html,<h1>hi</h1>'],
    ['a bare host', 'localhost:5173']
  ])('refuses %s', (_, request) => {
    expect(pageFor(request, steps, local)).toBeNull()
  })

  it('refuses a path when nothing vouches for it', () => {
    expect(pageFor(SITE, undefined, local)).toBeNull()
  })

  it('refuses a CSV or a PDF no finished step named, so main reads nothing of it', () => {
    expect(pageFor('/tmp/hermes-proto-work/site/report.csv', steps, local)).toBeNull()
    expect(pageFor('file:///tmp/hermes-proto-work/report.pdf', steps, local)).toBeNull()
  })

  it("shows a file a bot's Library vouches for, and says how to get one from a remote Hermes", () => {
    const notes = '/home/rae/notes.md'
    const library: Source = { named: path => (path === notes ? notes : null), elsewhere: 'Save it to open it on this computer.', session: 'local-0301' as SessionId }
    expect(pageFor(notes, library, local)).toEqual({ address: notes, page: { kind: 'file', path: notes } })
    expect(pageFor(notes, library, overSsh)).toEqual({ address: notes, failed: 'This file is on hermes-host. Save it to open it on this computer.' })
    expect(pageFor('/home/rae/other.md', library, local)).toBeNull()
  })
})

describe('reachOf', () => {
  it('reads a fixture run and a local connection as this computer, and a remote one as its machine', () => {
    const live = (target: Target): Setup => ({ at: 'chat', live: { server: 'server-1' as ServerId, target, epoch: 1 } })
    expect(reachOf({ at: 'pinned' })).toEqual({ local: true, machine: 'this computer', host: null })
    expect(reachOf(live({ kind: 'local' }))).toMatchObject({ local: true, machine: 'this computer', host: null })
    expect(reachOf(live({ kind: 'remote', host: 'hermes-host.example-tailnet.ts.net' as SshHost })))
      .toMatchObject({ local: false, machine: 'hermes-host', host: 'hermes-host.example-tailnet.ts.net' })
    expect(reachOf(live({ kind: 'ssh', host: 'ada@192.168.1.20' as SshHost })))
      .toMatchObject({ local: false, machine: '192.168.1.20', host: 'ada@192.168.1.20' })
  })
})

describe('failureOf', () => {
  it('names the host it could not find or reach, and passes on any other error as Chromium words it', () => {
    expect(failureOf(-105, 'ERR_NAME_NOT_RESOLVED', 'http://unreachable.invalid/')).toBe("Highwing couldn't find unreachable.invalid.")
    expect(failureOf(-102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:5173/')).toBe('Nothing answered at 127.0.0.1:5173.')
    expect(failureOf(-201, 'ERR_CERT_DATE_INVALID', 'https://expired.example/')).toBe("This page didn't load (ERR_CERT_DATE_INVALID).")
  })
})

describe('the pane', () => {
  const run = (...events: PaneEvent[]) => events.reduce<Pane | null>(nextPane, null)
  const show = (label: string | null = null, address = 'http://localhost:5173/', file: string | null = null, layout: PaneLayout = 'beside'): PaneEvent =>
    ({ on: 'show', layout, session: null, asked: address, address, file, label, load: { at: 'loading' } })

  it("is titled by Hermes's label, else by the page's own title, else by its address", () => {
    expect(previewOf(run(show('demo'), { on: 'titled', title: 'Vite App' }))).toMatchObject({ state: 'open', title: 'demo' })
    expect(previewOf(run(show(), { on: 'titled', title: 'Vite App' }))).toMatchObject({ title: 'Vite App' })
    expect(previewOf(run(show(), { on: 'titled', title: '  ' }))).toMatchObject({ title: 'http://localhost:5173/' })
  })

  it('draws the page once it has loaded, and keeps it in view while it reloads', () => {
    const loading = run(show())
    expect(previewOf(loading)).toEqual({ state: 'open', layout: 'beside', title: 'http://localhost:5173/', page: null, address: 'http://localhost:5173/', file: false, content: { kind: 'page', load: { at: 'loading' } } })
    expect(pageInView(loading)).toBe(false)
    const shown = nextPane(loading, { on: 'loaded' })
    expect(previewOf(shown)).toMatchObject({ content: { load: { at: 'shown' } } })
    expect(pageInView(nextPane(shown, { on: 'loading' }))).toBe(true)
  })

  it('gives a failed page its reason in place of the page, until the next load starts', () => {
    const failed = run(show(), { on: 'loaded' }, { on: 'failed', reason: 'This page stopped working. Reload to try again.' }, { on: 'loaded' })
    expect(previewOf(failed)).toMatchObject({ content: { load: { at: 'failed', reason: 'This page stopped working. Reload to try again.' } } })
    expect(pageInView(failed)).toBe(false)
    expect(previewOf(run(show(), { on: 'failed', reason: 'x' }, { on: 'loading' }, { on: 'loaded' }))).toMatchObject({ content: { load: { at: 'shown' } } })
  })

  it('fills the window with a page the bot made until another page is shown', () => {
    const page = run(show(null, SITE, SITE, 'page'), { on: 'loaded' }, { on: 'titled', title: 'Demo page' })
    expect(previewOf(page)).toMatchObject({ layout: 'page', title: 'Demo page' })
    expect(previewOf(nextPane(page, show()))).toMatchObject({ layout: 'beside' })
  })

  it('follows the page to where it navigated, and keeps what was asked for', () => {
    const moved = run(show(), { on: 'navigated', address: 'http://localhost:5173/about' })
    expect(moved).toMatchObject({ asked: 'http://localhost:5173/', address: 'http://localhost:5173/about' })
    expect(previewOf(moved)).toMatchObject({ address: 'http://localhost:5173/about' })
  })

  it('names the chat that asked for a page and its path while the view is on it, through a reload, and not after it leaves', () => {
    const asked = { ...show(null, SITE, SITE, 'page'), session: 's1' as SessionId, asked: 'site/index.html' }
    const shown = run(asked, { on: 'loaded' }, { on: 'navigated', address: SITE })
    expect(previewOf(shown)).toMatchObject({ page: { session: 's1', path: 'site/index.html' }, address: SITE })
    expect(previewOf(nextPane(shown, { on: 'navigated', address: '/w/site/other.html' }))).toMatchObject({ page: null })
    expect(previewOf(run(show(null, SITE, SITE, 'page')))).toMatchObject({ page: null })
  })

  it('shows a CSV file as its table, titled by its name, and offers to open it', () => {
    const table = { header: ['name', 'total'], rows: [['Alice', '120']], total: 1 }
    const report = '/tmp/hermes-proto-work/report.csv'
    expect(previewOf(run(show(null, report, report), { on: 'tabled', table })))
      .toEqual({ state: 'open', layout: 'beside', title: 'report.csv', page: null, address: report, file: true, content: { kind: 'table', table } })
    expect(previewOf(run(show('Q3 report', report, report), { on: 'tabled', table }))).toMatchObject({ title: 'Q3 report' })
  })

  it('offers to open a file with its reason when it fails, and nothing for a web page', () => {
    expect(previewOf(run(show(null, '/w/fake.pdf', '/w/fake.pdf'), { on: 'failed', reason: "This isn't a PDF." })))
      .toMatchObject({ title: 'fake.pdf', file: true, content: { kind: 'page', load: { at: 'failed', reason: "This isn't a PDF." } } })
    expect(previewOf(run(show()))).toMatchObject({ file: false })
  })

  it('starts a new page without the last one\'s table', () => {
    const table = { header: ['n'], rows: [], total: 0 }
    expect(previewOf(run(show(null, '/w/a.csv', '/w/a.csv'), { on: 'tabled', table }, show()))).toMatchObject({ content: { kind: 'page', load: { at: 'loading' } } })
  })

  it('closes, and stays closed whatever a closing page still reports', () => {
    expect(previewOf(run(show(), { on: 'close' }, { on: 'loaded' }, { on: 'titled', title: 'late' }))).toEqual({ state: 'closed' })
  })

  it('starts a new page with nothing of the last one', () => {
    expect(previewOf(run(show('demo'), { on: 'loaded' }, show(null, 'https://example.com/'))))
      .toEqual({ state: 'open', layout: 'beside', title: 'https://example.com/', page: null, address: 'https://example.com/', file: false, content: { kind: 'page', load: { at: 'loading' } } })
  })
})

describe('a file page', () => {
  const HOME = '/home/someone'
  const PAGE = '/home/someone/work/site/index.html'

  it('loads from the page scheme and reads back as the same path', () => {
    expect(pageUrlOf('/tmp/my site/index.html')).toBe('highwing-page://file/tmp/my%20site/index.html')
    expect(pathOfPageUrl(pageUrlOf('/tmp/my site/index.html'))).toBe('/tmp/my site/index.html')
    expect(pathOfPageUrl('file:///tmp/site/index.html')).toBeNull()
  })

  it('reads a POSIX folder named like a drive back as that POSIX path', () => {
    expect(pathOfPageUrl(pageUrlOf('/c:/site/index.html'))).toBe('/c:/site/index.html')
  })

  it('does the same for a path from a Windows drive, on any computer', () => {
    expect(pageUrlOf('C:\\Users\\rae\\my site\\index.html')).toBe('highwing-page://file/C:/Users/rae/my%20site/index.html')
    expect(pathOfPageUrl(pageUrlOf('C:\\Users\\rae\\my site\\index.html'))).toBe('C:\\Users\\rae\\my site\\index.html')
  })

  it('keeps the server of a path on a Windows share', () => {
    expect(pageUrlOf('\\\\nas\\team\\my site\\index.html')).toBe('highwing-page://file//nas/team/my%20site/index.html')
    expect(pathOfPageUrl(pageUrlOf('\\\\nas\\team\\my site\\index.html'))).toBe('\\\\nas\\team\\my site\\index.html')
    expect(pathOfPageUrl(pageUrlOf('\\\\NAS\\Team\\Index.html')), 'the server name keeps its case').toBe('\\\\NAS\\Team\\Index.html')
  })

  it.each(['/home/someone/work/site/index.html', '/home/someone/work/site/style.css', '/home/someone/work/site/img/logo.png'])('reaches %s', path => {
    expect(reachable(PAGE, path, HOME)).toBe(true)
  })

  it.each(['/home/someone/.ssh/id_ed25519', '/etc/passwd', '/home/someone/work/notes.md', '/home/someone/work/site/.env', '/home/someone/work/site/.git/config'])(
    'never reaches %s',
    path => expect(reachable(PAGE, path, HOME)).toBe(false)
  )

  it('reaches only itself from the home folder or above it', () => {
    expect(reachable('/home/someone/report.html', '/home/someone/report.html', HOME)).toBe(true)
    expect(reachable('/home/someone/report.html', '/home/someone/work/site/style.css', HOME)).toBe(false)
    expect(reachable('/home/index.html', '/home/someone/work/a.css', HOME)).toBe(false)
  })
})

describe('the page scheme', () => {
  const home = realpathSync.native(sharedTempDir('preview-home-'))
  const site = join(home, 'work/site')
  mkdirSync(site, { recursive: true })
  const page = join(site, 'index.html')
  writeFileSync(page, '<h1>page</h1>')
  writeFileSync(join(site, 'style.css'), 'h1 {}')
  writeFileSync(join(home, 'secret.txt'), 'secret')
  symlinkSync(join(home, 'secret.txt'), join(site, 'notes.txt'))
  symlinkSync(join(site, 'style.css'), join(site, 'theme.css'))

  it('serves the page and a file beside it', async () => {
    expect(await servedPath(page, page, home)).toBe(page)
    expect(await servedPath(page, join(site, 'style.css'), home)).toBe(join(site, 'style.css'))
  })

  it('serves a link inside the folder only where it really points inside the folder', async () => {
    expect(await servedPath(page, join(site, 'theme.css'), home)).toBe(join(site, 'style.css'))
    expect(await servedPath(page, join(site, 'notes.txt'), home)).toBeNull()
  })

  it('serves nothing that is not there', async () => {
    expect(await servedPath(page, join(site, 'gone.css'), home)).toBeNull()
  })
})
