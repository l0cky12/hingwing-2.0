import type { BotId, HermesRequest, OpenChat, RequestId, Session, SessionId } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { fact, listed } from './support/bots'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown> }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))
vi.mock('../src/renderer/store', async original => ({
  ...(await original<typeof import('../src/renderer/store')>()),
  run: async () => ({ ok: true, value: undefined }),
  useTopic: (topic: string | null) => (topic === null ? undefined : topics.values[topic])
}))

const { PoppedOut } = await import('../src/renderer/PoppedOut')
const { DEFAULT_APPEARANCE } = await import('../src/appearance')

const ASKING: HermesRequest = {
  id: 'srq-1' as RequestId, state: { s: 'waiting', error: null }, deadline: null,
  ask: { kind: 'questions', questions: [{ id: 'q0', text: 'Which environment should I deploy to?', choices: ['staging', 'production'], multi: false }], answers: {} }
}
const STORY: Session = {
  id: 'story' as SessionId, title: 'Story', cwd: null, history: [], earlier: 'none', run: { state: 'idle' }, interlude: [], requests: [ASKING], queue: [], outbox: [],
  model: { current: null, next: null, ask: null }, usage: { totals: null, context: null }, tuning: { reasoning: null, busy: null, effort: null, fast: null, yolo: null, approvals: null },
  sides: [], processes: null, processEnds: { count: 0, last: null }, control: null, rewound: {}, sync: { state: 'live' }
}
const OTHER: OpenChat = { shown: { kind: 'chat', bot: 'sam' as BotId, sessionId: 'other' as SessionId }, opening: null, missing: 'gone' as SessionId }

describe('a chat in its own window', () => {
  it('shows the chat it was opened for and the question it waits on, whatever the main window has open, with no sidebar', () => {
    topics.values = {
      setup: { at: 'pinned' }, accent: 'bot', appearance: DEFAULT_APPEARANCE, open: OTHER,
      bots: listed(fact('rae', 'Rae'), fact('sam', 'Sam')), 'session:story': STORY,
      screen: { bot: 'sam', screen: { state: 'on', control: 'agent', thumbnail: null } }
    }
    const html = renderToStaticMarkup(<PoppedOut chat={{ sessionId: 'story' as SessionId, bot: 'rae' as BotId }} />)
    expect(html).toContain('<h1 aria-label="Hermes Rae · Story">')
    expect(html).toContain('placeholder="Message Rae"')
    expect(html).toContain('Which environment should I deploy to?')
    expect(html).not.toContain('Sam')
    expect(html, "the main window's missing chat is not this window's").not.toContain("That chat isn't on this Hermes.")
    expect(html, "the main window's bot's screen is not this chat's").not.toContain('computer-card')
    expect(html).not.toMatch(/<nav|aria-label="New chat"|aria-label="Open in new window"/)
  })

  const BASE = { setup: { at: 'pinned' }, accent: 'bot', appearance: DEFAULT_APPEARANCE, open: OTHER, bots: listed(fact('rae', 'Rae')), 'session:story': STORY }
  const shown = (onTop: unknown) => {
    topics.values = { ...BASE, onTop }
    return renderToStaticMarkup(<PoppedOut chat={{ sessionId: 'story' as SessionId, bot: 'rae' as BotId }} />)
  }

  it('has Keep on top, pressed while this chat is kept on top, and Open in main window', () => {
    expect(shown({ able: true, chats: [] })).toMatch(/aria-label="Keep on top"[^>]*aria-pressed="false"/)
    expect(shown({ able: true, chats: ['story'] })).toMatch(/aria-label="Keep on top"[^>]*aria-pressed="true"/)
    expect(shown({ able: true, chats: ['other'] })).toMatch(/aria-label="Keep on top"[^>]*aria-pressed="false"/)
    expect(shown({ able: true, chats: [] })).toContain('aria-label="Open in main window"')
  })

  it('hides Keep on top where the window system keeps no window in front, and keeps Open in main window', () => {
    const html = shown({ able: false, chats: ['story'] })
    expect(html).not.toContain('Keep on top')
    expect(html).toContain('aria-label="Open in main window"')
  })
})
