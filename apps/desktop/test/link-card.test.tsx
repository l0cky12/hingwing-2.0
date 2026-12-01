import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { LinkPreview } from '../src/ipc-contract'
import { askPreview, AT_REST, cardStep, drawnOf, HIDE_AFTER_MS, linkInView, SHOW_AFTER_MS, waitOf, type CardEvent, type CardIntent } from '../src/renderer/chat/link-card'
import { LinkCardView } from '../src/renderer/chat/LinkHoverCard'

const PAGE: LinkPreview = { s: 'page', title: 'The guide', site: 'Example Docs', host: 'docs.example.com', icon: null }
const FAILED: LinkPreview = { s: 'failed' }
const OFF: LinkPreview = { s: 'off' }
const walk = (events: readonly CardEvent[], from: CardIntent = AT_REST) => events.reduce(cardStep, from)

describe('cardStep, when a link card shows', () => {
  it('waits out the delay before it asks, then shows what main answered', () => {
    expect(walk(['enter'])).toEqual({ phase: 'waiting', over: true, focused: false })
    expect(waitOf('waiting')).toBe(SHOW_AFTER_MS)
    expect(walk(['enter', 'elapsed'])).toEqual({ phase: 'asking', over: true, focused: false })
    expect(drawnOf(walk(['enter', 'elapsed'])), 'nothing is drawn while main is asked').toBeNull()
    expect(walk(['enter', 'elapsed', { answer: PAGE }])).toEqual({ phase: 'shown', over: true, focused: false, drawn: PAGE })
  })

  it('shows keyboard focus the same card the pointer gets', () => {
    const focused = walk(['focus', 'elapsed', { answer: PAGE }])
    expect(focused).toEqual({ phase: 'shown', over: false, focused: true, drawn: PAGE })
    expect(drawnOf(focused)).toBe(drawnOf(walk(['enter', 'elapsed', { answer: PAGE }])))
    expect(walk(['blur'], focused)).toMatchObject({ phase: 'leaving' })
  })

  it('never asks for a link the pointer only passed over', () => {
    expect(walk(['enter', 'leave'])).toEqual(AT_REST)
    expect(walk(['enter', 'leave', 'elapsed'])).toEqual(AT_REST)
    expect(walk(['focus', 'blur', 'elapsed'])).toEqual(AT_REST)
  })

  it('draws a failure, which the card shows as the plain URL', () => {
    expect(drawnOf(walk(['enter', 'elapsed', { answer: FAILED }]))).toEqual(FAILED)
  })

  it('draws nothing when previews are off, and stays closed until the pointer and focus have left', () => {
    const off = walk(['enter', 'elapsed', { answer: OFF }])
    expect(off).toEqual({ phase: 'dismissed', over: true, focused: false })
    expect(drawnOf(off)).toBeNull()
    expect(walk(['elapsed', 'focus'], off)).toMatchObject({ phase: 'dismissed' })
    expect(walk(['focus', 'leave', 'blur'], off)).toEqual(AT_REST)
  })

  it('stays up while the pointer crosses from the link to the card and back', () => {
    const shown = walk(['enter', 'elapsed', { answer: PAGE }])
    const crossing = walk(['leave'], shown)
    expect(crossing).toEqual({ phase: 'leaving', over: false, focused: false, drawn: PAGE })
    expect(waitOf('leaving')).toBe(HIDE_AFTER_MS)
    expect(walk(['enter'], crossing)).toEqual(shown)
    expect(walk(['elapsed'], crossing)).toEqual(AT_REST)
  })

  it('closes on Escape or a press and stays closed while the pointer is still there', () => {
    const shown = walk(['enter', 'elapsed', { answer: PAGE }])
    expect(walk(['dismiss'], shown)).toEqual({ phase: 'dismissed', over: true, focused: false })
    expect(walk(['dismiss', 'elapsed', 'leave', 'enter'], shown)).toEqual({ phase: 'waiting', over: true, focused: false })
    expect(walk(['dismiss'])).toEqual(AT_REST)
  })

  it('drops an answer that comes after the pointer left', () => {
    expect(walk(['enter', 'elapsed', 'leave', { answer: PAGE }])).toEqual(AT_REST)
    expect(walk(['enter', 'elapsed', 'leave', 'enter', { answer: PAGE }])).toEqual({ phase: 'waiting', over: true, focused: false })
  })

  it("drops the page it drew when the link's URL changes, and asks again for the new one", () => {
    const shown = walk(['enter', 'elapsed', { answer: PAGE }])
    const moved = walk([{ retarget: { over: true } }], shown)
    expect(moved).toEqual({ phase: 'waiting', over: true, focused: false })
    expect(drawnOf(moved)).toBeNull()
    expect(walk(['elapsed'], moved)).toEqual({ phase: 'asking', over: true, focused: false })
    expect(walk([{ retarget: { over: false } }], walk(['focus', 'elapsed']))).toEqual({ phase: 'waiting', over: false, focused: true })
  })

  it('does not hold a card for a pointer that was on the old card, which went with it', () => {
    const shown = walk(['enter', 'elapsed', { answer: PAGE }])
    expect(walk([{ retarget: { over: false } }], shown)).toEqual(AT_REST)
    expect(walk(['leave', { retarget: { over: false } }], shown)).toEqual(AT_REST)
  })

  it('keeps its facts and phases consistent in every state any events can reach', () => {
    const events: CardEvent[] = ['enter', 'leave', 'focus', 'blur', 'elapsed', 'dismiss', { retarget: { over: true } }, { retarget: { over: false } }, { answer: PAGE }, { answer: FAILED }, { answer: OFF }]
    const reached = new Map([[JSON.stringify(AT_REST), AT_REST]])
    for (const before of reached.values()) {
      for (const event of events) {
        const intent = cardStep(before, event)
        const on = intent.over || intent.focused
        expect(on, JSON.stringify(intent)).toBe(intent.phase !== 'rest' && intent.phase !== 'leaving')
        expect(drawnOf(intent) !== null).toBe(intent.phase === 'shown' || intent.phase === 'leaving')
        if (intent.phase === 'asking' && before.phase !== 'asking') expect([before.phase, event]).toEqual(['waiting', 'elapsed'])
        if (!reached.has(JSON.stringify(intent))) reached.set(JSON.stringify(intent), intent)
      }
    }
    expect(new Set([...reached.values()].map(intent => intent.phase))).toEqual(new Set(['rest', 'waiting', 'asking', 'shown', 'leaving', 'dismissed']))
  })
})

