import type { BotId, GroupId, OpenChat, SessionId } from '@highwing/hermes/domain'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fact, listed } from './support/bots'

const store = vi.hoisted(() => ({ values: {} as Record<string, unknown>, ran: [] as unknown[] }))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))
vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async (command: unknown) => (store.ran.push(command), { ok: true, value: undefined }),
  useTopic: (topic: string | null) => (topic === null ? undefined : store.values[topic])
}))

const { TopBar } = await import('../src/renderer/chrome/Chrome')
const { SidePanel } = await import('../src/renderer/panel/SidePanel')
const { TABS } = await import('../src/renderer/panel/tabs')
const room = await import('../src/renderer/beside/room')
const { showComputer } = await import('../src/renderer/computer/computer-model')
const { BesideRoom } = await import('../src/renderer/beside/Beside')

const RAE = 'rae' as BotId
const CHAT = 'local-0302' as SessionId
const open = (shown: OpenChat['shown']): OpenChat => ({ shown, opening: null, missing: null })
const CLOSE_PREVIEW = { do: 'closePreview' }

beforeEach(() => {
  room.holdBeside(null)
  store.ran = []
  store.values = { open: open({ kind: 'chat', bot: RAE, sessionId: CHAT }), bots: listed(fact('rae', 'Rae')), [`session:${CHAT}`]: { title: 'Notes', cwd: null, history: [] } }
})

describe("the side panel's tabs", () => {
  it('takes every file under panel/tabs, each with an id and a place of its own, in strip order', () => {
    const files = import.meta.glob<{ readonly tab?: unknown }>('../src/renderer/panel/tabs/*.tsx', { eager: true })
    expect(Object.values(files).every(file => file.tab !== undefined), 'each file exports its tab').toBe(true)
    expect(TABS).toHaveLength(Object.keys(files).length)
    expect(new Set(TABS.map(tab => tab.id)).size).toBe(TABS.length)
    expect(new Set(TABS.map(tab => tab.order)).size).toBe(TABS.length)
    expect(TABS.map(tab => tab.order)).toEqual(TABS.map(tab => tab.order).toSorted((a, b) => a - b))
  })

  it('ships In this chat first, for a chat a message made in a bot', () => {
    const [first] = TABS
    expect(first?.label).toBe('In this chat')
    expect(first?.applies({ bot: RAE, sessionId: CHAT, cwd: null })).toBe(true)
    expect(first?.applies({ bot: RAE, sessionId: null, cwd: null }), 'no message yet').toBe(false)
    expect(first?.applies({ bot: null, sessionId: CHAT, cwd: null }), 'a Hermes that names no bot').toBe(false)
  })
})

describe('the room beside the chat', () => {
  it('holds one thing at a time, and a page that leaves it closes in main', () => {
    room.pagePreviewed('http://localhost:5173/')
    expect(room.roomNow().holds).toBe('preview')
    room.holdBeside('panel')
    expect(room.roomNow().holds).toBe('panel')
    expect(store.ran).toEqual([CLOSE_PREVIEW])
    room.pagePreviewed(null)
    expect(room.roomNow().holds, "main closing the page it was asked to close leaves the panel up").toBe('panel')
    showComputer(true)
    expect(room.roomNow().holds).toBe('screen')
    expect(store.ran, 'only a page closes in main').toEqual([CLOSE_PREVIEW])
  })

  it('gives the room to a page main opens, and back to the chat when main closes it', () => {
    room.holdBeside('panel')
    room.pagePreviewed('http://localhost:5173/')
    expect(room.roomNow().holds).toBe('preview')
    room.pagePreviewed(null)
    expect(room.roomNow().holds).toBe(null)
  })

  it('leaves the panel up when the screen view, which does not hold the room, is closed', () => {
    room.holdBeside('panel')
    showComputer(false)
    expect(room.roomNow().holds).toBe('panel')
  })

  it('remembers the tab used last while the panel is shut', () => {
    room.showTab('in-this-chat')
    room.holdBeside(null)
    room.holdBeside('panel')
    expect(room.roomNow()).toEqual({ holds: 'panel', tab: 'in-this-chat' })
  })
})

describe("the top bar's Side panel button", () => {
  const bar = () => renderToStaticMarkup(<TopBar target={null} />)

  it('shows for a chat a tab applies to, pressed while the panel is up', () => {
    expect(bar()).toContain('aria-label="Side panel" aria-pressed="false" aria-keyshortcuts="Control+Shift+B" title="Side panel (Ctrl+Shift+B)"')
    room.holdBeside('panel')
    expect(bar()).toContain('aria-label="Side panel" aria-pressed="true"')
  })

  it('is not there for a chat no tab applies to', () => {
    const cases: readonly OpenChat['shown'][] = [{ kind: 'new', bot: RAE, draftId: 'd1', sessionId: null }, { kind: 'group', group: 'plan' as GroupId, over: RAE }, null]
    for (const shown of cases) {
      store.values = { ...store.values, open: open(shown), groups: { state: 'listed', driver: true, seatable: null, rows: [] } }
      expect(bar(), shown?.kind ?? 'nothing open').not.toContain('aria-label="Side panel"')
    }
  })
})

describe('the side panel', () => {
  const chat = { bot: RAE, sessionId: CHAT, cwd: '/home/rae/site' }
  const stub = (id: string, order: number) => ({ id, label: id, order, applies: () => true, View: () => <p>{`view of ${id}`}</p> })
  const [files, changes] = [stub('Files', 20), stub('Changes', 30)]

  it('is a tablist whose shown tab alone takes focus, over that tab\'s view', () => {
    const html = renderToStaticMarkup(<SidePanel chat={chat} tabs={[files, changes]} shown={changes} />)
    expect(html).toContain('<div class="side-tabs" role="tablist" aria-label="Side panel">')
    expect(html).toContain('role="tab" id="side-tab-Files" aria-selected="false" aria-controls="side-panel" tabindex="-1"')
    expect(html).toContain('role="tab" id="side-tab-Changes" aria-selected="true" aria-controls="side-panel" tabindex="0"')
    expect(html).toContain('role="tabpanel" id="side-panel" aria-labelledby="side-tab-Changes"><p>view of Changes</p>')
  })

  it('opens on the tab used last when it applies, else on the first that does, and draws nothing over a group chat', () => {
    room.showTab('files')
    expect(renderToStaticMarkup(<BesideRoom />)).toContain('aria-labelledby="side-tab-in-this-chat"')
    store.values = { ...store.values, open: open({ kind: 'group', group: 'plan' as GroupId, over: RAE }) }
    expect(renderToStaticMarkup(<BesideRoom />)).toBe('')
  })

  it('draws a divider that resizes it, inside its bounds', () => {
    room.holdBeside('panel')
    expect(renderToStaticMarkup(<BesideRoom />)).toContain('role="separator" aria-orientation="vertical" aria-label="Side panel width" tabindex="0" aria-valuemin="300" aria-valuemax="720"')
  })
})
