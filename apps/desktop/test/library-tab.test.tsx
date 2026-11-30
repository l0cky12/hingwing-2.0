import type { LibraryItem, LibraryItemId, LibraryRead, SessionId } from '@highwing/hermes/domain'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NO_LIBRARY_MARKS, type LibraryMarks } from '../src/ipc-contract'
import { LibraryList } from '../src/renderer/bots/Library'
import { afterStep, libraryViewOf, SHOW_PAGE_SIZE, type LibraryPages, type LibraryView } from '../src/renderer/bots/library-view'

const CLOCK = { now: Date.UTC(2026, 10, 24, 15, 0), timeZone: 'UTC' }
const CHAT = { sessionId: 'local-0301' as SessionId, title: 'Weekly report' }
const NOTES: LibraryItem = { id: 'hermes:/home/rae/notes.md' as LibraryItemId, kind: 'file', name: 'notes.md', at: Date.UTC(2026, 10, 24, 14, 5), chat: CHAT, where: { on: 'hermes', path: '/home/rae/notes.md' } }
const CHART: LibraryItem = { id: 'hermes:/home/rae/chart.svg' as LibraryItemId, kind: 'image', name: 'chart.svg', at: Date.UTC(2026, 10, 23, 9, 12), chat: CHAT, where: { on: 'hermes', path: '/home/rae/chart.svg' } }
const REPORT: LibraryItem = { id: 'hermes:/home/rae/report.html' as LibraryItemId, kind: 'page', name: 'report.html', at: Date.UTC(2026, 10, 18, 0, 0), chat: CHAT, where: { on: 'hermes', path: '/home/rae/report.html' } }
const SALES: LibraryItem = { id: 'web:https://example.com/sales.png' as LibraryItemId, kind: 'image', name: 'Sales by week', at: Date.UTC(2026, 10, 17, 23, 59), chat: CHAT, where: { on: 'web', url: 'https://example.com/sales.png' } }
const DOCS: LibraryItem = { id: 'web:https://example.com/docs' as LibraryItemId, kind: 'link', name: 'the docs', at: null, chat: CHAT, where: { on: 'web', url: 'https://example.com/docs' } }
const NONE = { busy: null, onOpen: () => {}, onSave: () => {}, onPin: () => {}, onShelf: () => {}, onMore: () => {}, onOlder: () => {} }

const pages = (read: Partial<LibraryRead> = {}): { ok: true; value: LibraryPages } =>
  ({ ok: true, value: afterStep(null, 0, { items: [NOTES, CHART, REPORT, SALES, DOCS], chats: 10, reach: 'more', unread: 0, ...read }) })
const viewOf = (read: Partial<LibraryRead> = {}, marks: LibraryMarks = NO_LIBRARY_MARKS, shown = SHOW_PAGE_SIZE) => libraryViewOf(pages(read), marks, 'Rae', CLOCK, shown)
const read = (view: LibraryView) => {
  if (view.state !== 'read') throw new Error(`the view is ${view.state}`)
  return view
}
const grouped = (view: LibraryView) => read(view).groups.map(({ label, rows }) => [label, rows.map(row => row.name)])

