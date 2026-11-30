import type { Shown, Target } from '@highwing/hermes/domain'
import { useEffect, useMemo, useRef } from 'react'
import { epochOf, type Accent, type PoppedChat } from '../ipc-contract'
import { useAccentOnRoot, useAppearance } from './App'
import { useRetryPicturesOnceOnline } from './bots/pictures'
import { Chat } from './chat/Chat'
import { TypesetMath } from './chat/text'
import { accentTone, toneOfBot } from './chrome/accent'
import { Banner, ChatBar, useChatName } from './chrome/Chrome'
import { Epoch, useTopic } from './store'

function PoppedScreen({ chat, accent, target }: { readonly chat: Shown; readonly accent: Accent; readonly target: Target | null }) {
  const bar = useRef<HTMLElement>(null)
  const link = useTopic('link')
  const { name } = useChatName(chat)
  useRetryPicturesOnceOnline(link?.state === 'online')
  useAccentOnRoot(accentTone(accent, toneOfBot(useTopic('bots'), chat.bot)))
  useEffect(() => {
    document.title = name ?? 'Highwing'
  }, [name])
  return (
    <div className="window" data-popped>
      <div className="screen">
        <div className="top">
          <ChatBar bar={bar} shown={chat} group={null} target={target} />
          {link !== undefined && <Banner link={link} target={target} />}
        </div>
        <Chat chat={chat} main={null} />
      </div>
    </div>
  )
}

/**
 * A chat in a window of its own. It shows that chat whatever the main window opens, and leaves the sidebars,
 * palette, toasts, sounds and shortcuts to the main window, so nothing is drawn or played twice.
 */
export function PoppedOut({ chat }: { readonly chat: PoppedChat }) {
  const setup = useTopic('setup')
  const accent = useTopic('accent')
  const appearance = useTopic('appearance')
  const shown = useMemo((): Shown => ({ kind: 'chat', ...chat }), [chat])
  useAppearance(appearance)
  if (setup === undefined || accent === undefined || appearance === undefined) return null
  const target = setup.at === 'pinned' ? null : setup.live?.target ?? null
  return (
    <TypesetMath value={appearance.math}>
      <Epoch value={epochOf(setup)}>
        <PoppedScreen key={epochOf(setup)} chat={shown} accent={accent} target={target} />
      </Epoch>
    </TypesetMath>
  )
}
