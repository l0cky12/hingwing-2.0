import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

const { frameMayLoad, grantsPermission } = await import('../src/main/windows')

const APP = pathToFileURL(join(import.meta.dirname, '../src/renderer/index.html')).href

describe('what a frame inside the window may load', () => {
  it.each(['highwing-inline://0b6c3f1e-1f7a-4c1e-9d2a-3c4b5a6d7e8f/w/report.html', 'about:srcdoc', 'about:blank'])('loads %s', url => {
    expect(frameMayLoad(url)).toBe(true)
  })

  it.each(['https://example.com/', 'http://localhost:5173/', APP, 'file:///etc/passwd', 'highwing-page://file/w/report.html', 'data:text/html,<p>hi', 'javascript:alert(1)', 'not a url'])('refuses %s', url => {
    expect(frameMayLoad(url)).toBe(false)
  })
})

describe('who gets a permission on the window session', () => {
  it("grants the window's own document", () => {
    expect(grantsPermission({ isMainFrame: true })).toBe(true)
  })

  it('refuses a page the thread draws, and any other frame', () => {
    expect(grantsPermission({ isMainFrame: false })).toBe(false)
  })
})
