import type { Attention, Bot, BotId, Bots, ChatAttention, SessionId } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { badgeOf, needsYouLabel, NOTHING_WAITS, OTHER_CHATS_UNSEEN, waitedWords, waitRows } from '../src/renderer/needs-you/needs-you-view'

const TOPICS: { attention: Attention | undefined } = { attention: undefined }
vi.mock('../src/renderer/store', () => ({ Epoch: {}, run: async () => ({ ok: true, value: undefined }), useTopic: (topic: string) => (topic === 'attention' ? TOPICS.attention : undefined) }))
vi.mock('../src/renderer/bots/pictures', () => ({ usePicture: () => null }))

const { Waits } = await import('../src/renderer/needs-you/NeedsYou')
const { ViewButtons } = await import('../src/renderer/chrome/ViewButtons')

const NOW = 1_800_000_000_000
const MIN = 60_000
const bot = (id: string, name: string): Bot => ({ id: id as BotId, name, preview: null, description: null, tone: 'slate', picture: false, pinned: false, hidden: false })
const EMU = bot('default', 'Emu')
const RESEARCH = bot('research', 'Research')
const BOTS: Bots = { state: 'listed', roster: { featured: EMU, sections: [{ name: null, bots: [RESEARCH] }] }, edition: 1 }
const chat = (id: string, owner: Bot | null, more: Partial<ChatAttention> = {}): ChatAttention =>
  ({ chat: id as SessionId, bot: owner?.id ?? null, busy: 'waiting', title: id, since: NOW - 5 * MIN, held: false, ...more })
const attention = (...chats: ChatAttention[]): Attention => ({ chats, everyChat: true })

describe('how long a chat has waited', () => {
  it('counts minutes, then hours, then days, and says no time for a wait nobody saw begin', () => {
    expect(waitedWords(NOW - 20_000, NOW)).toBe('Waiting under a minute')
    expect(waitedWords(NOW - 5 * MIN, NOW)).toBe('Waiting 5 min')
    expect(waitedWords(NOW - 59 * MIN - 59_000, NOW)).toBe('Waiting 59 min')
    expect(waitedWords(NOW - 3 * 60 * MIN, NOW)).toBe('Waiting 3 h')
    expect(waitedWords(NOW - 24 * 60 * MIN, NOW)).toBe('Waiting 1 day')
    expect(waitedWords(NOW - 50 * 60 * MIN, NOW)).toBe('Waiting 2 days')
    expect(waitedWords(null, NOW)).toBe('Waiting')
    expect(waitedWords(NOW + 5_000, NOW), 'a clock that stepped back').toBe('Waiting under a minute')
  })
})

describe('the rows of Needs you', () => {
  it('lists the waiting chats in the order given, each with its bot, title and wait, and leaves out the working ones', () => {
    const rows = waitRows(attention(chat('Send invoice reminder', RESEARCH), chat('Draft', EMU, { busy: 'working' }), chat('', EMU, { since: null, held: true })), BOTS, NOW)
    expect(rows.map(row => [row.title, row.face?.name, row.waited, row.held])).toEqual([['Send invoice reminder', 'Research', 'Waiting 5 min', false], ['Untitled chat', 'Emu', 'Waiting', true]])
  })

  it('draws a chat no bot owns as the default bot’s, and with no face when Hermes lists no bots', () => {
    expect(waitRows(attention(chat('Own', null)), BOTS, NOW)[0]).toMatchObject({ bot: null, face: EMU })
    expect(waitRows(attention(chat('Own', null)), { state: 'unsupported' }, NOW)[0]).toMatchObject({ bot: null, face: null })
    expect(waitRows(attention(chat('Left', bot('gone', 'Gone'))), BOTS, NOW)[0]?.face, 'a bot the roster no longer lists').toBeNull()
  })
})

