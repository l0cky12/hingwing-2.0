import type { BotId, Bots } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import { CHANNEL, type QuickEntry } from '../src/ipc-contract'
import { feed } from '../src/main/connection'
import type { Notice, NoticeHandlers } from '../src/main/notify'
import { asksQuickEntry, offerChat, quickCommand, quickEntry, type GlobalKeys, type QuickWindow } from '../src/main/quick-entry'

const RESEARCH = 'research' as BotId

function fakeWindow(id: number) {
  const seen: string[] = []
  let destroyed = false
  const closed: (() => void)[] = []
  const window: QuickWindow = {
    webContents: { id },
    isDestroyed: () => destroyed,
    show: () => void seen.push('show'),
    focus: () => void seen.push('focus'),
    hide: () => void seen.push('hide'),
    close: () => {
      destroyed = true
      seen.push('close')
      for (const listener of closed) listener()
    },
    once: (_event, listener) => void closed.push(listener)
  }
  return { window, seen }
}

function setUp(initial: QuickEntry, { taken = [] as string[] } = {}) {
  const choice = feed(initial)
  const held = new Map<string, () => void>()
  const keys: GlobalKeys = {
    register: (accelerator, run) => {
      if (accelerator === 'Bad') throw new Error('conversion failure')
      if (taken.includes(accelerator)) return false
      held.set(accelerator, run)
      return true
    },
    unregister: accelerator => void held.delete(accelerator)
  }
  const windows: ReturnType<typeof fakeWindow>[] = []
  const sent: { readonly bot: BotId; readonly draftId: string }[] = []
  const entry = quickEntry({
    store: choice, keys, command: 'highwing --quick',
    build: () => {
      const made = fakeWindow(40 + windows.length)
      windows.push(made)
      return made.window
    },
    sent: (bot, draftId) => void sent.push({ bot, draftId })
  })
  const listeners = new Map<string, (event: unknown, raw: unknown) => void>()
  const stop = entry.serve({ on: (channel: string, listener: never) => (listeners.set(channel, listener), undefined as never), removeListener: (channel: string) => (listeners.delete(channel), undefined as never) } as never)
  const tell = (raw: unknown, { sender = 40, parent = null as object | null } = {}) => listeners.get(CHANNEL.quickEntry)!({ sender: { id: sender }, senderFrame: { parent } }, raw)
  return { entry, choice, held, windows, sent, tell, stop, listeners }
}

