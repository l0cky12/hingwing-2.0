import { refusalOf } from './actor'
import type { BotId } from './domain/bots'
import type { SessionId } from './domain/session'
import type { Outcome } from './domain/command'
import { LIBRARY_STEP_CHATS, type ChatMade, type MadeRead, type MadeRow } from './domain/library'
import type { Owned } from './messages'
import { chatsOf, rowsOf, unlessRefused } from './stored'
import type { Calls } from './wire/link'
import { parseMade, type StoredMade } from './wire/parse'

/** The rows that made something, each with the time of the newest row at or before it, else the chat's last activity. */
function stamped(rows: readonly StoredMade[], lastActiveAt: number | null): readonly MadeRow[] {
  let seen: number | null = null
  return rows.flatMap((row): MadeRow[] => {
    seen = row.at ?? seen
    const at = seen ?? lastActiveAt
    if (row.wrote.length > 0) return [{ at, wrote: row.wrote }]
    return row.said === null ? [] : [{ at, said: row.said }]
  })
}

/** What one chat's stored rows made. `lastActiveAt`: what dates the rows before its first stored time. */
async function madeOf(via: Calls, sessionId: SessionId, title: string | null, lastActiveAt: number | null): Promise<ChatMade | null> {
  const rows = await unlessRefused(rowsOf(via, sessionId, parseMade))
  return rows === null ? null : { sessionId, title, rows: stamped(rows, lastActiveAt) }
}

/** One step of a bot's chats, `LIBRARY_STEP_CHATS` at a time, as their stored rows say. A chat Hermes refuses counts as unread. */
export async function readMade({ bot, via }: { readonly bot: BotId; readonly via: Calls }, step: number, owned: Owned): Promise<Outcome<MadeRead>> {
  try {
    const listing = await chatsOf(via, (step + 1) * LIBRARY_STEP_CHATS)
    const chats = listing.chats.slice(step * LIBRARY_STEP_CHATS)
    owned(bot, chats.map(chat => chat.id))
    const made: ChatMade[] = []
    let unread = 0
    for (const chat of chats) {
      const read = await madeOf(via, chat.id, chat.title, chat.lastActiveAt)
      if (read === null) unread++
      else made.push(read)
    }
    return { ok: true, value: { chats: made, reach: listing.more ? 'more' : 'all', unread } }
  } catch (error) {
    return { ok: false, refusal: refusalOf(error) }
  }
}

/** What one chat of the bot made, from its own stored rows alone, so a file a newer chat wrote again stays this chat's too. */
export async function readChatMade({ via }: { readonly via: Calls }, sessionId: SessionId): Promise<Outcome<ChatMade>> {
  try {
    const read = await madeOf(via, sessionId, null, null)
    return read === null ? { ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't read this chat." } } : { ok: true, value: read }
  } catch (error) {
    return { ok: false, refusal: refusalOf(error) }
  }
}