describe('the Needs you list', () => {
  const draw = (rows: ReturnType<typeof waitRows>, more: { everyChat?: boolean; note?: { chat: SessionId; words: string } | null } = {}) =>
    renderToStaticMarkup(<Waits rows={rows} everyChat={more.everyChat ?? true} note={more.note ?? null} onOpen={() => {}} cards={id => <div className="card">card of {id}</div>} />)

  it('says in one line that nothing waits', () => {
    expect(draw([])).toBe(`<p class="notice">${NOTHING_WAITS}</p>`)
  })

  it('says waits in other chats can’t be seen on a Hermes that lists no live chats, above the attached ones', () => {
    const html = draw(waitRows(attention(chat('Mine', EMU, { held: true })), BOTS, NOW), { everyChat: false })
    expect(html).toContain(`<p class="notice">${OTHER_CHATS_UNSEEN}</p>`)
    expect(html).not.toContain(NOTHING_WAITS)
    expect(draw([], { everyChat: false })).toBe(`<p class="notice">${NOTHING_WAITS}</p><p class="notice">${OTHER_CHATS_UNSEEN}</p>`)
  })

  it('draws each row as a button that names the chat, its bot and its wait, with the card only under a chat Highwing holds', () => {
    const html = draw(waitRows(attention(chat('Mine', EMU, { held: true }), chat('Send invoice reminder', RESEARCH, { since: null })), BOTS, NOW))
    expect(Array.from(html.matchAll(/aria-label="([^"]+)"/g), ([, label]) => label)).toEqual(['Open Mine, Emu, Waiting 5 min', 'Open Send invoice reminder, Research, Waiting'])
    expect(html.match(/class="card"/g)).toHaveLength(1)
    expect(html).toMatch(/Emu · Waiting 5 min<\/span><\/span><span class="needs-you-go" aria-hidden="true">Open chat<\/span><\/button><div class="card">card of Mine<\/div>/)
  })

  it('says why a chat did not open under that row only', () => {
    const rows = waitRows(attention(chat('Mine', EMU), chat('Other', RESEARCH)), BOTS, NOW)
    const html = draw(rows, { note: { chat: 'Other' as SessionId, words: 'Hermes has no such chat.' } })
    expect(html.match(/Hermes has no such chat\./g)).toHaveLength(1)
    expect(html).toMatch(/Open Other, Research[^]*<p class="notice caution" role="status">Hermes has no such chat\.<\/p><\/li><\/ul>$/)
  })
})

describe('the sidebar’s view buttons', () => {
  const draw = (shown: 'needs-you' | 'tasks' | null = null) => renderToStaticMarkup(<ViewButtons shown={shown} onToggle={() => {}} />)

  it('names the count on Needs you and shows it as a badge, and shows no badge with nothing waiting', () => {
    expect(needsYouLabel(0)).toBe('Needs you, nothing waiting')
    expect(needsYouLabel(1)).toBe('Needs you, 1 chat waiting')
    expect([badgeOf(0), badgeOf(7), badgeOf(99), badgeOf(100)]).toEqual([null, '7', '99', '99+'])
    TOPICS.attention = attention(chat('a', EMU), chat('b', RESEARCH), chat('c', EMU, { busy: 'working' }))
    const html = draw()
    expect(html).toContain('aria-label="Needs you, 2 chats waiting"')
    expect(html).toContain('<span class="view-button-badge" aria-hidden="true">2</span>')
    TOPICS.attention = attention()
    expect(draw()).not.toContain('view-button-badge')
    TOPICS.attention = undefined
    expect(draw(), 'before the first value').toContain('aria-label="Needs you, nothing waiting"')
  })

  it('has a Tasks button, and marks the view that is open as pressed', () => {
    const html = draw('tasks')
    expect(html).toMatch(/aria-label="Tasks"[^>]*aria-pressed="true"/)
    expect(html).toMatch(/aria-label="Needs you, nothing waiting"[^>]*aria-pressed="false"/)
  })
})