describe('linkInView, whether a link still shows in the window', () => {
  const view = { width: 1180, height: 860 }
  const box = (left: number, top: number) => ({ left, top, right: left + 120, bottom: top + 20 })

  it('holds while any of the link is in the window', () => {
    expect(linkInView(box(400, 300), view)).toBe(true)
    expect(linkInView(box(400, -10), view)).toBe(true)
    expect(linkInView(box(400, 850), view)).toBe(true)
  })

  it('lets go once the link has scrolled wholly out of any side', () => {
    expect(linkInView(box(400, -20), view)).toBe(false)
    expect(linkInView(box(400, 860), view)).toBe(false)
    expect(linkInView(box(-120, 300), view)).toBe(false)
    expect(linkInView(box(1180, 300), view)).toBe(false)
  })
})

describe('askPreview', () => {
  it('passes on what main answered', async () => {
    expect(await askPreview('https://a.test/', async () => ({ ok: true, value: PAGE }))).toEqual(PAGE)
    expect(await askPreview('https://a.test/', async () => ({ ok: true, value: OFF }))).toEqual(OFF)
  })

  it('takes a refusal or a throw as a failure', async () => {
    expect(await askPreview('https://a.test/', async () => ({ ok: false, refusal: { kind: 'rejected', message: 'no' } }))).toEqual(FAILED)
    expect(await askPreview('https://a.test/', () => Promise.reject(new Error('gone')))).toEqual(FAILED)
  })
})

describe('LinkCardView', () => {
  const view = (drawn: Exclude<LinkPreview, { s: 'off' }>, icon: string | null = null) =>
    renderToStaticMarkup(<LinkCardView id="card-1" href="https://docs.example.com/guide" drawn={drawn} iconUrl={icon} />)

  it('draws a failure as the plain URL', () => {
    expect(view(FAILED)).toBe('<span class="link-card" role="tooltip" id="card-1"><span class="link-card-url">https://docs.example.com/guide</span></span>')
  })

  it('draws a page as its title, then its icon, site and host', () => {
    expect(view(PAGE, 'blob:icon')).toContain(
      '<span class="link-card" role="tooltip" id="card-1"><span class="link-card-title">The guide</span>'
      + '<span class="link-card-site"><img alt="" src="blob:icon"/><span>Example Docs</span><span class="link-card-host">docs.example.com</span></span></span>'
    )
  })

  it('draws the URL for a page with no title, and the host once for a page that names no site', () => {
    const markup = view({ s: 'page', title: null, site: null, host: 'docs.example.com', icon: null })
    expect(markup).toContain('<span class="link-card-url">https://docs.example.com/guide</span>')
    expect(markup).toContain('<span class="link-card-site"><span>docs.example.com</span></span>')
  })
})
