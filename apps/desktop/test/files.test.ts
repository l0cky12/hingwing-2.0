import type { Session } from '@highwing/hermes/domain'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { desktopOpener, openablePath } from '../src/main/files'

const edited = (path: string, cwd: string | null) => ({
  cwd,
  history: [{ items: [{ kind: 'tool', status: { s: 'done', diffs: [{ path }] } }] }],
  run: { state: 'idle' }
}) as unknown as Session

describe('openablePath', () => {
  it('normalizes an absolute path that a step named', () => {
    expect(openablePath(edited('/work/./notes.md', null), '/work/./notes.md')).toBe('/work/notes.md')
  })

  it('resolves a relative path against the working folder', () => {
    expect(openablePath(edited('notes.md', '/work'), 'notes.md')).toBe('/work/notes.md')
  })

  it('normalizes a path from a Windows drive, which is no URL', () => {
    expect(openablePath(edited('C:\\work\\.\\notes.md', null), 'C:\\work\\.\\notes.md')).toBe('C:\\work\\notes.md')
    expect(openablePath(edited('C:/work/notes.md', null), 'C:/work/notes.md')).toBe('C:\\work\\notes.md')
    expect(openablePath(edited('\\\\server\\share\\notes.md', null), '\\\\server\\share\\notes.md')).toBe('\\\\server\\share\\notes.md')
  })

  it('resolves a relative path against a Windows working folder, written with either slash', () => {
    expect(openablePath(edited('docs\\notes.md', 'C:\\work'), 'docs\\notes.md')).toBe('C:\\work\\docs\\notes.md')
    expect(openablePath(edited('docs/notes.md', 'C:\\work'), 'docs/notes.md')).toBe('C:\\work\\docs\\notes.md')
  })

  it("reads a path by its machine's rules, which the working folder names, whatever this computer is", () => {
    expect(openablePath(edited('C:\\notes.md', '/work'), 'C:\\notes.md')).toBe('/work/C:\\notes.md')
    expect(openablePath(edited('/srv/notes.md', 'C:\\work'), '/srv/notes.md')).toBe('C:\\srv\\notes.md')
  })

  it("puts a Windows path from a drive's root on the working folder's drive, not the one Highwing runs from", () => {
    expect(openablePath(edited('\\reports\\index.html', 'D:\\work'), '\\reports\\index.html')).toBe('D:\\reports\\index.html')
    expect(openablePath(edited('\\reports\\index.html', '\\\\nas\\team\\work'), '\\reports\\index.html')).toBe('\\\\nas\\team\\reports\\index.html')
    expect(openablePath(edited('\\reports\\index.html', null), '\\reports\\index.html')).toBeNull()
    expect(openablePath(edited('notes.md', '\\work'), 'notes.md'), 'a working folder with no drive names no folder').toBeNull()
    expect(openablePath(edited('\\\\nas', null), '\\\\nas'), 'a server with no share names no file').toBeNull()
    expect(openablePath(edited('\\\\NAS', 'C:\\work'), '\\\\NAS'), 'nor a folder on the working folder\'s drive').toBeNull()
  })

  it('opens a Windows path a step named with the other slash', () => {
    expect(openablePath(edited('C:/work/report.html', null), 'C:\\work\\report.html')).toBe('C:\\work\\report.html')
    expect(openablePath(edited('/srv/report.html', null), '/srv/./report.html'), 'a POSIX path is matched as written').toBeNull()
    expect(openablePath(edited('reports\\summary.html', '/home/rae'), 'reports/summary.html'), 'a backslash is part of a POSIX file name').toBeNull()
  })

  it.each([['no working folder', null], ['a relative working folder', 'work']])('refuses a relative path with %s', (_, cwd) => {
    expect(openablePath(edited('notes.md', cwd), 'notes.md')).toBeNull()
  })

  it('refuses a step that has not finished and a path no step named', () => {
    const running = { cwd: null, history: [], run: { state: 'running', turn: { items: [{ kind: 'tool', status: { s: 'running', note: null } }] } } } as unknown as Session
    expect(openablePath(running, '/work/notes.md')).toBeNull()
    expect(openablePath(edited('/work/notes.md', null), '/work/other.md')).toBeNull()
  })

  it('refuses a url even when a step named it', () => {
    expect(openablePath(edited('file:///work/notes.md', null), 'file:///work/notes.md')).toBeNull()
  })
})

describe('desktopOpener', () => {
  let folder = ''
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'highwing-files-'))
    await writeFile(join(folder, 'notes.md'), '# Notes\n')
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  const shell = (opened = '') => ({
    openPath: vi.fn<(path: string) => Promise<string>>(async () => opened),
    showItemInFolder: vi.fn<(path: string) => void>(),
    openExternal: vi.fn<(url: string) => Promise<void>>(async () => {})
  })

  it('reports a missing file and never calls the desktop', async () => {
    const fake = shell()
    const opener = desktopOpener(fake)
    await expect(opener.open(join(folder, 'gone.md'))).resolves.toEqual({ ok: false, reason: 'missing' })
    await expect(opener.show(join(folder, 'gone.md'))).resolves.toEqual({ ok: false, reason: 'missing' })
    expect(fake.openPath).not.toHaveBeenCalled()
    expect(fake.showItemInFolder).not.toHaveBeenCalled()
  })

  it('opens an existing file once', async () => {
    const fake = shell()
    await expect(desktopOpener(fake).open(join(folder, 'notes.md'))).resolves.toEqual({ ok: true })
    expect(fake.openPath.mock.calls).toEqual([[join(folder, 'notes.md')]])
  })

  it('shows an existing file in its folder', async () => {
    const fake = shell()
    await expect(desktopOpener(fake).show(join(folder, 'notes.md'))).resolves.toEqual({ ok: true })
    expect(fake.showItemInFolder.mock.calls).toEqual([[join(folder, 'notes.md')]])
  })

  it('reports failed when the desktop returns an error', async () => {
    await expect(desktopOpener(shell('No application is registered')).open(join(folder, 'notes.md'))).resolves.toEqual({ ok: false, reason: 'failed' })
  })
})
