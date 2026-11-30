import type { SessionId } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Preview } from '../src/ipc-contract'
import { paneKey, reloadsPane, seenNext, type PaneSeen } from '../src/renderer/chat/page-reload'
import { FRAME_HEIGHT, frameHeightOf, measureOf, NewestPagesContext, Pages } from '../src/renderer/chat/Pages'

describe('the pages a turn made', () => {
  it('draws a card for each page, titled, with its file name, an Open named for it, and a Hide for the page drawn below', () => {
    const html = renderToStaticMarkup(<Pages pages={[{ path: '/w/site/index.html', title: 'Q3 report', version: 't1/0' }, { path: '/w/board.html', title: 'board.html', version: 't1/1' }]} />)
    expect(html).toMatch(new RegExp(
      '<section class="page-card inline" aria-label="Q3 report" data-page-path="/w/site/index.html" data-page-version="t1/0"><div class="page-card-text"><h3>Q3 report</h3><p title="/w/site/index.html">index.html</p></div>' +
      '<div class="page-actions"><button type="button" class="page-toggle" aria-expanded="true" aria-controls="([^"]+)">Hide</button><button type="button" class="page-open" aria-label="Open Q3 report">Open</button></div>' +
      '<div class="page-frame" id="\\1"></div></section>'
    ))
    expect(html).toContain('aria-label="Open board.html"')
  })

  it('draws nothing for a turn that made none', () => {
    expect(renderToStaticMarkup(<Pages pages={[]} />)).toBe('')
  })

  it('points an older card at the newer version below, and leaves the newest card as it was', () => {
    const drawn = (version: string) => renderToStaticMarkup(
      <NewestPagesContext value={new Map([['/w/a.html', 't2/1']])}>
        <Pages pages={[{ path: '/w/a.html', title: 'Report', version }]} />
      </NewestPagesContext>
    )
    const older = drawn('t1/0')
    expect(older).toContain('class="page-card older"')
    expect(older).toMatch(/<button type="button" class="page-newer"><svg aria-hidden="true"[^>]*>.*<\/svg>Newer version below<\/button>/)
    expect(older).toContain('aria-label="Open Report"')
    expect(older).not.toContain('page-frame')
    expect(drawn('t2/1')).not.toContain('Newer version below')
  })
})

describe("the inline page's report", () => {
  it('is taken only in the shape the page script posts, with a finite height', () => {
    expect(measureOf({ highwing: 'inline-page', height: 812.5, atEnd: false })).toEqual({ height: 812.5, atEnd: false })
    for (const data of [null, 'inline-page', { highwing: 'inline-page', height: '812', atEnd: false }, { highwing: 'inline-page', height: Infinity, atEnd: true }, { highwing: 'inline-page', height: NaN, atEnd: true }, { highwing: 'other', height: 10, atEnd: true }, { highwing: 'inline-page', height: 10 }]) {
      expect(measureOf(data), JSON.stringify(data)).toBeNull()
    }
  })

  it('sizes the frame to the page between a floor and a cap, and at the cap before the page reports', () => {
    expect(frameHeightOf(null)).toBe(FRAME_HEIGHT.cap)
    expect(frameHeightOf({ height: 300.2, atEnd: true })).toBe(301)
    expect(frameHeightOf({ height: 12, atEnd: true })).toBe(FRAME_HEIGHT.floor)
    expect(frameHeightOf({ height: 1e9, atEnd: false })).toBe(FRAME_HEIGHT.cap)
  })
})

describe('reloading the open page when its chat writes it again', () => {
  const seen = (version: string | undefined, path = '/w/a.html'): PaneSeen => ({ path, version })

  it('reloads when the same chat names a new version of the page the pane still shows', () => {
    expect(reloadsPane(seen('t1/0'), seen('t2/1'))).toBe(true)
  })

  it('does not reload on first sight, or when the pane closes', () => {
    expect(reloadsPane(null, seen('t2/1'))).toBe(false)
    expect(reloadsPane(seen('t1/0'), null)).toBe(false)
  })

  it('does not reload for the same version', () => {
    expect(reloadsPane(seen('t1/0'), seen('t1/0'))).toBe(false)
  })

  it('does not reload when the pane moved to another page', () => {
    expect(reloadsPane(seen('t1/0'), seen('t2/1', '/w/b.html'))).toBe(false)
  })

  it('reloads a page deleted and then written again, by keeping its last version while it has no card', () => {
    const gone = seenNext(seen('t1/0'), seen(undefined))
    expect(gone).toEqual(seen('t1/0'))
    expect(reloadsPane(gone, seen('t1/0 t1/2'))).toBe(true)
  })

  it('forgets the version once the pane shows another page', () => {
    expect(seenNext(seen('t1/0'), seen(undefined, '/w/b.html'))).toEqual(seen(undefined, '/w/b.html'))
    expect(seenNext(seen('t1/0'), null)).toBeNull()
  })

  it('does not reload when no card in the chat names the page, before or after', () => {
    expect(reloadsPane(seen(undefined), seen('t2/1'))).toBe(false)
    expect(reloadsPane(seen('t1/0'), seen(undefined))).toBe(false)
  })
})

describe('which page the open pane shows', () => {
  const S1 = 's1' as SessionId
  const pane = (path: string, address: string, page: Extract<Preview, { state: 'open' }>['page'] = { session: S1, path }): Preview =>
    ({ state: 'open', layout: 'page', title: 'Report', page, address, file: true, content: { kind: 'page', load: { at: 'shown' } } })
  const newest = new Map([['site/index.html', 't2/1']])

  it('is the path this chat asked for, which Hermes may name relative to its folder', () => {
    expect(paneKey(pane('site/index.html', '/w/site/index.html'), S1, newest)).toBe('site/index.html')
  })

  it('stays the path this chat asked for while no card names it, so a page deleted and written again keeps one key', () => {
    expect(paneKey(pane('site/index.html', '/w/site/index.html'), S1, new Map())).toBe('site/index.html')
  })

  it('is the address when no card names the request', () => {
    expect(paneKey(pane('/w/site/index.html', '/w/site/index.html'), S1, new Map([['/w/site/index.html', 't1/0']]))).toBe('/w/site/index.html')
  })

  it('is nothing for a page another chat asked for, a pane that left its page, or a closed pane', () => {
    expect(paneKey(pane('site/index.html', '/w/site/index.html'), 's2' as SessionId, newest)).toBeNull()
    expect(paneKey(pane('site/index.html', '/w/site/other.html', null), S1, newest)).toBeNull()
    expect(paneKey({ state: 'closed' }, S1, newest)).toBeNull()
    expect(paneKey(undefined, S1, newest)).toBeNull()
  })
})
