import type { BotId, SessionId } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import { poppedChatOf, poppedQuery, type PoppedChat, type Setup } from '../src/ipc-contract'
import { chatWindows, closeOnNewConnection, type ChatWindow } from '../src/main/chat-windows'
import { feed } from '../src/main/connection'

const STORY: PoppedChat = { sessionId: 'story-1' as SessionId, bot: 'research' as BotId }
const PLAN: PoppedChat = { sessionId: 'plan-2' as SessionId, bot: null }

function fakeWindow(chat: PoppedChat) {
  const said: string[] = []
  let closed: (() => void) | null = null
  let destroyed = false
  let minimized = false
  let focused = false
  const window: ChatWindow = {
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    isFocused: () => focused,
    restore: () => { said.push('restore'); minimized = false },
    show: () => void said.push('show'),
    focus: () => { said.push('focus'); focused = true },
    close: () => { said.push('close'); destroyed = true; closed?.() },
    once: (_event, listener) => (closed = listener)
  }
  return {
    chat, window, said,
    minimize: () => void (minimized = true),
    blur: () => void (focused = false),
    closeByUser: () => { destroyed = true; closed?.() }
  }
}

function registry() {
  const built: ReturnType<typeof fakeWindow>[] = []
  const windows = chatWindows(chat => {
    const made = fakeWindow(chat)
    built.push(made)
    return made.window
  })
  return { windows, built }
}

describe('chatWindows', () => {
  it('makes one window per chat, and brings a minimized one back instead of making a second', () => {
    const { windows, built } = registry()
    windows.open(STORY)
    windows.open(PLAN)
    expect(built.map(made => made.chat)).toEqual([STORY, PLAN])
    built[0]!.minimize()
    windows.open({ ...STORY })
    expect(built).toHaveLength(2)
    expect(built[0]!.said).toEqual(['restore', 'show', 'focus'])
  })

  it('makes the window again once the user closed it', () => {
    const { windows, built } = registry()
    windows.open(STORY)
    built[0]!.closeByUser()
    windows.open(STORY)
    expect(built).toHaveLength(2)
    expect(built[1]!.said, 'a new window is not raised as if it were the old one').toEqual([])
  })

  it('names the chat whose window has focus', () => {
    const { windows, built } = registry()
    expect(windows.focused()).toBeNull()
    windows.open(STORY)
    windows.open(PLAN)
    windows.open(PLAN)
    expect(windows.focused()).toBe(PLAN.sessionId)
    built[1]!.blur()
    expect(windows.focused()).toBeNull()
  })

  it('closes every window, and opens each chat afresh after', () => {
    const { windows, built } = registry()
    windows.open(STORY)
    windows.open(PLAN)
    windows.closeAll()
    expect(built.map(made => made.said)).toEqual([['close'], ['close']])
    windows.open(STORY)
    expect(built).toHaveLength(3)
  })
})

describe('a chat window query', () => {
  it('names the same chat in the window it loads', () => {
    for (const chat of [STORY, PLAN]) expect(poppedChatOf(`?${new URLSearchParams(poppedQuery(chat))}`)).toEqual(chat)
  })

  it('names no chat for the main window, or for a blank one', () => {
    expect(poppedChatOf('')).toBeNull()
    expect(poppedChatOf('?bot=research')).toBeNull()
    expect(poppedChatOf('?chat=%20')).toBeNull()
  })

  it('reads a blank bot as a chat with none', () => {
    expect(poppedChatOf('?chat=story-1&bot=')).toEqual({ sessionId: 'story-1', bot: null })
  })
})

describe('chat windows across connections', () => {
  const on = (epoch: number) => ({ at: 'chat', live: { epoch } }) as unknown as Setup
  const editing = (epoch: number) => ({ at: 'form', live: { epoch }, notice: null }) as unknown as Setup

  it('stay open while the same connection is live, and close when another one is', () => {
    const setup = feed(on(1))
    let closed = 0
    const stop = closeOnNewConnection(setup, { closeAll: () => void closed++ })
    setup.set(editing(1))
    setup.set(on(1))
    expect(closed).toBe(0)
    setup.set(on(2))
    expect(closed).toBe(1)
    stop()
    setup.set(on(3))
    expect(closed).toBe(1)
  })
})
