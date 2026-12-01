import { botsIn, shownBot, type BotId, type Bots, type OpenChat } from '@highwing/hermes/domain'
import type { NewChatAsk, WindowCommand } from '../ipc-contract'

export const newChatIn = (open: OpenChat | undefined, draftId: string): Extract<WindowCommand, { readonly do: 'open' }> =>
  ({ do: 'open', ref: { kind: 'new', bot: shownBot(open), draftId } })

/** Where a link's new chat opens. `draftId`: the unstarted new chat already shown in that bot, which the link fills rather than replaces. */
export type LinkPlace =
  | { readonly at: 'wait' }
  | { readonly at: 'missing' }
  | { readonly at: 'open'; readonly bot: BotId | null; readonly draftId: string | null }

/** A link that names a bot waits for the roster. A roster this Hermes won't give can't hold the bot, so the link opens nothing. */
export function linkPlace(ask: Pick<NewChatAsk, 'bot'>, bots: Bots | undefined, open: OpenChat): LinkPlace {
  if (ask.bot !== null && (bots === undefined || bots.state === 'loading' || bots.state === 'offline')) return { at: 'wait' }
  if (ask.bot !== null && (bots?.state !== 'listed' || !botsIn(bots.roster).some(bot => bot.id === ask.bot))) return { at: 'missing' }
  const bot = ask.bot ?? shownBot(open)
  const { shown } = open
  return { at: 'open', bot, draftId: shown?.kind === 'new' && shown.sessionId === null && shown.bot === bot ? shown.draftId : null }
}
