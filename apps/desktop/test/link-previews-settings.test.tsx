import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowCommand } from '../src/ipc-contract'

const seen = vi.hoisted(() => ({ commands: [] as unknown[], topics: {} as Record<string, unknown> }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useId: () => 'id'
}))
vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async (command: WindowCommand) => (seen.commands.push(command), { ok: true, value: undefined }),
  useTopic: (topic: string | null) => (topic === null ? undefined : seen.topics[topic])
}))

const { LinkPreviewsRow } = await import('../src/renderer/setup/Settings')

type Props = { readonly children?: ReactNode; readonly role?: string; readonly checked?: boolean; readonly onChange?: (event: { target: { checked: boolean } }) => void }

function switchIn(node: ReactNode): Props | undefined {
  if (Array.isArray(node)) return node.map(switchIn).find(Boolean)
  if (!isValidElement(node)) return undefined
  const { type, props } = node as ReactElement<Props>
  if (typeof type === 'function') return switchIn((type as (props: Props) => ReactNode)(props))
  if (type === 'input' && props.role === 'switch') return props
  return switchIn(props.children)
}
const toggle = () => switchIn(LinkPreviewsRow({ off: () => false }))!

beforeEach(() => {
  seen.commands = []
  seen.topics = {}
})

describe('the link previews switch on the Chat page of Settings', () => {
  it('is on while main has not said otherwise, and shows what main last kept', () => {
    expect(toggle().checked).toBe(true)
    seen.topics = { linkPreviews: false }
    expect(toggle().checked).toBe(false)
  })

  it('sends setLinkPreviews with the toggled value', () => {
    toggle().onChange!({ target: { checked: false } })
    toggle().onChange!({ target: { checked: true } })
    expect(seen.commands).toEqual([{ do: 'setLinkPreviews', linkPreviews: false }, { do: 'setLinkPreviews', linkPreviews: true }])
  })
})