describe('quick entry', () => {
  it('opens from a launch that passes --quick wherever Chromium puts it, and from nothing else', () => {
    expect(asksQuickEntry(['/usr/lib/highwing/highwing', '--ozone-platform=wayland', '--quick'])).toBe(true)
    expect(asksQuickEntry(['/usr/lib/highwing/highwing', 'highwing://chat/abc'])).toBe(false)
    expect(asksQuickEntry(['highwing', '--quickly'])).toBe(false)
  })

  it('names the command a person binds: the packaged name on Linux, the installed program on Windows', () => {
    expect(quickCommand('linux', '/usr/lib/highwing/highwing')).toBe('highwing --quick')
    expect(quickCommand('win32', 'C:\\Users\\me\\AppData\\Local\\Programs\\Highwing\\Highwing.exe')).toBe('"C:\\Users\\me\\AppData\\Local\\Programs\\Highwing\\Highwing.exe" --quick')
  })

  it('makes the box once, then hides and shows that same box, so what was typed is still there', () => {
    const { entry, windows, tell } = setUp({ on: true, shortcut: null })
    expect(entry.open()).toBe(true)
    expect(windows).toHaveLength(1)
    tell({ do: 'hide' })
    expect(entry.open()).toBe(true)
    expect(windows).toHaveLength(1)
    expect(windows[0]!.seen).toEqual(['hide', 'show', 'focus'])
  })

  it('makes a new box after the old one closed', () => {
    const { entry, windows } = setUp({ on: true, shortcut: null })
    entry.open()
    windows[0]!.window.close()
    entry.open()
    expect(windows).toHaveLength(2)
  })

  it('opens nothing while quick entry is off, and hides an open box when it is turned off', () => {
    const { entry, choice, windows } = setUp({ on: false, shortcut: null })
    expect(entry.open()).toBe(false)
    expect(windows).toHaveLength(0)
    choice.set({ on: true, shortcut: null })
    entry.open()
    choice.set({ on: false, shortcut: null })
    expect(windows[0]!.seen).toEqual(['hide'])
  })

  it('hides the box and offers the chat a sent task started', () => {
    const { entry, windows, sent, tell } = setUp({ on: true, shortcut: null })
    entry.open()
    tell({ do: 'sent', bot: RESEARCH, draftId: 'draft-1' })
    expect(windows[0]!.seen).toEqual(['hide'])
    expect(sent).toEqual([{ bot: RESEARCH, draftId: 'draft-1' }])
  })

  it('takes events from its own box only, and drops one it cannot read', () => {
    const { entry, windows, sent, tell } = setUp({ on: true, shortcut: null })
    tell({ do: 'sent', bot: RESEARCH, draftId: 'draft-1' })
    entry.open()
    tell({ do: 'sent', bot: RESEARCH, draftId: 'draft-1' }, { sender: 7 })
    tell({ do: 'sent', bot: RESEARCH, draftId: 'draft-1' }, { parent: {} })
    tell({ do: 'sent', bot: RESEARCH })
    tell({ do: 'open', url: 'https://example.com/' })
    expect(windows[0]!.seen).toEqual([])
    expect(sent).toEqual([])
  })

  it('stops taking events once served no more', () => {
    const { stop, listeners } = setUp({ on: true, shortcut: null })
    stop()
    expect(listeners.has(CHANNEL.quickEntry)).toBe(false)
  })

  it('holds the shortcut while on, moves it when changed, and lets go when off or closed', () => {
    const { entry, choice, held, windows } = setUp({ on: true, shortcut: 'Alt+Space' })
    expect([...held.keys()]).toEqual(['Alt+Space'])
    expect(entry.get()).toEqual({ on: true, shortcut: 'Alt+Space', hold: 'held', command: 'highwing --quick' })
    held.get('Alt+Space')!()
    expect(windows, 'the shortcut opens the box').toHaveLength(1)

    choice.set({ on: true, shortcut: 'CommandOrControl+Shift+Space' })
    expect([...held.keys()]).toEqual(['CommandOrControl+Shift+Space'])
    choice.set({ on: false, shortcut: 'CommandOrControl+Shift+Space' })
    expect([...held.keys()]).toEqual([])
    expect(entry.get().hold).toBe('none')
    choice.set({ on: true, shortcut: 'CommandOrControl+Shift+Space' })
    entry.close()
    expect([...held.keys()]).toEqual([])
    expect(windows[0]!.seen.at(-1)).toBe('close')
  })

  it('says the desktop refused a shortcut another app holds or it cannot read, and tries again when asked again', () => {
    const taken = ['Alt+Space']
    const { entry, choice, held } = setUp({ on: true, shortcut: 'Alt+Space' }, { taken })
    expect(entry.get().hold).toBe('refused')
    choice.set({ on: true, shortcut: 'Bad' })
    expect(entry.get().hold).toBe('refused')
    taken.length = 0
    choice.set({ on: true, shortcut: 'Alt+Space' })
    expect(entry.get().hold).toBe('held')
    expect([...held.keys()]).toEqual(['Alt+Space'])
  })
})

describe('offering the chat', () => {
  const listed: Bots = { state: 'listed', roster: { featured: { id: RESEARCH, name: 'Research' }, sections: [] } } as unknown as Bots

  it('names the bot, and a click raises the main window and opens the chat the draft made', () => {
    const shown: { notice: Notice; on: NoticeHandlers }[] = []
    const ran: unknown[] = []
    let raised = 0
    const offer = offerChat({
      owner: { hermes: { bots: feed(listed) } as never, run: async command => (ran.push(command), { ok: true, value: null }) as never },
      notifier: { show: (notice, on) => void shown.push({ notice, on }) },
      raise: () => void raised++
    })
    offer(RESEARCH, 'draft-1')
    expect(shown.map(({ notice }) => notice)).toEqual([{ kind: 'quick', key: 'quick:draft-1', opens: null, title: 'Sent to Research', body: 'Click to open the chat.', buttons: [] }])
    expect(ran).toEqual([])
    shown[0]!.on.click()
    expect(raised).toBe(1)
    expect(ran).toEqual([{ do: 'open', ref: { kind: 'new', bot: RESEARCH, draftId: 'draft-1' } }])
  })

  it('names the bot by its id while the roster is not listed', () => {
    const shown: Notice[] = []
    offerChat({ owner: { hermes: null, run: async () => ({ ok: true, value: null }) as never }, notifier: { show: notice => void shown.push(notice) }, raise: () => {} })(RESEARCH, 'draft-2')
    expect(shown[0]!.title).toBe('Sent to research')
  })
})
