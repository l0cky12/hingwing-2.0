import type { BotId, Bots, OpenChat } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { fact, listed } from './support/bots'

vi.mock('../src/renderer/store', () => ({ Epoch: {}, run: async () => ({ ok: true, value: undefined }), useTopic: () => undefined }))

const { BotRow, pickOf } = await import('../src/renderer/setup/BotPick')

const ROSTER = listed(fact('default', 'Emu', { isDefault: true }), fact('research', 'Research'), fact('rae', 'Rae'))
const chat = (bot: string): OpenChat => ({ shown: { kind: 'bot', bot: bot as BotId, sessionId: 's1' as never }, opening: null, missing: null })
const NO_CHAT: OpenChat = { shown: null, opening: null, missing: null }
const picked = (bots: Bots | undefined, open: OpenChat, chosen: string | null) => {
  const { bot, target } = pickOf(bots, open, chosen as BotId | null)
  return { bot: bot?.name ?? null, target }
}

describe('the bot that Settings edits', () => {
  it("starts on the open chat's bot", () => {
    expect(picked(ROSTER, chat('research'), null)).toEqual({ bot: 'Research', target: 'research' })
  })

  it('starts on the first listed bot when no chat is open', () => {
    expect(picked(ROSTER, NO_CHAT, null)).toEqual({ bot: 'Emu', target: 'default' })
  })

  it('is the picked bot, whichever chat is open', () => {
    expect(picked(ROSTER, chat('research'), 'rae')).toEqual({ bot: 'Rae', target: 'rae' })
    expect(picked(ROSTER, NO_CHAT, 'rae')).toEqual({ bot: 'Rae', target: 'rae' })
  })

  it('goes back to the starting bot when the roster no longer lists the picked one', () => {
    expect(picked(ROSTER, chat('research'), 'deleted')).toEqual({ bot: 'Research', target: 'research' })
  })

  it("names no bot when Hermes can't list its bots, and still aims a call at the open chat's bot, or the connection's own", () => {
    expect(picked({ state: 'unsupported' }, chat('research'), null)).toEqual({ bot: null, target: 'research' })
    expect(picked({ state: 'unsupported' }, NO_CHAT, null)).toEqual({ bot: null, target: null })
    expect(picked(undefined, NO_CHAT, 'rae')).toEqual({ bot: null, target: null })
  })
})

describe('the Bot row', () => {
  const row = (bots: Bots, chosen: string | null = null) => renderToStaticMarkup(<BotRow pick={{ bots, ...pickOf(bots, NO_CHAT, chosen as BotId | null), choose: () => {} }} keeps="command rules" />)

  it('names the picked bot on a menu button, with what each bot keeps', () => {
    const html = row(ROSTER, 'research')
    expect(html).toContain('>Bot</p>')
    expect(html).toContain('Each bot keeps its own command rules.')
    expect(html).toMatch(/<button[^>]*aria-haspopup="menu"[^>]*>.*<span class="bot-pick-name"[^>]*>Research<\/span>/)
  })

  it('still names the bot of a roster of one', () => {
    expect(row(listed(fact('default', 'Emu', { isDefault: true })))).toMatch(/<span class="bot-pick-name"[^>]*>Emu<\/span>/)
  })

  it('draws nothing while no roster lists a bot', () => {
    expect(row({ state: 'unsupported' })).toBe('')
  })
})
