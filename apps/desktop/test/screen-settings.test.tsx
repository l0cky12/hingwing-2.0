import type { BotId, Bots, OpenChat } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { fact, listed } from './support/bots'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown> }))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async () => ({ ok: true, value: undefined }),
  screenAutoStart: async () => ({ ok: true, value: false }),
  setScreenAutoStart: async () => ({ ok: true, value: false }),
  useTopic: (topic: string) => topics.values[topic]
}))

const { ScreenAutoStart } = await import('../src/renderer/setup/ScreenSettings')
const { pickOf } = await import('../src/renderer/setup/BotPick')

const NO_CHAT: OpenChat = { shown: null, opening: null, missing: null }
const drawn = (bots: Bots, chosen: string | null, link: 'online' | 'offline' = 'online') => {
  topics.values = { link: { state: link } }
  return renderToStaticMarkup(<ScreenAutoStart pick={{ bots, ...pickOf(bots, NO_CHAT, chosen as BotId | null), choose: () => {} }} />)
}

describe('the auto-start card', () => {
  const ROSTER = listed(fact('default', 'Emu', { isDefault: true }), fact('rae', 'Rae'))

  it('starts with the Bot row and words its switch for the picked bot', () => {
    const html = drawn(ROSTER, 'rae')
    expect(html).toContain('Each bot keeps its own screen setting.')
    expect(html.indexOf('>Bot</p>')).toBeLessThan(html.indexOf('Start the screen automatically'))
    expect(html).toContain('Hermes starts Rae’s screen')
    expect(drawn(ROSTER, null)).toContain('Hermes starts Emu’s screen')
  })

  it("has no Bot row when Hermes can't list its bots, or offline", () => {
    const unlisted = drawn({ state: 'unsupported' }, null)
    expect(unlisted).not.toContain('>Bot</p>')
    expect(unlisted).toContain('Hermes starts this bot’s screen')
    const offline = drawn(ROSTER, 'rae', 'offline')
    expect(offline).not.toContain('>Bot</p>')
    expect(offline).toContain('Connect to Hermes to change this.')
  })
})
