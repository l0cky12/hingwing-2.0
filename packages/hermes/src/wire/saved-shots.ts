/**
 * The screenshots a chat's own `computer_use` steps saved, as Hermes stored their results. The rows `session.resume` sends
 * keep no step result, but `GET /api/sessions/{id}/messages` (hermes_cli/web_routers/sessions.py:803-848) sends each stored
 * tool row with its `tool_name` and its `content`, so a reopened chat can still name the exact files its steps made.
 */
import type { BotId } from '../domain/bots'
import type { SessionId } from '../domain/session'
import type { CallHermes } from './link'

export interface StoredChat { readonly sessionId: SessionId; readonly bot: BotId | null }

export const messagesPath = (id: SessionId) => `/api/sessions/${encodeURIComponent(id)}/messages`
export const SAVED_SHOTS_MS = 30_000

/** Where and under what name `_persist_capture_image` keeps a capture's copy (tools/computer_use/tool.py:805-810). */
const SHOT_FILE = /[\\/]cache[\\/]images[\\/]computer_use_[0-9a-f]{32}\.(?:png|jpg)$/
const CLIMBS = /(?:^|[\\/])\.\.(?:[\\/]|$)/
const COUNT_LINE = /^\d+ interactable element\(s\):$/
const NOTE = /^ {2}\(.*\)$/
const SAVED_NOTE = /^ {2}\(shareable screenshot saved to (.+)\)$/
export const PAGE_ROWS = 500
export const MOST_PAGES = 40
/** A page of 500 real rows came to about 0.8 MB. A page past this is refused, so a walk never holds more. */
export const PAGE_BYTES = 16 * 1024 * 1024

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * The summary's first line carries the `app` the model asked for as it was written, and its elements carry labels from the screen
 * (`_capture_summary_lines`, tool.py:617). Hermes writes one element count, then its notes, then the elements, so the save note
 * counts only when the summary holds one count line and one save note, and that note is among the notes right after the count.
 * Text posing as either adds a second, or sits before the count or after an element.
 */
function savedNote(summary: string): string | null {
  const lines = summary.split('\n')
  const counts = lines.flatMap((line, at) => (COUNT_LINE.test(line) ? [at] : []))
  const saved = lines.filter(line => SAVED_NOTE.test(line))
  if (counts.length !== 1 || saved.length !== 1) return null
  for (const line of lines.slice(counts[0]! + 1)) {
    if (!NOTE.test(line)) return null
    const path = SAVED_NOTE.exec(line)?.[1]
    if (path !== undefined) return path
  }
  return null
}

export const isShotPath = (path: string) => SHOT_FILE.test(path) && !CLIMBS.test(path)

/**
 * A text capture is JSON with `screenshot_path` (tool.py:640-649), and an image capture is stored as its summary. A model that
 * takes no images is sent the summary as JSON `text_summary` (agent/vision_message_prep.py:237-247).
 */
export function savedShotOf(content: unknown): string | null {
  if (typeof content !== 'string') return null
  const json = parsed(content)
  const path = !isObject(json) ? savedNote(content) : typeof json.text_summary === 'string' ? savedNote(json.text_summary) : json.screenshot_path
  return typeof path === 'string' && isShotPath(path) ? path : null
}

const savedBy = (row: unknown) => (isObject(row) && row.role === 'tool' && row.tool_name === 'computer_use' ? savedShotOf(row.content) : null)

/**
 * Every screenshot a stored `computer_use` step of the chat saved. Pages back from the newest rows, the ones a compaction folded
 * away included, as a reopened chat shows them, until the chat ends. It stops after `MOST_PAGES`, the 20,000 rows Hermes resumes
 * at most (storage_limits.py:3). Rejects when Hermes cannot be asked, or answers a page without its rows, so a failed walk is
 * never taken for a chat that saved nothing.
 */
export async function savedShots(call: CallHermes, { sessionId, bot }: StoredChat): Promise<ReadonlySet<string>> {
  const saved = new Set<string>()
  for (let page = 0; page < MOST_PAGES; page++) {
    const query = new URLSearchParams({ inline_images: 'false', include_compacted: 'true', order: 'latest', limit: String(PAGE_ROWS), offset: String(page * PAGE_ROWS) })
    const { status, body } = await call({ method: 'GET', path: `${messagesPath(sessionId)}?${query}`, profile: bot, ms: SAVED_SHOTS_MS, maxBytes: PAGE_BYTES })
    if (status !== 200 || !isObject(body) || !Array.isArray(body.messages)) throw new Error(`Hermes did not send the chat's stored rows (${status}).`)
    for (const row of body.messages) {
      const path = savedBy(row)
      if (path !== null) saved.add(path)
    }
    if (body.messages.length < PAGE_ROWS) break
  }
  return saved
}
