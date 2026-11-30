import { join } from 'node:path'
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
  const isApp = isPage(pathToFileURL('/opt/Highwing [beta]/a%41b/out/renderer/index.html'))
  const folder = 'file:///opt/Highwing%20[beta]/a%2541b/out/renderer'

  it.each([
    `${folder}/index.html`,
    `${folder}/index.html?chat=s1&bot=b2`,
    `${folder}/index.html#top`,
    'file:///opt/Highwing%20%5Bbeta%5D/a%2541b/out/renderer/index.html'
  ])('knows the page in a folder named with brackets and a percent sign: %s', url => {
    expect(isApp(url)).toBe(true)
  })

  it.each([
    'file:///opt/Highwing%20[beta]/aAb/out/renderer/index.html',
    'file:///opt/Highwing%20[beta]/a%41b/out/renderer/index.html',
    `${folder}/other.html`,
    `${folder}/index.html%3Fchat=s1`,
    `${folder}/index.html/`,
    'file://elsewhere/opt/Highwing%20[beta]/a%2541b/out/renderer/index.html',
    'https://example.com/opt/Highwing%20[beta]/a%2541b/out/renderer/index.html',
    'highwing-inline://0b6c3f1e-1f7a-4c1e-9d2a-3c4b5a6d7e8f/index.html',
    'about:blank',
    'not a url'
  ])('refuses %s', url => {
    expect(isApp(url)).toBe(false)
  })

  it('knows the dev server page by its address, whatever its query', () => {
    const isDev = isPage(new URL('http://localhost:5173'))
    expect(isDev('http://localhost:5173/?chat=s1#top')).toBe(true)
    expect(['http://localhost:5174/', 'http://localhost:5173/other', 'https://localhost:5173/', `${folder}/index.html`].filter(isDev)).toEqual([])
  })
})
