import { shownChat, type Bots, type Link, type OpenChat, type Session, type Sidebar, type Target } from '@highwing/hermes/domain'
import type { ShortcutId, WindowCommand } from '../../ipc-contract'
import type { AsideView } from '../aside'
import { newChatIn } from '../new-chat'

export interface Scene {
  readonly sidebar: Sidebar | undefined
  readonly bots: Bots | undefined
  readonly open: OpenChat | undefined
  readonly link: Link | undefined
  readonly openSession: Session | undefined
  readonly target: Target | null
  readonly settingsOpen: boolean
  readonly draftId: string
}

/** A view of the window to show, where an action sends no command to main. */
export interface ShowView { readonly show: AsideView }

export interface ActionRow {
  readonly id: string
  readonly label: string
  readonly keys: ShortcutId | null
  readonly offer: (scene: Scene) => WindowCommand | ShowView | null
}

const view = (show: AsideView) => ({ settingsOpen }: Scene): ShowView | null => (settingsOpen ? null : { show })

export const ACTIONS: readonly ActionRow[] = [
  { id: 'new-chat', label: 'New chat', keys: 'newChat', offer: ({ open, draftId }) => newChatIn(open, draftId) },
  {
    id: 'stop', label: 'Stop', keys: null,
    offer: ({ open, openSession: session }) => {
      const shown = shownChat(open)
      const sessionId = shown?.kind === 'run' ? null : shown?.sessionId ?? null
      return sessionId !== null && session?.run.state === 'running' && session.sync.state === 'live' ? { do: 'stop', sessionId } : null
    }
  },
  { id: 'needs-you', label: 'Needs you', keys: 'needsYou', offer: view('needs-you') },
  { id: 'tasks', label: 'Tasks', keys: 'tasks', offer: view('tasks') },
  { id: 'settings', label: 'Open Settings', keys: null, offer: ({ target, settingsOpen }) => (target === null || settingsOpen ? null : { do: 'editTarget' }) },
  { id: 'reconnect', label: 'Reconnect', keys: null, offer: ({ link }) => (link?.state === 'blocked' ? { do: 'reconnect', start: false } : null) },
  {
    id: 'start-hermes', label: 'Start Hermes', keys: null,
    offer: ({ link }) => (link?.state === 'waiting' && link.why === 'not-running' ? { do: 'reconnect', start: true } : null)
  }
]