describe('the Library tab', () => {
  it('groups the items under Today, This week and Earlier, each by name with its type, when its chat made it, and its controls', () => {
    const html = renderToStaticMarkup(<LibraryList view={viewOf()} {...NONE} />)
    const groups = [...html.matchAll(/<section class="library-group"><h3 class="library-heading">([^<]*)<\/h3><ul class="library" aria-label="([^"]*)">(.*?)<\/ul><\/section>/g)]
    expect(groups.map(([, heading, label]) => [heading, label])).toEqual([['Today', 'Today'], ['This week', 'This week'], ['Earlier', 'Earlier']])
    const rows = [...html.matchAll(/<li class="library-item" aria-busy="false"><button type="button" class="library-name">([^<]*)<\/button><span class="library-about">([^<]*)<\/span>(.*?)<\/li>/g)]
    expect(rows.map(([, name, about, controls]) => [name, about, [...controls!.matchAll(/aria-label="([^"]*)"/g)].map(([, label]) => label)])).toEqual([
      ['notes.md', 'File · Today 14:05', ['Save notes.md…', 'More for notes.md']],
      ['chart.svg', 'Image · Yesterday 09:12', ['Save chart.svg…', 'More for chart.svg']],
      ['report.html', 'Page · Wed 18 Nov 00:00', ['Save report.html…', 'More for report.html']],
      ['Sales by week', 'Image · Tue 17 Nov 23:59', ['More for Sales by week']],
      ['the docs', 'Link', ['More for the docs']]
    ])
    expect(grouped(viewOf()), 'six days back is this week, seven is earlier, and no time is earlier').toEqual([
      ['Today', ['notes.md']], ['This week', ['chart.svg', 'report.html']], ['Earlier', ['Sales by week', 'the docs']]
    ])
  })

  it('counts each chip, presses the chosen one, and shows only its items', () => {
    const html = renderToStaticMarkup(<LibraryList view={viewOf({}, { shelf: 'media', pins: [] })} {...NONE} />)
    const chips = [...html.matchAll(/<button type="button" aria-pressed="(true|false)">([^<]*) <span class="hub-count">(\d+)<\/span><\/button>/g)]
    expect(chips.map(([, pressed, label, count]) => [label, count, pressed])).toEqual([
      ['All', '5', 'false'], ['Pages', '1', 'false'], ['Media', '2', 'true'], ['Links', '1', 'false'], ['Files', '1', 'false']
    ])
    expect(html).toContain('<div class="hub-chips library-chips" role="group" aria-label="Show">')
    expect(grouped(viewOf({}, { shelf: 'media', pins: [] }))).toEqual([['This week', ['chart.svg']], ['Earlier', ['Sales by week']]])
    expect(grouped(viewOf({}, { shelf: 'pages', pins: [] }))).toEqual([['This week', ['report.html']]])
    expect(grouped(viewOf({}, { shelf: 'links', pins: [] }))).toEqual([['Earlier', ['the docs']]])
    expect(grouped(viewOf({}, { shelf: 'files', pins: [] }))).toEqual([['Today', ['notes.md']]])
  })

  it('names the chosen chip when nothing is under it, and keeps the chips to choose another', () => {
    const view = viewOf({ items: [NOTES] }, { shelf: 'links', pins: [] })
    expect(read(view)).toMatchObject({ groups: [], empty: "Nothing in Links. Rae's chats haven't made a link yet.", older: true })
    const html = renderToStaticMarkup(<LibraryList view={view} {...NONE} />)
    expect(html).toContain('aria-pressed="true">Links <span class="hub-count">0</span>')
    expect(html).toContain('<p class="library-note">Nothing in Links. Rae&#x27;s chats haven&#x27;t made a link yet.</p>')
    expect(read(viewOf({ items: [NOTES] }, { shelf: 'pages', pins: [] })).empty).toBe("Nothing in Pages. Rae's chats haven't made a page yet.")
    expect(read(viewOf({ items: [NOTES] }, { shelf: 'media', pins: [] })).empty).toBe("Nothing in Media. Rae's chats haven't made an image yet.")
    expect(read(viewOf({ items: [CHART] }, { shelf: 'files', pins: [] })).empty).toBe("Nothing in Files. Rae's chats haven't made a file yet.")
  })

  it('puts pinned items in a group of their own at the top, newest pin first, each from its newest mention', () => {
    const OLD_PAGE: LibraryItem = { ...REPORT, id: 'hermes:/home/rae/old.html' as LibraryItemId, name: 'old.html', at: 1000 }
    const pinnedChart = { ...CHART, name: 'chart (as pinned).svg', at: 1000 }
    const view = viewOf({}, { shelf: 'all', pins: [OLD_PAGE, pinnedChart] })
    expect(grouped(view), 'a pin no read reached yet shows as it was pinned').toEqual([
      ['Pinned', ['old.html', 'chart.svg']], ['Today', ['notes.md']], ['This week', ['report.html']], ['Earlier', ['Sales by week', 'the docs']]
    ])
    expect(read(view).groups[0]!.rows.every(row => row.pinned)).toBe(true)
    expect(read(view).chips.map(chip => chip.count)).toEqual([6, 2, 2, 1, 1])
    expect(grouped(viewOf({}, { shelf: 'media', pins: [OLD_PAGE, CHART] })), 'a chip filters the pins too').toEqual([['Pinned', ['chart.svg']], ['Earlier', ['Sales by week']]])
    const pinnedPhoto: LibraryItem = { ...SALES, name: 'Sales (as pinned)' }
    const olderLink: LibraryItem = { ...SALES, kind: 'link', name: 'an older link to it', at: 1000, where: { on: 'web', url: 'https://example.com/sales.png' } }
    expect(grouped(viewOf({ items: [olderLink] }, { shelf: 'media', pins: [pinnedPhoto] })), 'an older mention leaves the pin as it was').toEqual([['Pinned', ['Sales (as pinned)']]])
    const html = renderToStaticMarkup(<LibraryList view={view} {...NONE} />)
    expect(html.indexOf('<h3 class="library-heading">Pinned</h3>')).toBeLessThan(html.indexOf('<h3 class="library-heading">Today</h3>'))
  })

  it('shows twenty items at first, offers Show more while the chip holds more, and only then Look in older chats', () => {
    const many = Array.from({ length: 25 }, (_, at): LibraryItem => ({ ...NOTES, id: `hermes:/home/rae/${at}.md` as LibraryItemId, name: `${at}.md`, at: CLOCK.now - at * 60_000 }))
    const first = read(viewOf({ items: many }, { shelf: 'all', pins: [many[3]!] }))
    expect(first.groups.map(group => group.rows.length), 'a pin is not one of the twenty').toEqual([1, SHOW_PAGE_SIZE])
    expect(first).toMatchObject({ shown: SHOW_PAGE_SIZE, more: true, older: false })
    const html = renderToStaticMarkup(<LibraryList view={first} {...NONE} />)
    expect(html).toMatch(/<\/section><button type="button" class="library-older">Show more<\/button><p class="library-note">From Rae&#x27;s 10 newest chats.<\/p>$/)
    const all = read(viewOf({ items: many }, NO_LIBRARY_MARKS, 2 * SHOW_PAGE_SIZE))
    expect(all.groups[0]!.rows).toHaveLength(25)
    expect(all).toMatchObject({ shown: 25, more: false, older: true })
    expect(renderToStaticMarkup(<LibraryList view={all} {...NONE} />)).toMatch(/<\/section><p class="library-note">From Rae&#x27;s 10 newest chats.<\/p><button type="button" class="library-older" aria-busy="false">Look in older chats<\/button>$/)
  })

  it('says how far back it looked, and offers older chats while there are more', () => {
    expect(viewOf()).toMatchObject({ reached: "From Rae's 10 newest chats.", older: true })
    expect(viewOf({ unread: 2 })).toMatchObject({ reached: "From Rae's 10 newest chats. Highwing couldn't read 2 of them.", older: true })
    expect(viewOf({ reach: 'all', chats: 4 })).toMatchObject({ reached: null, older: false })
    expect(viewOf({ reach: 'all', chats: 4, unread: 1 })).toMatchObject({ reached: "Highwing couldn't read 1 of Rae's chats.", older: false })
  })

  it('joins an older step on, keeping the newer mention of an item both name, and counting every chat both looked at', () => {
    const older = { ...NOTES, at: 1000, chat: { sessionId: 'local-0100' as SessionId, title: 'Old notes' } }
    const PLAN: LibraryItem = { ...NOTES, id: 'hermes:/home/rae/plan.md' as LibraryItemId, name: 'plan.md', at: 900 }
    const joined = afterStep(pages({ items: [NOTES, CHART, DOCS] }).value, 1, { items: [older, PLAN], chats: 10, reach: 'all', unread: 1 })
    expect(joined).toEqual({ step: 1, items: [NOTES, CHART, PLAN, DOCS], chats: 20, reach: 'all', unread: 1 })
  })

  it("says the bot's chats made nothing yet, with how far back it looked", () => {
    expect(viewOf({ items: [] })).toMatchObject({
      state: 'read', groups: [], empty: "Rae's chats haven't made a file, a page, an image or a link yet.", reached: "From Rae's 10 newest chats.", older: true
    })
  })

  it("shows Hermes's refusal as an alert, and a loading line before the first answer", () => {
    const refused = libraryViewOf({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't list chats for Highwing." } }, NO_LIBRARY_MARKS, 'Rae', CLOCK, SHOW_PAGE_SIZE)
    expect(renderToStaticMarkup(<LibraryList view={refused} {...NONE} />)).toBe('<p class="library-note library-refused" role="alert">This Hermes can&#x27;t list chats for Highwing.</p>')
    expect(renderToStaticMarkup(<LibraryList view={libraryViewOf(null, NO_LIBRARY_MARKS, 'Rae', CLOCK, SHOW_PAGE_SIZE)} {...NONE} />)).toBe('<p class="library-note" aria-busy="true">Loading the library…</p>')
  })

  it("turns every Save…, item menu and the older chats button off while a save or a pin is on its way", () => {
    const html = renderToStaticMarkup(<LibraryList view={viewOf({ items: [NOTES, CHART, DOCS] })} {...NONE} busy={NOTES.id} />)
    expect(html).toContain('<li class="library-item" aria-busy="true">')
    expect(html.match(/<button[^>]*disabled=""/g)).toHaveLength(6)
  })
})

const CSS = readFileSync(new URL('../src/renderer/styles/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const ruleOf = (selector: string): string =>
  [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, prelude]) => prelude!.split(',').map(part => part.trim()).includes(selector))?.[2] ?? ''

describe('the Library tab in the details panel', () => {
  it("draws its Save… and Look in older chats as the panel's Upload picture button, at rest and under the pointer", () => {
    expect(ruleOf('.library-controls button')).toBe(ruleOf('.bot-picture button'))
    expect(ruleOf('.library-older')).toBe(ruleOf('.bot-picture button'))
    expect(ruleOf('.library-controls button:hover:not(:disabled)')).toBe(ruleOf('.bot-picture button:hover:not(:disabled)'))
  })

  it('hides the Details fields under every tab but Details, keeping the tab row and the tab', () => {
    expect(CSS).toContain('.bot-panel.off-details .bot-form-body > :not(.bot-tabs, .bot-new, .bots-warned, .bot-tab)')
    expect(CSS).not.toContain('.on-routines')
  })
})
