import { homeBotOf, waitingIn, type Attention, type Bot, type Bots, type ChatAttention } from '@highwing/hermes/domain'
import { botIn } from '../bots/roster-view'
import { named } from '../chats/chat-list'

export interface WaitRow extends Pick<ChatAttention, 'chat' | 'bot' | 'held'> {
  /** The bot to draw. A chat no bot owns is the default bot's, as a chat of the socket's own profile is. null while no roster names one. */
  readonly face: Bot | null
  readonly title: string
  readonly waited: string
}

export const NOTHING_WAITS = 'Nothing is waiting on you.'
export const OTHER_CHATS_UNSEEN = 'This Hermes can’t list the chats that wait in the background, so a wait in a chat you haven’t opened doesn’t show here.'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function waitedWords(since: number | null, now: number): string {
  if (since === null) return 'Waiting'
  const waited = Math.max(0, now - since)
  if (waited < MINUTE) return 'Waiting under a minute'
  if (waited < HOUR) return `Waiting ${Math.floor(waited / MINUTE)} min`
  if (waited < DAY) return `Waiting ${Math.floor(waited / HOUR)} h`
  const days = Math.floor(waited / DAY)
  return `Waiting ${days} ${days === 1 ? 'day' : 'days'}`
}

export function waitRows(attention: Attention, bots: Bots | undefined, now: number): readonly WaitRow[] {
  const home = bots === undefined ? null : homeBotOf(bots)
  return waitingIn(attention).map(({ chat, bot, held, title, since }) => {
    const owner = bot ?? home
    return { chat, bot, held, face: owner === null ? null : botIn(bots, owner), title: named(title), waited: waitedWords(since, now) }
  })
}

export const needsYouLabel = (count: number): string =>
  count === 0 ? 'Needs you, nothing waiting' : `Needs you, ${count} ${count === 1 ? 'chat' : 'chats'} waiting`

export const badgeOf = (count: number): string | null => (count === 0 ? null : count > 99 ? '99+' : String(count))
