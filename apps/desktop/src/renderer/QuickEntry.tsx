import { type AttachmentId, type BotId, type Bots, type CommandOutcome, type OpenChat } from '@highwing/hermes/domain'
import { useEffect, useRef, useState } from 'react'
import { epochOf } from '../ipc-contract'
import { useAccentOnRoot, useAppearance } from './App'
import { BotMenu } from './bots/BotPicker'
import { botIn } from './bots/roster-view'
import { useRetryPicturesOnceOnline } from './bots/pictures'
import { accentTone, toneOfBot } from './chrome/accent'
import { Composer } from './composer/Composer'
import type { DraftSlot } from './composer/drafts'
import { Epoch, run, useTopic } from './store'

/** One draft for the box, with no bot, so the main window's per-bot draft marks never count it. */
const SLOT: NonNullable<DraftSlot> = { key: 'quick', bot: null }
const NO_BOT: CommandOutcome<string | null> = { ok: false, refusal: { kind: 'rejected', message: 'Choose a bot first.' } }
const hide = () => window.highwing.quickEntry({ do: 'hide' })
const noop = () => {}

/** The bot a person picked while it is still listed, else the default bot. */
const botOf = (bots: Bots | undefined, picked: BotId | null): BotId | null =>
  picked !== null && botIn(bots, picked) !== null ? picked : bots?.state === 'listed' ? bots.roster.featured?.id ?? null : null

function QuickBox() {
  const bots = useTopic('bots')
  const link = useTopic('link')
  const accent = useTopic('accent')
  const [picked, setPicked] = useState<BotId | null>(null)
  const bot = botOf(bots, picked)
  const online = link?.state === 'online'
  const box = useRef<HTMLTextAreaElement>(null)
  useRetryPicturesOnceOnline(online)
  useAccentOnRoot(accent === undefined ? null : accentTone(accent, toneOfBot(bots, bot)))

  useEffect(() => {
    const focus = () => box.current?.focus()
    // Escape anywhere the page left it unhandled, as a menu that closes on its own Escape does not.
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) hide()
    }
    window.addEventListener('focus', focus)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('focus', focus)
      window.removeEventListener('keydown', escape)
    }
  }, [])

  const send = async (text: string, attachments: readonly AttachmentId[]): Promise<CommandOutcome<string | null>> => {
    if (bot === null) return NO_BOT
    const draftId = crypto.randomUUID()
    const outcome = await run({ do: 'start', chat: { kind: 'new', bot, draftId, sessionId: null }, text, attachments })
    if (outcome.ok) window.highwing.quickEntry({ do: 'sent', bot, draftId })
    return outcome
  }
  const open: OpenChat = { shown: bot === null ? null : { kind: 'new', bot, draftId: SLOT.key, sessionId: null }, opening: null, missing: null }

  return (
    <main className="quick-entry" aria-label="Quick entry">
      <header className="quick-entry-head">
        <h1>New task for</h1>
        <BotMenu bots={bots} open={open} refused={null} onPick={setPicked} />
        {link !== undefined && !online && <p className="quick-entry-note" role="status">Highwing isn't connected to Hermes right now.</p>}
      </header>
      <Composer
        slot={SLOT} bot={bot} inputRef={box} autoFocus canSend={online && bot !== null} canAttach={online} showStop={false}
        onSend={send} onStop={noop} onInput={noop}
      />
    </main>
  )
}

/** The quick entry box: pick a bot, type or paste a task, send it to a new chat. Escape hides it and keeps what was typed. */
export function QuickEntry() {
  const setup = useTopic('setup')
  const appearance = useTopic('appearance')
  useAppearance(appearance)
  useEffect(() => {
    document.title = 'Quick entry'
  }, [])
  if (setup === undefined || appearance === undefined) return null
  return (
    <Epoch value={epochOf(setup)}>
      <QuickBox key={epochOf(setup)} />
    </Epoch>
  )
}
