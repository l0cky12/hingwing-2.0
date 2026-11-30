import { readFileSync } from 'node:fs'
import { openHermes, type Hermes } from '@highwing/hermes'
import { shownChat, type BotId, type Command, type Session } from '@highwing/hermes/domain'
import { loadFixture, noCall, scriptedDialer, type Fixture, type FixtureStep } from '@highwing/hermes/testing'
import type { BrowserWindow } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { OFF, type Intro } from '../src/intro'
import type { Notices, OnClose, Setup } from '../src/ipc-contract'
import type { ConnectionOwner } from '../src/main/connection'
import { notify, type Notice } from '../src/main/notify'
import { installTray } from '../src/main/tray'

interface Shown { tooltip: string; labels: readonly string[] }
const tray = vi.hoisted(() => ({ shown: { tooltip: '', labels: [] } as { tooltip: string; labels: readonly string[] } }))

vi.mock('electron', () => ({
  app: { on: () => {}, removeListener: () => {}, quit: () => {} },
  Menu: { buildFromTemplate: (template: readonly { label?: string }[]) => template },
  nativeImage: { createFromBuffer: () => ({ isEmpty: () => true, toPNG: () => Buffer.alloc(0) }) },
  Tray: class {
    setImage() {}
    setToolTip(tooltip: string) { tray.shown = { ...tray.shown, tooltip } }
    setContextMenu(menu: readonly { label?: string }[]) { tray.shown = { ...tray.shown, labels: menu.flatMap(item => (item.label === undefined ? [] : [item.label])) } }
    destroy() {}
  }
}))

const ERRAND = loadFixture('fixtures/errand.jsonl')
const STORY = ERRAND.header.sessionId
const paramsOf = (method: string) => (ERRAND.steps.find(step => 'await' in step && step.await === method) as Extract<FixtureStep, { await: string }>).params as Record<string, unknown>
const TEXT = String(paramsOf('prompt.submit').text)
const RESEARCH = 'research' as BotId
const ROSTER: unknown = JSON.parse(readFileSync('fixtures/profiles/roster.json', 'utf8'))
const FIXTURE: Fixture = { ...ERRAND, header: { ...ERRAND.header, profiles: ROSTER } }
const ON: Notices = { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }
const window = { on: () => {}, removeListener: () => {}, isDestroyed: () => false, hide: () => {} } as unknown as BrowserWindow
const onClose = { get: (): OnClose => 'quit', subscribe: () => () => {} }

const closers: (() => unknown)[] = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

it.each([false, true])('(another bot open: %s) the tray counts and lists a chat waiting for an OK, as the desktop alert does', async openResearch => {
  const dial = scriptedDialer(FIXTURE, { transport: 'loopback' })
  const hermes: Hermes = openHermes({ call: noCall, dial, client: { name: 'highwing-test', version: '0.0.0' } })
  const shown: Notice[] = []
  const setup = { get: (): Setup => ({ at: 'pinned' }), subscribe: () => () => {} }
  const owner = { setup, hermes: hermes as Hermes | null, run: ((command: Command) => hermes.run(command)) as ConnectionOwner['run'] }
  const intro = { get: (): Intro => OFF, subscribe: () => () => {} }
  const stopNotify = notify(owner, intro, {
    notifier: { show: notice => void shown.push(notice) }, toasts: { add: () => {}, clear: () => {} },
    focused: () => false, chatCovered: () => false, focusedChat: () => null, raise: () => {}, notices: () => ON, sounds: () => ({ muted: true, cue: 'chime' }), cue: () => {}
  })
  const stopTray = installTray(window, owner, onClose, () => {}, undefined)
  let story: Session | null = null
  const unwatch = hermes.watch(STORY, session => void (story = session))
  closers.push(() => hermes.close(), stopNotify, stopTray, unwatch)
  await expect.poll(() => hermes.bots.get().state, { timeout: 10_000 }).toBe('listed')
  await expect.poll(() => story?.sync.state, { timeout: 10_000 }).toBe('live')
  if (openResearch) {
    expect((await hermes.run({ do: 'open', ref: { kind: 'bot', bot: RESEARCH } })).ok).toBe(true)
    await expect.poll(() => shownChat(hermes.open.get())?.bot).toBe(RESEARCH)
  }
  await hermes.run({ do: 'send', sessionId: STORY, text: TEXT })
  await expect.poll(() => shown.map(notice => notice.title)).toEqual(['Approval needed'])
  const title = story!.title || 'Untitled chat'
  await expect.poll((): Shown => tray.shown, { message: 'tray while the approval waits', timeout: 3_000 })
    .toEqual({ tooltip: '1 chat waiting for your OK', labels: ['Show Highwing', title, 'Quit'] })
})
