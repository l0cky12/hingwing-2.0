import type { BotId, OpenChat, SessionId } from '@highwing/hermes/domain'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Draft } from '../src/ipc-contract'
import { linkPlace } from '../src/renderer/new-chat'
import type {} from '../src/renderer/store'
import { APPROVED } from './support/bots'

const RESEARCH = 'research' as BotId
const NOTHING: OpenChat = { shown: null, opening: null, missing: null }
const showing = (shown: OpenChat['shown']): OpenChat => ({ shown, opening: null, missing: null })

describe('where a new chat link opens', () => {
  it('waits for the roster when the link names a bot', () => {
    expect(linkPlace({ bot: RESEARCH }, undefined, NOTHING)).toEqual({ at: 'wait' })
    expect(linkPlace({ bot: RESEARCH }, { state: 'loading' }, NOTHING)).toEqual({ at: 'wait' })
    expect(linkPlace({ bot: RESEARCH }, { state: 'offline' }, NOTHING)).toEqual({ at: 'wait' })
  })

  it('opens nothing for a bot the roster lacks, or on a Hermes that gives no roster', () => {
    expect(linkPlace({ bot: 'nobody' as BotId }, APPROVED, NOTHING)).toEqual({ at: 'missing' })
    expect(linkPlace({ bot: RESEARCH }, { state: 'unsupported' }, NOTHING)).toEqual({ at: 'missing' })
    expect(linkPlace({ bot: RESEARCH }, { state: 'refused' }, NOTHING)).toEqual({ at: 'missing' })
  })

  it('opens in the named bot, or the bot on screen, without waiting for a roster it does not need', () => {
    expect(linkPlace({ bot: RESEARCH }, APPROVED, NOTHING)).toEqual({ at: 'open', bot: RESEARCH, draftId: null })
    const onTimothy = showing({ kind: 'bot', bot: 'timothy' as BotId, sessionId: 'local-0005' as SessionId })
    expect(linkPlace({ bot: null }, { state: 'loading' }, onTimothy)).toEqual({ at: 'open', bot: 'timothy', draftId: null })
  })

  it('fills the unstarted new chat already open in that bot rather than starting another', () => {
    const fresh = showing({ kind: 'new', bot: RESEARCH, draftId: 'd1', sessionId: null })
    expect(linkPlace({ bot: null }, APPROVED, fresh)).toEqual({ at: 'open', bot: RESEARCH, draftId: 'd1' })
    expect(linkPlace({ bot: 'timothy' as BotId }, APPROVED, fresh)).toEqual({ at: 'open', bot: 'timothy', draftId: null })
    const started = showing({ kind: 'new', bot: RESEARCH, draftId: 'd1', sessionId: 'local-0009' as SessionId })
    expect(linkPlace({ bot: null }, APPROVED, started)).toEqual({ at: 'open', bot: RESEARCH, draftId: null })
  })
})

const NEW = { key: 'new', bot: RESEARCH } as const

async function openWindow(saved: readonly Draft[]) {
  vi.resetModules()
  let release = () => {}
  const read = new Promise<void>(resolve => { release = resolve })
  const kept: Draft[] = []
  vi.stubGlobal('window', { addEventListener: () => {}, highwing: { drafts: async () => (await read, saved), keepDraft: (draft: Draft) => kept.push(draft) } })
  const store = await import('../src/renderer/composer/drafts')
  const started = store.startDrafts()
  return { store, kept, loaded: async () => { release(); await started } }
}

describe("a link's text in the new chat's draft", () => {
  afterEach(() => vi.unstubAllGlobals())

  it('becomes the draft of a new chat that has none', async () => {
    const { store, kept, loaded } = await openWindow([])
    await loaded()
    store.addToNewChat(RESEARCH, 'hello')
    expect(kept.at(-1)).toEqual({ ...NEW, text: 'hello', attachments: [], quote: null })
  })

  it('goes on a new line after a saved draft, once the saved drafts are read, and keeps its attachments', async () => {
    const attachment = { id: 'a1', name: 'notes.txt', size: 3, type: 'text/plain' }
    const { store, kept, loaded } = await openWindow([{ ...NEW, text: 'Draft so far', attachments: [attachment], quote: null } as unknown as Draft])
    store.addToNewChat(RESEARCH, 'hello')
    expect(kept, 'nothing is written before the saved drafts are read').toEqual([])
    await loaded()
    expect(kept.at(-1)).toEqual({ ...NEW, text: 'Draft so far\nhello', attachments: [attachment], quote: null })
  })
})
