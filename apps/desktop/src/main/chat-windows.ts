import type { Feed } from '@highwing/hermes'
import type { SessionId } from '@highwing/hermes/domain'
import { epochOf, type PoppedChat, type Setup } from '../ipc-contract'

export interface RaisableWindow {
  isDestroyed(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

export interface ChatWindow extends RaisableWindow {
  isFocused(): boolean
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
}

/** One window per chat. `build` makes and loads a chat's window. */
export function chatWindows(build: (chat: PoppedChat) => ChatWindow): ChatWindows {
  const shown = new Map<SessionId, ChatWindow>()
  return {
    open: chat => {
      const held = shown.get(chat.sessionId)
      if (held !== undefined && !held.isDestroyed()) return bringForward(held)
      const window = build(chat)
      shown.set(chat.sessionId, window)
      window.once('closed', () => {
        if (shown.get(chat.sessionId) === window) shown.delete(chat.sessionId)
      })
    },
    focused: () => [...shown].find(([, window]) => !window.isDestroyed() && window.isFocused())?.[0] ?? null,
    closeAll: () => {
      for (const window of shown.values()) if (!window.isDestroyed()) window.close()
      shown.clear()
    }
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
