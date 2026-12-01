import { isValidElement, type ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowCommand } from '../src/ipc-contract'

const seen = vi.hoisted(() => ({ commands: [] as unknown[], topics: {} as Record<string, unknown> }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))
vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async (command: WindowCommand) => (seen.commands.push(command), { ok: true, value: undefined }),
  useTopic: (topic: string | null) => (topic === null ? undefined : seen.topics[topic])
}))

const { HideChatListButton, ShowChatListButton } = await import('../src/renderer/chats/ChatListToggle')

type Button = { readonly 'aria-label': string; readonly title: string; readonly onClick: () => void }
const buttonOf = (element: ReactElement | null) => (isValidElement(element) ? (element.props as Button) : null)

beforeEach(() => {
  seen.commands = []
  seen.topics = {}
})

describe('the chat list buttons', () => {
  it('hides the list from the column’s heading, naming Ctrl+B', () => {
    const button = buttonOf(HideChatListButton())!
    expect(button['aria-label']).toBe('Hide chat list')
    expect(button.title).toBe('Hide chat list (Ctrl+B)')
    button.onClick()
    expect(seen.commands).toEqual([{ do: 'setChatList', list: 'hidden' }])
  })

  it('shows the list from the top bar only in chat mode with the list hidden', () => {
    seen.topics = { mode: 'chats', chatList: 'shown' }
    expect(ShowChatListButton()).toBeNull()
    seen.topics = { mode: 'bots', chatList: 'hidden' }
    expect(ShowChatListButton()).toBeNull()
    seen.topics = { mode: 'chats', chatList: 'hidden' }
    const button = buttonOf(ShowChatListButton())!
    expect(button['aria-label']).toBe('Show chat list')
    expect(button.title).toBe('Show chat list (Ctrl+B)')
    button.onClick()
    expect(seen.commands).toEqual([{ do: 'setChatList', list: 'shown' }])
  })
})
