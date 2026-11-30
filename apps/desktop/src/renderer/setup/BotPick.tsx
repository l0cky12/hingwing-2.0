import { shownBot, type Bot, type BotId, type Bots, type OpenChat } from '@highwing/hermes/domain'
import { useId, useState } from 'react'
import { botIn } from '../bots/roster-view'
import { useTopic } from '../store'
import { BotChooser, startingBot } from './BotChooser'

/** The bot that Settings' per-bot pages edit. Settings holds one, so a bot picked on one page is the bot of the next. */
export interface BotPick {
  readonly bots: Bots | undefined
  /** The picked bot while the roster lists it, else the open chat's bot, else the first listed. null: no roster lists a bot. */
  readonly bot: Bot | null
  /** The bot a call to Hermes names: `bot`, or the open chat's bot while no roster lists one. null: the connection's own profile. */
  readonly target: BotId | null
  readonly choose: (bot: BotId) => void
}

export function pickOf(bots: Bots | undefined, open: OpenChat | undefined, chosen: BotId | null): Pick<BotPick, 'bot' | 'target'> {
  const bot = (chosen === null ? null : botIn(bots, chosen)) ?? startingBot(bots, open)
  return { bot, target: bot?.id ?? shownBot(open) }
}

/** Holds the pick for as long as the component that calls it stays mounted. */
export function useBotPick(): BotPick {
  const bots = useTopic('bots')
  const open = useTopic('open')
  const [chosen, choose] = useState<BotId | null>(null)
  return { bots, ...pickOf(bots, open, chosen), choose }
}

/** The row that names the picked bot and offers the others. `keeps` ends "Each bot keeps its own". Draws nothing while no roster lists a bot. */
export function BotRow({ pick, keeps }: { readonly pick: BotPick; readonly keeps: string }) {
  const id = useId()
  if (pick.bot === null) return null
  return (
    <div className="row">
      <div className="text">
        <p className="label" id={id}>Bot</p>
        <p className="desc">Each bot keeps its own {keeps}.</p>
      </div>
      <div className="control">
        <BotChooser bots={pick.bots} bot={pick.bot} labelledBy={id} onPick={pick.choose} />
      </div>
    </div>
  )
}
