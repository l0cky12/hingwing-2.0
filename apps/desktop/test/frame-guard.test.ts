import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

const { frameMayLoad, grantsPermission, isPage } = await import('../src/main/windows')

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

describe("which frame is the window's own page", () => {
  const page = pathToFileURL(resolve('/opt/Highwing [beta]/a%41b/out/renderer/index.html'))
  const isApp = isPage(page)
  const chromium = page.href.replaceAll('%5B', '[').replaceAll('%5D', ']')
  const folder = chromium.slice(0, chromium.lastIndexOf('/'))

  it.each([
    chromium,
    `${chromium}?chat=s1&bot=b2`,
    `${chromium}#top`,
    page.href
  ])('knows the page in a folder named with brackets and a percent sign: %s', url => {
    expect(isApp(url)).toBe(true)
  })

  it.each([
    `${folder.replace('a%2541b', 'aAb')}/index.html`,
    `${folder.replace('a%2541b', 'a%41b')}/index.html`,
    `${folder}/other.html`,
    `${chromium}%3Fchat=s1`,
    `${chromium}/`,
    chromium.replace('file:///', 'file://elsewhere/'),
    chromium.replace('file:', 'https:'),
    'highwing-inline://0b6c3f1e-1f7a-4c1e-9d2a-3c4b5a6d7e8f/index.html',
    'about:blank',
    'not a url'
  ])('refuses %s', url => {
    expect(isApp(url)).toBe(false)
  })

  it('knows the dev server page by its address, whatever its query', () => {
    const isDev = isPage(new URL('http://localhost:5173'))
    expect(isDev('http://localhost:5173/?chat=s1#top')).toBe(true)
    expect(['http://localhost:5174/', 'http://localhost:5173/other', 'https://localhost:5173/', chromium].filter(isDev)).toEqual([])
  })
})
