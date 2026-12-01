import type { Feed } from '@highwing/hermes'
import type { SessionId } from '@highwing/hermes/domain'
import { epochOf, type Draft, type Handoff, type OnTop, type PoppedChat, type Setup } from '../ipc-contract'
import { feed } from './connection'
import type { PreferenceStore } from './preferences'

export interface RaisableWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

export interface ChatWindow extends RaisableWindow {
  isFocused(): boolean
  setAlwaysOnTop(flag: boolean): void
  close(): void
  once(event: 'closed', listener: () => void): unknown
}

export function bringForward(window: RaisableWindow): void {
  if (window.isDestroyed()) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

export interface ChatWindows {
  /** Shows the chat in its own window, made now or brought forward. */
  open(chat: PoppedChat): void
  /** The chat whose window has focus. null: none has. */
  focused(): SessionId | null
  closeAll(): void
  /** Which chats' windows stay in front of every other window, kept across launches. */
  readonly onTop: Feed<OnTop>
  keepOnTop(sessionId: SessionId, on: boolean): void
  /** Tells the main window to take the chat's draft, brings the main window forward, and closes the chat's own window. */
  handOff(sessionId: SessionId, draft: Draft): void
  readonly handoff: Feed<Handoff | null>
}

/**
 * One window per chat. `build` makes and loads a chat's window, in front of every other when `onTop`.
 * `able`: whether the window system lets an app keep a window in front.
 */
export function chatWindows(
  build: (chat: PoppedChat, onTop: boolean) => ChatWindow, kept: Pick<PreferenceStore<readonly SessionId[]>, 'get' | 'set'>, able: boolean, raiseMain: () => void
): ChatWindows {
  const shown = new Map<SessionId, ChatWindow>()
  const onTop = feed<OnTop>({ able, chats: kept.get() })
  const handoff = feed<Handoff | null>(null)
  const live = (sessionId: SessionId) => {
    const window = shown.get(sessionId)
    return window === undefined || window.isDestroyed() ? null : window
  }
  return {
    open: chat => {
      const held = live(chat.sessionId)
      if (held !== null) return bringForward(held)
      const window = build(chat, able && kept.get().includes(chat.sessionId))
      shown.set(chat.sessionId, window)
      window.once('closed', () => {
        if (shown.get(chat.sessionId) === window) shown.delete(chat.sessionId)
      })
    },
    focused: () => [...shown].find(([, window]) => !window.isDestroyed() && window.isFocused())?.[0] ?? null,
    closeAll: () => {
      for (const window of shown.values()) if (!window.isDestroyed()) window.close()
      shown.clear()
    },
    onTop,
    keepOnTop: (sessionId, on) => {
      if (!able) return
      const chats = [...kept.get().filter(id => id !== sessionId), ...(on ? [sessionId] : [])]
      kept.set(chats)
      onTop.set({ able, chats })
      live(sessionId)?.setAlwaysOnTop(on)
    },
    handOff: (sessionId, draft) => {
      handoff.set({ count: (handoff.get()?.count ?? 0) + 1, sessionId, draft })
      raiseMain()
      live(sessionId)?.close()
    },
    handoff
  }
}

/** A chat window names a session of the connection it was opened for, so a new connection closes them all. */
export function closeOnNewConnection(setup: Pick<Feed<Setup>, 'get' | 'subscribe'>, chats: Pick<ChatWindows, 'closeAll'>): () => void {
  let epoch = epochOf(setup.get())
  return setup.subscribe(next => {
    if (epochOf(next) === epoch) return
    epoch = epochOf(next)
    chats.closeAll()
  })
}
