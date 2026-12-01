import type { Feed } from '@highwing/hermes'
import { describe, expect, it } from 'vitest'
import { OFF, type Intro } from '../src/intro'
import type { Setup } from '../src/ipc-contract'
import type { ConnectionOwner } from '../src/main/connection'
import { chatLinks } from '../src/main/links'

const LIVE = { target: { kind: 'local' }, reach: 'host' } as unknown as Extract<Setup, { at: 'chat' }>['live']

function owner(setup: Setup, at: Intro = OFF) {
  let value = setup
  const listeners = new Set<(value: Setup) => void>()
  const commands: unknown[] = []
  const feed: Feed<Setup> = { get: () => value, subscribe: listener => (listeners.add(listener), () => void listeners.delete(listener)) }
  let phase = at
  const introListeners = new Set<(value: Intro) => void>()
  const intro: Feed<Intro> = { get: () => phase, subscribe: listener => (introListeners.add(listener), () => void introListeners.delete(listener)) }
  const raised: number[] = []
  const run = (async (command: unknown) => (commands.push(command), { ok: true, value: null })) as ConnectionOwner['run']
  return {
    held: { setup: feed, run }, intro, commands, raised,
    raise: () => void raised.push(commands.length),
    move: (next: Setup) => {
      value = next
      for (const listener of [...listeners]) listener(next)
    },
    setIntro: (next: Intro) => {
      phase = next
      for (const listener of [...introListeners]) listener(next)
    }
  }
}

const opens = (sessionId: string) => ({ do: 'open', ref: { kind: 'link', sessionId } })

describe('chat links', () => {
  it('opens the chat a launch names, raising the window before it asks', () => {
    const links = chatLinks()
    links.holdLatest(['/usr/lib/highwing/highwing', '--ozone-platform-hint=auto', 'highwing://chat/local-0001'])
    const app = owner({ at: 'pinned' })
    links.serve(app.held, app.intro, app.raise)
    expect(app.commands).toEqual([opens('local-0001')])
    expect(app.raised).toEqual([0])
  })

  it('opens a link from a later launch at once, and only once', () => {
    const links = chatLinks()
    const app = owner({ at: 'chat', live: LIVE })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing', 'highwing://chat/local-0002'])
    app.move({ at: 'chat', live: LIVE })
    expect(app.commands).toEqual([opens('local-0002')])
  })

  it('holds a link while the setup screen is up, and opens only the latest one once the chat shows', () => {
    const links = chatLinks()
    const app = owner({ at: 'form', live: null, notice: null })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing://chat/local-0001'])
    links.holdLatest(['highwing://chat/local-0002'])
    app.move({ at: 'saved', live: LIVE, from: 'first-run', into: 'replace' })
    expect(app.commands, 'the saved screen is still up').toEqual([])
    app.move({ at: 'chat', live: LIVE })
    expect(app.commands).toEqual([opens('local-0002')])
  })

  it('ignores a command line with no link, or a malformed one, and does not raise for it', () => {
    const links = chatLinks()
    const app = owner({ at: 'pinned' })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing', '--flag', 'https://example.com', 'highwing://chat/a/../b', 'highwing://send/local-0001'])
    expect(app.commands).toEqual([])
    expect(app.raised).toEqual([])
  })

  it('opens nothing after it stops serving', () => {
    const links = chatLinks()
    const app = owner({ at: 'pinned' })
    links.serve(app.held, app.intro, app.raise)()
    links.holdLatest(['highwing://chat/local-0001'])
    expect(app.commands).toEqual([])
  })

  it('holds a link while the intro covers the chat or the first connection, and opens it once the requests are up', () => {
    const links = chatLinks()
    const app = owner({ at: 'chat', live: LIVE }, { at: 'due' })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing://chat/local-0003'])
    expect(app.commands).toEqual([])
    app.move({ at: 'saved', live: LIVE, from: 'first-run', into: 'replace' })
    expect(app.commands).toEqual([])
    app.move({ at: 'chat', live: LIVE })
    expect(app.commands).toEqual([])
    app.setIntro({ at: 'examples' })
    expect(app.commands).toEqual([opens('local-0003')])
    expect(app.raised).toEqual([0])
  })

  it('hands a new chat link to the window, raising it, and holds it until the window takes it', () => {
    const links = chatLinks()
    const app = owner({ at: 'chat', live: LIVE })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing', 'highwing://new?text=hello&bot=research&title=Plan&send=1'])
    expect(app.commands, 'only the window fills a draft').toEqual([])
    expect(app.raised).toEqual([0])
    const ask = links.newChat.get()
    expect(ask).toEqual({ id: 1, text: 'hello', bot: 'research', title: 'Plan', send: true })
    app.move({ at: 'chat', live: LIVE })
    expect(links.newChat.get(), 'a repaint does not ask again').toBe(ask)
    expect(links.take(1)).toBe(true)
    expect(links.newChat.get()).toBeNull()
    expect(links.take(1), 'a second take finds nothing').toBe(false)
  })

  it('holds a new chat link through first run, and hands over only the latest', () => {
    const links = chatLinks()
    const app = owner({ at: 'form', live: null, notice: null })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing://new?text=first'])
    links.holdLatest(['highwing://new?text=second'])
    expect(links.newChat.get()).toBeNull()
    app.move({ at: 'chat', live: LIVE })
    expect(links.newChat.get()).toEqual({ id: 1, text: 'second', bot: null, title: null, send: false })
  })

  it('keeps a later link when the window takes an earlier one, and drops a new chat a later chat link replaced', () => {
    const links = chatLinks()
    const app = owner({ at: 'chat', live: LIVE })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing://new?text=a'])
    links.holdLatest(['highwing://new?text=b'])
    expect(links.take(1)).toBe(false)
    expect(links.newChat.get()?.text).toBe('b')
    links.holdLatest(['highwing://chat/local-0001'])
    expect(links.newChat.get()).toBeNull()
    expect(app.commands).toEqual([opens('local-0001')])
  })

  it('ignores a new chat link with an odd bot name, a fragment or a user', () => {
    const links = chatLinks()
    const app = owner({ at: 'pinned' })
    links.serve(app.held, app.intro, app.raise)
    links.holdLatest(['highwing://new?text=hi&bot=Bad%20Name', 'highwing://new?text=hi#x', 'highwing://me@new?text=hi'])
    expect(links.newChat.get()).toBeNull()
    expect(app.raised).toEqual([])
  })
})
