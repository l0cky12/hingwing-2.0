import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import type { StoredTranscriptResult } from '../src/wire/contract.generated'
import { readMade } from '../src/library'
import type { Calls } from '../src/wire/link'

const RAE = 'rae' as BotId
const page = (id: string) => ({
  session_id: id, next_cursor: null, reset: false,
  rows: [{ role: 'tool', name: 'write_file', content: JSON.stringify({ bytes_written: 3, files_modified: [`/home/rae/${id}.md`] }), row_kind: 'message' }]
}) as unknown as StoredTranscriptResult

describe('Library steps page by offset over a list Hermes orders by last activity', () => {
  it('reads every chat once across the steps, even when an older chat gets a new message between two steps', async () => {
    // 15 stored chats, newest first, as Hermes lists them (ORDER BY last_active DESC).
    let order = Array.from({ length: 15 }, (_, at) => `chat-${at}`)
    const via: Calls = {
      link: { state: 'online' }, respond: () => {}, clarifyBatch: false,
      call: (async (method: string, params: Record<string, unknown>) => {
        if (method === 'session.list') {
          const limit = params.limit as number
          return { scope: 'stored', next_cursor: null, sessions: order.slice(0, limit).map((id, at) => ({ session_id: id, id, title: id, source: null, last_active_at: 9000 - at })) }
        }
        return page(params.session_id as string)
      }) as Calls['call']
    }
    const first = await readMade({ bot: RAE, via }, 0, () => {})
    // The bot works in chat-12 while the user looks at the Library: it is now the most recently active chat.
    order = ['chat-12', ...order.filter(id => id !== 'chat-12')]
    const second = await readMade({ bot: RAE, via }, 1, () => {})
    const read = [first, second].flatMap(step => (step.ok ? step.value.chats.map(chat => chat.sessionId) : []))
    expect(second.ok && second.value.reach).toBe('all')
    expect(read.toSorted(), 'chats the Library read across both steps').toEqual(Array.from({ length: 15 }, (_, at) => `chat-${at}`).toSorted())
  })
})
