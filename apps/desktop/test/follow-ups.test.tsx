import { sendPlan, type BusyMode, type Generation, type SessionContent, type TurnId } from '@highwing/hermes/domain'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowCommand } from '../src/ipc-contract'

const seen = vi.hoisted(() => ({ commands: [] as unknown[], topics: {} as Record<string, unknown> }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useId: () => 'id',
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))
vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async (command: WindowCommand) => (seen.commands.push(command), { ok: true, value: undefined }),
  useTopic: (topic: string | null) => (topic === null ? undefined : seen.topics[topic])
}))

const { busyHint, oppositeOf } = await import('../src/renderer/composer/busy')
const { sendsOpposite } = await import('../src/renderer/keys')
const { RowText } = await import('../src/renderer/setup/AppearanceRows')
const { FollowUpRow } = await import('../src/renderer/setup/FollowUps')
const { settingsViewOf } = await import('../src/renderer/setup/settings-view')

interface Props {
  readonly children?: ReactNode
  readonly value?: string
  readonly disabled?: boolean
  readonly desc?: string
  readonly reset?: (() => void) | null
  readonly onChange?: (event: { target: { value: string } }) => void
}

function find(node: ReactNode, match: (element: ReactElement<Props>) => boolean): ReactElement<Props> | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, match)).find(Boolean)
  if (!isValidElement(node)) return undefined
  const element = node as ReactElement<Props>
  return match(element) ? element : find(element.props.children, match)
}

const row = () => FollowUpRow({ off: () => false })
const select = () => find(row(), element => element.type === 'select')
const text = () => find(row(), element => element.type === RowText)!.props
const options = () => (find(row(), element => element.type === 'select')!.props.children as ReactElement<{ value: string }>[]).map(option => option.props.value)

const SESSION = 's1'
const running = (busy: BusyMode | null): Pick<SessionContent, 'run' | 'requests' | 'tuning'> => ({
  run: { state: 'running', generation: 2 as Generation, stop: 'none', turn: { id: 't1' as TurnId, request: null, began: null, items: [], announced: null } },
  requests: [],
  tuning: { reasoning: null, busy, effort: null, fast: null, yolo: null, approvals: null }
})
const opened = (busy: BusyMode | null, sync = 'live') => {
  seen.topics = {
    open: { shown: { kind: 'chat', bot: 'research', sessionId: SESSION }, opening: null, missing: null },
    [`session:${SESSION}`]: { ...running(busy), sync: { state: sync } },
    sendKey: 'enter'
  }
}

beforeEach(() => {
  seen.commands = []
  seen.topics = {}
})

describe('the Chat page of Settings', () => {
  it('lists Follow-up behavior first on the Chat page, and finds it by busy, steer and queue', () => {
    expect([...settingsViewOf('chat', '', 'idle').rows]).toEqual(['follow-up', 'link-previews'])
    for (const word of ['busy', 'steer', 'queue', 'interrupt', 'follow-up']) expect(settingsViewOf('chat', word, 'idle').rows.has('follow-up'), word).toBe(true)
  })

  it('offers Queue, Steer and Interrupt, and shows the open chat\'s mode', () => {
    opened('interrupt')
    expect(options()).toEqual(['queue', 'steer', 'interrupt'])
    expect(select()!.props.value).toBe('interrupt')
  })

  it('shows Queue while Hermes has not said, as the composer does', () => {
    opened(null)
    expect(select()!.props.value).toBe('queue')
  })

  it.each<BusyMode>(['steer', 'interrupt', 'queue'])('sends the tune /busy %s sends, for the open chat', to => {
    opened(to === 'queue' ? 'steer' : 'queue')
    select()!.props.onChange!({ target: { value: to } })
    expect(seen.commands).toEqual([{ do: 'tune', sessionId: SESSION, set: 'busy', to }])
  })

  it('resets to Queue, and offers no reset while the chat queues', () => {
    opened('steer')
    text().reset!()
    expect(seen.commands).toEqual([{ do: 'tune', sessionId: SESSION, set: 'busy', to: 'queue' }])
    opened('queue')
    expect(text().reset).toBeNull()
  })

  it('says it changes the open chat only, and names the key that does the opposite', () => {
    opened('queue')
    expect(text().desc).toBe(`A message you send while the bot works waits for its turn to end. Press Ctrl+Enter to steer with one message instead. Changes the open chat only.`)
    opened('interrupt')
    expect(text().desc).toBe(`A message you send while the bot works stops its current step to be read. Press Ctrl+Enter to queue one message instead. Changes the open chat only.`)
  })

  it('names Shift with the chord where that chord sends', () => {
    opened('steer')
    seen.topics = { ...seen.topics, sendKey: 'modEnter' }
    expect(text().desc).toContain(`Press Ctrl+Shift+Enter to queue one message instead.`)
  })

  it('holds the dropdown while the chat is not live, and asks for a chat when none is open', () => {
    opened('steer', 'offline')
    expect(select()!.props.disabled).toBe(true)
    expect(text().reset).toBeNull()
    seen.topics = {}
    expect(select()).toBeUndefined()
    expect(text().desc).toBe('Open a chat to choose what it does with a message you send while its bot works.')
  })
})

describe('the composer after a change in Settings', () => {
  it.each([['queue', 'submit', 'Hermes is working. This waits until it finishes.'], ['steer', 'steer', 'Hermes is working. It reads this after its current step.'], ['interrupt', 'redirect', 'Hermes is working. It stops this step to read this.']] as const)(
    'plans a send while a turn runs, and says so under the box, in %s mode', (busy, by, hint) => {
      const plan = sendPlan(running(busy), []).by
      expect(plan).toBe(by)
      expect(busyHint(plan, 'use the staging db', [], null)).toBe(hint)
    })
})

describe('the opposite send key', () => {
  const press = (more: Partial<KeyboardEvent>) => ({ key: 'Enter', code: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...more })
  const mod = navigator.userAgent.includes('Mac') ? { metaKey: true } : { ctrlKey: true }

  it('steers when the chat queues, and queues when it steers or interrupts', () => {
    expect(oppositeOf('queue')).toBe('steer')
    expect(oppositeOf('steer')).toBe('queue')
    expect(oppositeOf('interrupt')).toBe('queue')
  })

  it(`is Ctrl+Enter where Enter sends, and adds Shift where Ctrl+Enter sends`, () => {
    expect(sendsOpposite(press(mod), 'enter')).toBe(true)
    expect(sendsOpposite(press({ ...mod, shiftKey: true }), 'enter')).toBe(false)
    expect(sendsOpposite(press(mod), 'modEnter')).toBe(false)
    expect(sendsOpposite(press({ ...mod, shiftKey: true }), 'modEnter')).toBe(true)
    expect(sendsOpposite(press({}), 'enter')).toBe(false)
    expect(sendsOpposite(press({ ...mod, altKey: true }), 'enter')).toBe(false)
  })
})
