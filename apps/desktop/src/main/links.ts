import type { Feed } from '@highwing/hermes'
import { linkIn, type HighwingLink } from '../chat-link'
import type { Intro } from '../intro'
import type { NewChatAsk } from '../ipc-contract'
import { feed, opensNow, type ConnectionOwner } from './connection'

export interface ChatLinks {
  holdLatest(argv: readonly string[]): void
  /** The new chat the latest link asks for, from when it can open until the window takes it. Only the window fills a draft. */
  readonly newChat: Feed<NewChatAsk | null>
  /** The window took ask `id`. False when a later link replaced it. */
  take(id: number): boolean
  serve(owner: Pick<ConnectionOwner, 'setup' | 'run'>, intro: Feed<Intro>, raise: () => void): () => void
}

export function chatLinks(): ChatLinks {
  let held: HighwingLink | null = null
  let asks = 0
  const newChat = feed<NewChatAsk | null>(null)
  let deliver = () => {}
  return {
    holdLatest: argv => {
      const link = linkIn(argv)
      if (link === null) return
      held = link
      deliver()
    },
    newChat,
    take: id => {
      if (newChat.get()?.id !== id) return false
      newChat.set(null)
      return true
    },
    serve: (owner, intro, raise) => {
      deliver = () => {
        if (held === null || !opensNow(owner.setup.get(), intro.get())) return
        const link = held
        held = null
        raise()
        if (link.kind === 'chat') {
          newChat.set(null)
          void owner.run({ do: 'open', ref: { kind: 'link', sessionId: link.sessionId } })
          return
        }
        newChat.set({ id: ++asks, text: link.text, bot: link.bot, title: link.title, send: link.send })
      }
      deliver()
      const stopSetup = owner.setup.subscribe(deliver)
      const stopIntro = intro.subscribe(deliver)
      return () => {
        stopSetup()
        stopIntro()
        deliver = () => {}
      }
    }
  }
}
