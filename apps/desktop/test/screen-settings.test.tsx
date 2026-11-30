import type { BotId, OpenChat } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { fact, listed } from './support/bots'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown>, asked: [] as string[] }))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async () => ({ ok: true, value: undefined }),
  screenAutoStart: async () => ({ ok: true, value: false }),
  setScreenAutoStart: async () => ({ ok: true, value: false }),
  useTopic: (topic: string) => {
    topics.asked.push(topic)
    return topics.values[topic]
  }
}))

const { ScreenAutoStart } = await import('../src/renderer/setup/ScreenSettings')

const open = (shown: OpenChat['shown']): OpenChat => ({ shown, opening: null, missing: null })
const topicsAsked = (shown: OpenChat['shown']) => {
  topics.values = { open: open(shown), bots: listed(fact('rae', 'Rae')), link: { state: 'online' } }
  topics.asked = []
  const html = renderToStaticMarkup(<ScreenAutoStart />)
  return { html, asked: topics.asked }
}

describe('the auto-start row', () => {
  it('asks the same topics, in the same order, whether a bot is shown or not, so the first bot to load keeps the hooks in order', () => {
    const none = topicsAsked(null)
    const rae = topicsAsked({ kind: 'bot', bot: 'rae' as BotId, sessionId: 's1' as never })
    expect(rae.asked).toEqual(none.asked)
    expect(rae.html).toContain('Hermes starts Rae’s screen')
    expect(none.html).toContain('Hermes starts this bot’s screen')
  })
})
