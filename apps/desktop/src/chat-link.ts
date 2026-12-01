import type { BotId, SessionId } from '@highwing/hermes/domain'

const PREFIX = 'highwing://chat/'
const MINTED_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
/** Hermes's own rule for a profile name (hermes_constants.py `PROFILE_ID_RE`). */
const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
const NEW_KEYS = ['text', 'bot', 'title', 'send'] as const
/** Controls other than tab and newline, and the bidi marks that could make the text read in another order than it is sent. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/g

export const NEW_TEXT_MAX = 100_000
export const NEW_TITLE_MAX = 80

/** A new chat a link asks for. Nothing in it is sent until the user presses Send. */
export interface NewChatLink {
  readonly text: string
  /** null: the bot on screen. */
  readonly bot: BotId | null
  /** Names the chat once its first message makes it. */
  readonly title: string | null
  /** The link asks to send, so the window shows the text and asks first. */
  readonly send: boolean
}

export type HighwingLink =
  | { readonly kind: 'chat'; readonly sessionId: SessionId }
  | ({ readonly kind: 'new' } & NewChatLink)

export const chatLink = (sessionId: SessionId): string => `${PREFIX}${sessionId}`

const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** At most `max` UTF-16 units, cut between two characters as the user sees them. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text
  let end = 0
  for (const { index, segment } of segments.segment(text)) {
    if (index + segment.length > max) break
    end = index + segment.length
  }
  return text.slice(0, end)
}

function newChat(url: URL): HighwingLink | null {
  if (url.pathname !== '' && url.pathname !== '/') return null
  const { searchParams: query } = url
  if (NEW_KEYS.some(key => query.getAll(key).length > 1)) return null
  const bot = query.get('bot')
  if (bot !== null && !PROFILE_NAME.test(bot)) return null
  const text = (query.get('text') ?? '').replace(/\r\n?/g, '\n').replace(UNSEEN, '').trim()
  const title = cut((query.get('title') ?? '').replace(UNSEEN, '').replace(/\s+/g, ' ').trim(), NEW_TITLE_MAX).trim()
  return {
    kind: 'new',
    text: cut(text, NEW_TEXT_MAX),
    bot: bot as BotId | null,
    title: title === '' ? null : title,
    send: query.get('send') === '1'
  }
}

function chat(url: URL, text: string): HighwingLink | null {
  if (url.search !== '') return null
  const id = url.pathname.slice(1)
  // `href` differs from the text when parsing changed it, as `chat/a/../b` becomes `chat/b`.
  return url.pathname.startsWith('/') && MINTED_ID.test(id) && url.href === text ? { kind: 'chat', sessionId: id as SessionId } : null
}

/** Any app or web page can open a link, so anything odd about one makes it name nothing. */
export function parseLink(text: string): HighwingLink | null {
  const url = URL.parse(text)
  if (url === null || !text.startsWith('highwing://') || url.username !== '' || url.password !== '' || url.port !== '' || text.includes('#')) return null
  if (url.host === 'chat') return chat(url, text)
  return url.host === 'new' ? newChat(url) : null
}

/** Chromium puts its own switches around the link, so no place in it is assumed. */
export function linkIn(argv: readonly string[]): HighwingLink | null {
  for (const arg of argv) {
    const link = parseLink(arg)
    if (link !== null) return link
  }
  return null
}
