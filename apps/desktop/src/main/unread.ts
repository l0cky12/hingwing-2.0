import { NOTHING_UNREAD, type BotId, type SessionId, type Unread } from '@highwing/hermes/domain'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, open, rename } from 'node:fs/promises'
import { join } from 'node:path'

export const UNREAD_DIR = 'unread'
const VERSION = 1

export interface UnreadStore {
  /** What was unread on a connection. Read at once: a Hermes opens with it. */
  load(place: string): Unread
  /** Applied in call order. */
  keep(place: string, unread: Unread): void
  /** Resolves once every `keep` so far has reached the disk or failed. */
  settled(): Promise<void>
}

const isName = (value: unknown): value is string => typeof value === 'string' && value !== ''

/**
 * A row or a name this build cannot read is dropped, and the rest are kept. A file with no `marked`, as builds before the
 * hand mark wrote, has none.
 */
export function readUnread(text: string): Unread {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return NOTHING_UNREAD
  }
  if (raw === null || typeof raw !== 'object') return NOTHING_UNREAD
  const { version, chats, marked } = raw as { readonly version?: unknown; readonly chats?: unknown; readonly marked?: unknown }
  if (version !== VERSION || !Array.isArray(chats)) return NOTHING_UNREAD
  return {
    chats: chats.flatMap((row: unknown) => {
      const { chat, bot } = (row ?? {}) as { readonly chat?: unknown; readonly bot?: unknown }
      return isName(chat) && isName(bot) ? [{ chat: chat as SessionId, bot: bot as BotId }] : []
    }),
    marked: Array.isArray(marked) ? marked.filter(isName).map(bot => bot as BotId) : []
  }
}

const fileOf = (dir: string, place: string) => join(dir, `${createHash('sha256').update(place).digest('hex').slice(0, 32)}.json`)

async function write(file: string, { chats, marked }: Unread): Promise<void> {
  const temp = await open(`${file}.tmp`, 'w', 0o600)
  try {
    await temp.writeFile(`${JSON.stringify({ version: VERSION, chats: chats.map(({ chat, bot }) => ({ chat, bot })), marked })}\n`)
    await temp.sync()
  } finally {
    await temp.close()
  }
  await rename(`${file}.tmp`, file)
}

/** `place` names a connection, so two Hermes never share one. */
export function unreadStore(dir: string): UnreadStore {
  let chain: Promise<void> = Promise.resolve()
  /** What each place was last given, which a write still on its way has not put on the disk. */
  const kept = new Map<string, Unread>()
  return {
    load: place => {
      const held = kept.get(place)
      if (held !== undefined) return held
      try {
        return readUnread(readFileSync(fileOf(dir, place), 'utf8'))
      } catch {
        return NOTHING_UNREAD
      }
    },
    keep(place, unread) {
      kept.set(place, unread)
      chain = chain.then(async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        await write(fileOf(dir, place), unread)
      }).catch((error: unknown) => console.error('Highwing could not keep what is unread:', error))
    },
    settled: () => chain
  }
}
