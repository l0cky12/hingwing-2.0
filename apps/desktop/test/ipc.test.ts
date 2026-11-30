import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { CallHermes, Hermes, HermesAsk, HttpAnswer, PickedRoute } from '@highwing/hermes'
import { NO_SCREEN_USE, SCHEDULE_MAX } from '@highwing/hermes/domain'
import type { AttachmentId, BotStatuses, Bots, CatalogPlugin, CommandOutcome, Exported, Groups, Link, OpenChat, Recording, RelayDesk, ServerId, Session, SessionId, Sidebar, SkillLibrary, SlashCatalog, SshHost } from '@highwing/hermes/domain'
import { fixtureCall, loadFixture, play, RuleBook } from '@highwing/hermes/testing'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE, type Appearance } from '../src/appearance'
import { DUE, EXAMPLES, nextIntro, OFF, type Intro, type IntroEvent } from '../src/intro'
import { applyPush, CHANNEL, NO_SERVERS, isWebLink, MAX_ATTACHMENTS, parseCommand, parseDraft, parseFileRequest, RECORDING_MAX_BYTES, validators, type AppTopics, type UpdateStatus, type Draft, type FileOutcome, type ImageOutcome, type ImageRequest, type Accent, type KeyBindings, type Mode, type Notices, type OnClose, type PaneLayout, type PoppedChat, type Sounds, type Toast, type Preview, type PreviewCommand, type Push, type SendKey, type Setup, type ShowWork, type SidebarWidth, type Snoozes, type HiddenProjects, type Theme, type Topic } from '../src/ipc-contract'
import { feed, ownConnection, pinnedConnection, type ConnectionOwner } from '../src/main/connection'
import { live as liveAt, savedAt } from './support/live'
import type { Opener } from '../src/main/files'
import { desktopImageClipboard, type ImageContext } from '../src/main/images'
import type { AttachSources, StageSource } from '../src/main/attachments'
import { COALESCE_MS, serveWindows, sessionPatch, type Attaching, type IpcEvent, type IpcMainLike, type PreviewOwner } from '../src/main/ipc'
import type { LibraryOwner } from '../src/main/library'
import type { Saver } from '../src/main/saves'
import { tempDir } from '../../../scripts/temp-dir'

const NO_BINDINGS: KeyBindings = {}
const PALETTE_ON_L: KeyBindings = { palette: { mod: 'command', shift: false, key: 'l' }, addSelection: null }

const fixture = loadFixture('fixtures/errand.jsonl')
const topic = `session:${fixture.header.sessionId}` as const
let moments: readonly Session[] = []

beforeAll(async () => {
  const sessions: Session[] = []
  for await (const { session } of play(fixture)) sessions.push(session)
  moments = sessions
})

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PICTURE = `data:image/png;base64,${Buffer.from([...PNG, 1, 2, 3, 4]).toString('base64')}`
const OVERSIZED = `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(2_000_001 - PNG.byteLength)]).toString('base64')}`
const HELD = { id: 'held-1' as AttachmentId, name: 'error.png', kind: 'image' as const, size: PNG.byteLength, mime: 'image/png', bytes: PNG }

const itemsOf = (session: Session) => (session.run.state === 'running' ? session.run.turn.items : [])
const patchPush = (rev: number, before: Session, after: Session): Push<typeof topic> => ({ topic, rev, patch: sessionPatch(before, after) })

describe('applyPush', () => {
  it('rebuilds every moment of the errand from the one before, keeping untouched items by reference', () => {
    for (let index = 1; index < moments.length; index++) {
      const [before, after] = [moments[index - 1]!, moments[index]!]
      const next = applyPush(before, 4, patchPush(5, before, after))
      if (next === 'need-full') throw new Error(`moment ${index} asked for a full value`)
      expect(next.rev).toBe(5)
      expect(next.value, `moment ${index}`).toEqual(after)
      const kept = itemsOf(before).filter((item, at) => itemsOf(after)[at] === item)
      kept.forEach(item => expect(itemsOf(next.value as Session)).toContain(item))
    }
  })

  it('appends a new item without resending the ones before it', () => {
    const index = moments.findIndex((after, at) => at > 0 && itemsOf(after).length > itemsOf(moments[at - 1]!).length && itemsOf(moments[at - 1]!).length > 0)
    const [before, after] = [moments[index - 1]!, moments[index]!]
    const push = patchPush(2, before, after)
    if (!('patch' in push) || push.patch.run.state !== 'running') throw new Error('expected a running patch')
    expect(push.patch.run.items.from).toBe(itemsOf(before).length)
    const next = applyPush(before, 1, push)
    expect(next !== 'need-full' && itemsOf(next.value as Session)[0]).toBe(itemsOf(before)[0])
  })

  it('replaces the last item in place when a delta grows it', () => {
    const index = moments.findIndex((after, at) => {
      const before = moments[at - 1]
      return before !== undefined && itemsOf(after).length === itemsOf(before).length && itemsOf(after).length > 0 && itemsOf(after).at(-1) !== itemsOf(before).at(-1)
    })
    const [before, after] = [moments[index - 1]!, moments[index]!]
    const push = patchPush(2, before, after)
    if (!('patch' in push) || push.patch.run.state !== 'running') throw new Error('expected a running patch')
    expect(push.patch.run.items).toEqual({ from: itemsOf(before).length - 1, items: [itemsOf(after).at(-1)] })
    expect(applyPush(before, 1, push)).toEqual({ value: after, rev: 2 })
  })

  it('takes a full value whatever it held', () => {
    const [first, last] = [moments[0]!, moments.at(-1)!]
    expect(applyPush<typeof topic>(first, 7, { topic, rev: 1, full: last })).toEqual({ value: last, rev: 1 })
    expect(applyPush<'link'>(undefined, 0, { topic: 'link', rev: 1, full: { state: 'online' } })).toEqual({ value: { state: 'online' }, rev: 1 })
  })

  it('asks for a full value on a revision gap or with nothing held', () => {
    const [before, after] = [moments[0]!, moments[1]!]
    expect(applyPush(before, 3, patchPush(5, before, after))).toBe('need-full')
    expect(applyPush(undefined, 0, patchPush(1, before, after))).toBe('need-full')
  })

  const fixtures = readdirSync('fixtures').filter(name => name.endsWith('.jsonl'))
  const onlyTextGrew = (before: Session, after: Session) => {
    const [held, grown] = [itemsOf(before), itemsOf(after)]
    const [last, next] = [held.at(-1), grown.at(-1)]
    return last?.kind === 'text' && next?.kind === 'text' && next.markdown.length > last.markdown.length
      && isDeepStrictEqual({ ...after, run: { ...after.run, turn: { ...(after.run as Extract<Session['run'], { state: 'running' }>).turn, items: held } } }, before)
  }

  it.each(fixtures)('rebuilds every published moment of %s from the one before, and sends no field a text delta left alone', async name => {
    const sessions: Session[] = []
    for await (const { session } of play(loadFixture(`fixtures/${name}`))) sessions.push(session)
    const streams = readFileSync(`fixtures/${name}`, 'utf8').includes('"message.delta"')
    let deltas = 0
    for (let index = 1; index < sessions.length; index++) {
      const [before, after] = [sessions[index - 1]!, sessions[index]!]
      const patch = sessionPatch(before, after)
      expect(applyPush(before, 0, { topic, rev: 1, patch }), `moment ${index}`).toEqual({ value: after, rev: 1 })
      if (!onlyTextGrew(before, after)) continue
      deltas++
      expect(patch.changed, `moment ${index}`).toEqual({})
    }
    expect(deltas > 0, 'a text delta sends no changed field whenever the fixture streams text').toBe(streams)
  })
})

describe('validators', () => {
  it('keep only the known fields of a good command', () => {
    expect(parseCommand({ do: 'send', sessionId: 's1', text: 'hello', extra: 'dropped' })).toEqual({ do: 'send', sessionId: 's1', text: 'hello', attachments: [] })
    expect(parseCommand({ do: 'send', sessionId: 's1', text: 'what is this', attachments: ['a-1', 'a-2'] }))
      .toEqual({ do: 'send', sessionId: 's1', text: 'what is this', attachments: ['a-1', 'a-2'] })
    expect(parseCommand({ do: 'answer', sessionId: 's1', promptId: 'p1', reply: { kind: 'choice', value: 'once', x: 1 } }))
      .toEqual({ do: 'answer', sessionId: 's1', promptId: 'p1', reply: { kind: 'choice', value: 'once' } })
    const request = (reply: object) => parseCommand({ do: 'answer', sessionId: 's1', requestId: 'r1', reply: { ...reply, x: 1 } })
    expect(request({ kind: 'secret', value: 'hunter2', identifier: 'ada' })).toEqual({ do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'secret', value: 'hunter2', identifier: 'ada' } })
    expect(request({ kind: 'lock', question: 'q0', answer: ['a', 'b'] })).toEqual({ do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'lock', question: 'q0', answer: ['a', 'b'] } })
    expect(request({ kind: 'lock', question: 'q0', answer: null })).toMatchObject({ reply: { kind: 'lock', answer: null } })
    expect(request({ kind: 'skip' })).toEqual({ do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'skip' } })
    expect(request({ kind: 'connect', target: 'github', as: 'approved', values: { TOKEN: 't' } })).toEqual({ do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'connect', target: 'github', as: 'approved', values: { TOKEN: 't' } } })
    expect(parseCommand({ do: 'reconnect', start: true })).toEqual({ do: 'reconnect', start: true })
    expect(parseCommand({ do: 'open', ref: { kind: 'bot', bot: 'research', sessionId: 's9' }, sessionId: 's9' })).toEqual({ do: 'open', ref: { kind: 'bot', bot: 'research' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'new', bot: 'research', draftId: 'd1', sessionId: 's9' } })).toEqual({ do: 'open', ref: { kind: 'new', bot: 'research', draftId: 'd1' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'new', bot: null, draftId: 'd1' } })).toEqual({ do: 'open', ref: { kind: 'new', bot: null, draftId: 'd1' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'chat', sessionId: 's9', bot: 'research', x: 1 } })).toEqual({ do: 'open', ref: { kind: 'chat', sessionId: 's9', bot: 'research' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'chat', sessionId: 's9' } })).toEqual({ do: 'open', ref: { kind: 'chat', sessionId: 's9' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'chat', sessionId: 's9', bot: '' } })).toBeNull()
    expect(parseCommand({ do: 'open', ref: { kind: 'chat', sessionId: 's9', bot: 7 } })).toBeNull()
    expect(parseCommand({ do: 'open', ref: { kind: 'link', sessionId: 's9', bot: 'research' } })).toEqual({ do: 'open', ref: { kind: 'link', sessionId: 's9' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'run', bot: 'research', sessionId: 's9', x: 1 } })).toEqual({ do: 'open', ref: { kind: 'run', bot: 'research', sessionId: 's9' } })
    expect(parseCommand({ do: 'start', chat: { kind: 'bot', bot: 'research', sessionId: null, draftId: 'd1' }, text: 'hello', sessionId: 's9' }))
      .toEqual({ do: 'start', chat: { kind: 'bot', bot: 'research', sessionId: null }, text: 'hello', attachments: [] })
    expect(parseCommand({ do: 'start', chat: { kind: 'new', bot: null, draftId: 'd1', sessionId: null }, text: 'hello' }))
      .toEqual({ do: 'start', chat: { kind: 'new', bot: null, draftId: 'd1', sessionId: null }, text: 'hello', attachments: [] })
    const model = { id: 'careful-large', provider: 'acme', providerName: 'Acme' }
    expect(parseCommand({ do: 'pickModel', sessionId: 's1', model: { ...model, price: 9 } })).toEqual({ do: 'pickModel', sessionId: 's1', model })
    expect(parseCommand({ do: 'tune', sessionId: 's1', set: 'yolo', on: false, extra: 1 })).toEqual({ do: 'tune', sessionId: 's1', set: 'yolo', on: false })
    expect(parseCommand({ do: 'tune', sessionId: 's1', set: 'fast', on: true })).toEqual({ do: 'tune', sessionId: 's1', set: 'fast', on: true })
    expect(parseCommand({ do: 'tune', sessionId: 's1', set: 'approvals', to: 'smart', on: true })).toEqual({ do: 'tune', sessionId: 's1', set: 'approvals', to: 'smart' })
    expect(parseCommand({ do: 'tune', sessionId: 's1', set: 'effort', to: 'xhigh', on: true })).toEqual({ do: 'tune', sessionId: 's1', set: 'effort', to: 'xhigh' })
    expect(parseCommand({ do: 'tune', sessionId: 's1', set: 'effort', to: 'default' })).toEqual({ do: 'tune', sessionId: 's1', set: 'effort', to: 'default' })
    expect(parseCommand({ do: 'move', sessionId: 's1', cwd: '/work/docs' })).toEqual({ do: 'move', sessionId: 's1', cwd: '/work/docs' })
    expect(parseCommand({ do: 'compress', sessionId: 's1', focus: null })).toEqual({ do: 'compress', sessionId: 's1', focus: null })
    expect(parseCommand({ do: 'export', sessionId: 's1', format: 'json', redact: true })).toEqual({ do: 'export', sessionId: 's1', format: 'json' })
    expect(parseCommand({ do: 'side', sessionId: 's1', kind: 'background', text: 'tidy the notes', extra: 1 })).toEqual({ do: 'side', sessionId: 's1', kind: 'background', text: 'tidy the notes' })
    expect(parseCommand({ do: 'pickModel', sessionId: 's1', model, confirm: 'tok' })).toEqual({ do: 'pickModel', sessionId: 's1', model, confirm: 'tok' })
  })

  it('keep the template, the three answers and the picture of a bot made from one', () => {
    const answers = { name: 'Ledger', folder: '/srv/billing', time: '02:00' }
    expect(parseCommand({ do: 'createFromTemplate', template: 'nightly-repo-auditor', answers: { ...answers, extra: 1 }, picture: PICTURE, extra: 1 })).toEqual({ do: 'createFromTemplate', template: 'nightly-repo-auditor', answers, picture: PICTURE })
    expect(parseCommand({ do: 'createFromTemplate', template: 'bot-builder', answers: { name: 'Builder', folder: '', time: '' }, picture: PICTURE })).toEqual({ do: 'createFromTemplate', template: 'bot-builder', answers: { name: 'Builder', folder: '', time: '' }, picture: PICTURE })
  })

  it('keep the four fields of a new bot, and the bot whose models are listed or null for the socket\'s own', () => {
    const model = { id: 'careful-large', provider: 'acme', providerName: 'Acme' }
    const draft = { name: 'Rae', description: '', model, persona: 'You write short reports.\n' }
    expect(parseCommand({ do: 'createBot', draft: { ...draft, extra: 1, model: { ...model, price: 9 } }, picture: null, extra: 1 })).toEqual({ do: 'createBot', draft, picture: null })
    expect(parseCommand({ do: 'createBot', draft: { ...draft, model: null }, picture: null })).toEqual({ do: 'createBot', draft: { ...draft, model: null }, picture: null })
    expect(parseCommand({ do: 'botModels', bot: null, extra: 1 })).toEqual({ do: 'botModels', bot: null })
    expect(parseCommand({ do: 'botModels', bot: 'research' })).toEqual({ do: 'botModels', bot: 'research' })
    expect(parseCommand({ do: 'configStamp', bot: null, extra: 1 })).toEqual({ do: 'configStamp', bot: null })
    expect(parseCommand({ do: 'configStamp', bot: 'research' })).toEqual({ do: 'configStamp', bot: 'research' })
  })

  it("keep the bot of the Models page and the model or backup picked for it", () => {
    const model = { id: 'careful-large', provider: 'acme', providerName: 'Acme' }
    expect(parseCommand({ do: 'botModelSettings', bot: 'research', extra: 1 })).toEqual({ do: 'botModelSettings', bot: 'research' })
    expect(parseCommand({ do: 'setBotModel', bot: 'research', model: { ...model, price: 9 } })).toEqual({ do: 'setBotModel', bot: 'research', model })
    expect(parseCommand({ do: 'setBotModel', bot: 'research', model, confirm: true })).toEqual({ do: 'setBotModel', bot: 'research', model, confirm: true })
    expect(parseCommand({ do: 'setBotBackup', bot: 'research', model })).toEqual({ do: 'setBotBackup', bot: 'research', model })
    expect(parseCommand({ do: 'setBotBackup', bot: 'research', model: null })).toEqual({ do: 'setBotBackup', bot: 'research', model: null })
  })

  it("keep a new bot's picture typed by its bytes, and the calls that draw a picture and list pets", () => {
    const draft = { name: 'Rae', description: '', model: null, persona: '' }
    expect(parseCommand({ do: 'createBot', draft, picture: PICTURE })).toEqual({ do: 'createBot', draft, picture: PICTURE })
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]).toString('base64')
    expect(parseCommand({ do: 'createBot', draft, picture: `data:image/png;base64,${jpeg}` })).toEqual({ do: 'createBot', draft, picture: `data:image/jpeg;base64,${jpeg}` })
    expect(parseCommand({ do: 'canGeneratePicture', extra: 1 })).toEqual({ do: 'canGeneratePicture' })
    expect(parseCommand({ do: 'canDeleteBots', extra: 1 })).toEqual({ do: 'canDeleteBots' })
    expect(parseCommand({ do: 'deleteBot', bot: 'editor', yes: true })).toEqual({ do: 'deleteBot', bot: 'editor' })
    for (const bot of [undefined, null, '', 7]) expect(parseCommand({ do: 'deleteBot', bot })).toBeNull()
    expect(parseCommand({ do: 'speechToText', bot: 'editor' })).toEqual({ do: 'speechToText' })
    expect(parseCommand({ do: 'generatePicture', prompt: 'a cheerful robot', extra: 1 })).toEqual({ do: 'generatePicture', prompt: 'a cheerful robot' })
    expect(parseCommand({ do: 'pets', extra: 1 })).toEqual({ do: 'pets' })
    expect(parseCommand({ do: 'apps', bot: null, extra: 1 })).toEqual({ do: 'apps', bot: null })
    expect(parseCommand({ do: 'apps', bot: 'research' })).toEqual({ do: 'apps', bot: 'research' })
    expect(parseCommand({ do: 'connectApp', slug: 'github', bot: null, connectionId: null, extra: 1 })).toEqual({ do: 'connectApp', slug: 'github', bot: null, connectionId: null })
    expect(parseCommand({ do: 'connectApp', slug: 'github', bot: 'research', connectionId: 'slack-1' })).toEqual({ do: 'connectApp', slug: 'github', bot: 'research', connectionId: 'slack-1' })
    expect(parseCommand({ do: 'appSignIn', opId: 'op-1', bot: null })).toEqual({ do: 'appSignIn', opId: 'op-1', bot: null })
    expect(parseCommand({ do: 'removeApp', connectionId: 'slack-1', bot: null, extra: 1 })).toEqual({ do: 'removeApp', connectionId: 'slack-1', bot: null })
    expect(parseCommand({ do: 'apps', bot: ' ' })).toBeNull()
    expect(parseCommand({ do: 'plugins', bot: null, extra: 1 })).toEqual({ do: 'plugins', bot: null })
    expect(parseCommand({ do: 'plugins', bot: 'research' })).toEqual({ do: 'plugins', bot: 'research' })
    expect(parseCommand({ do: 'plugins', bot: ' ' })).toBeNull()
    expect(parseCommand({ do: 'setPlugin', bot: 'research', key: 'image_gen/openai', enabled: false, extra: 1 })).toEqual({ do: 'setPlugin', bot: 'research', key: 'image_gen/openai', enabled: false })
    expect(parseCommand({ do: 'setPlugin', bot: null, key: 'kanban', enabled: true })).toEqual({ do: 'setPlugin', bot: null, key: 'kanban', enabled: true })
    expect(parseCommand({ do: 'tools', bot: null, sessionId: null, extra: 1 })).toEqual({ do: 'tools', bot: null, sessionId: null })
    expect(parseCommand({ do: 'tools', bot: 'research', sessionId: 's-1' })).toEqual({ do: 'tools', bot: 'research', sessionId: 's-1' })
    expect(parseCommand({ do: 'tools', bot: null, sessionId: ' ' })).toBeNull()
    expect(parseCommand({ do: 'tools', bot: ' ', sessionId: null })).toBeNull()
    expect(parseCommand({ do: 'tools', sessionId: null })).toBeNull()
    expect(parseCommand({ do: 'tools', bot: null })).toBeNull()
    expect(parseCommand({ do: 'setToolset', bot: 'research', name: 'web', enabled: false, extra: 1 })).toEqual({ do: 'setToolset', bot: 'research', name: 'web', enabled: false })
    expect(parseCommand({ do: 'setToolset', bot: null, name: 'web', enabled: true })).toEqual({ do: 'setToolset', bot: null, name: 'web', enabled: true })
    expect(parseCommand({ do: 'computerUse', bot: 'research', extra: 1 })).toEqual({ do: 'computerUse', bot: 'research' })
    expect(parseCommand({ do: 'startToolsetSetup', bot: null, toolset: 'computer_use', key: 'cua_driver', extra: 1 })).toEqual({ do: 'startToolsetSetup', bot: null, toolset: 'computer_use', key: 'cua_driver' })
    expect(parseCommand({ do: 'toolsetSetup', bot: 'research' })).toEqual({ do: 'toolsetSetup', bot: 'research' })
    expect(parseCommand({ do: 'taskModels', bot: 'rae', extra: 1 })).toEqual({ do: 'taskModels', bot: 'rae' })
    expect(parseCommand({ do: 'taskModels', bot: ' ' })).toBeNull()
    expect(parseCommand({ do: 'setTaskModel', bot: 'rae', task: 'compression', model: { id: 'fast-small', provider: 'acme', providerName: 'Acme' }, extra: 1 })).toEqual({ do: 'setTaskModel', bot: 'rae', task: 'compression', model: { id: 'fast-small', provider: 'acme', providerName: 'Acme' } })
    expect(parseCommand({ do: 'setTaskModel', bot: 'rae', task: 'compression', model: null, confirm: true })).toEqual({ do: 'setTaskModel', bot: 'rae', task: 'compression', model: null, confirm: true })
    expect(parseCommand({ do: 'setTaskModel', bot: 'rae', task: ' ', model: null })).toBeNull()
    expect(parseCommand({ do: 'setTaskModel', bot: 'rae', task: '__reset__', model: null })).toBeNull()
    expect(parseCommand({ do: 'setTaskModel', bot: 'rae', task: 'vision', model: { id: 3 } })).toBeNull()
    expect(parseCommand({ do: 'setTaskModel', bot: 'rae', task: 'vision', model: null, confirm: false })).toBeNull()
    expect(parseCommand({ do: 'resetTaskModels', bot: 'rae' })).toEqual({ do: 'resetTaskModels', bot: 'rae' })
    expect(parseCommand({ do: 'resetTaskModels', bot: '' })).toBeNull()
    expect(parseCommand({ do: 'connectApp', slug: ' ', bot: null, connectionId: null })).toBeNull()
    expect(parseCommand({ do: 'connectApp', slug: 'github', bot: null })).toBeNull()
    expect(parseCommand({ do: 'appSignIn', opId: '', bot: null })).toBeNull()
    expect(parseCommand({ do: 'removeApp', connectionId: ' ', bot: null })).toBeNull()
    expect(parseCommand({ do: 'memory', extra: 1 })).toEqual({ do: 'memory' })
    expect(parseCommand({ do: 'saveMemory', id: 'memory:memory:0:abc', text: 'Hello', extra: 1 })).toEqual({ do: 'saveMemory', id: 'memory:memory:0:abc', text: 'Hello' })
    expect(parseCommand({ do: 'saveMemory', id: 'memory:memory:0:abc', text: '' })).toEqual({ do: 'saveMemory', id: 'memory:memory:0:abc', text: '' })
    expect(parseCommand({ do: 'saveMemory', id: ' ', text: 'Hello' })).toBeNull()
    expect(parseCommand({ do: 'removeMemory', id: 'memory:profile:1:def', extra: 1 })).toEqual({ do: 'removeMemory', id: 'memory:profile:1:def' })
    expect(parseCommand({ do: 'petPicture', slug: 'tabby', url: 'https://petdex.example/tabby.webp', name: 'Tabby' })).toEqual({ do: 'petPicture', slug: 'tabby', url: 'https://petdex.example/tabby.webp' })
    expect(parseCommand({ do: 'petPicture', slug: 'mochi', url: null })).toEqual({ do: 'petPicture', slug: 'mochi', url: null })
    expect(parseCommand({ do: 'petPicture', slug: 'mr.whiskers', url: null })).toEqual({ do: 'petPicture', slug: 'mr.whiskers', url: null })
  })

  it('keep a tool server to add as typed, and the name of one to remove', () => {
    const address = { kind: 'address', name: 'linear', url: 'https://mcp.linear.example/mcp', headers: [{ name: 'Authorization', value: 'Bearer s3cret' }] }
    expect(parseCommand({ do: 'addToolServer', bot: 'rae', setup: address, extra: 1 })).toEqual({ do: 'addToolServer', bot: 'rae', setup: address })
    const command = { kind: 'command', name: 'files', command: 'npx', args: ['-y', 'server-filesystem'] }
    expect(parseCommand({ do: 'addToolServer', bot: 'rae', setup: command })).toEqual({ do: 'addToolServer', bot: 'rae', setup: command })
    expect(parseCommand({ do: 'toolServers', bot: 'rae', extra: 1 })).toEqual({ do: 'toolServers', bot: 'rae' })
    expect(parseCommand({ do: 'toolServers', bot: null })).toEqual({ do: 'toolServers', bot: null })
    expect(parseCommand({ do: 'addToolServer', bot: null, setup: command })).toEqual({ do: 'addToolServer', bot: null, setup: command })
    expect(parseCommand({ do: 'removeToolServer', bot: 'rae', name: 'linear' })).toEqual({ do: 'removeToolServer', bot: 'rae', name: 'linear' })
  })

  it('keep a path completion to a chat and the mention typed', () => {
    expect(parseCommand({ do: 'completePath', sessionId: 's1', word: '@not', extra: 1 })).toEqual({ do: 'completePath', sessionId: 's1', word: '@not' })
  })

  it("keep a password manager change to the bot and manager named, and a master password exactly as typed", () => {
    expect(parseCommand({ do: 'passwordManagers', bot: 'rae', extra: 1 })).toEqual({ do: 'passwordManagers', bot: 'rae' })
    expect(parseCommand({ do: 'usePasswordManager', bot: 'rae', manager: 'bitwarden', use: false })).toEqual({ do: 'usePasswordManager', bot: 'rae', manager: 'bitwarden', use: false })
    expect(parseCommand({ do: 'unlockPasswordManager', bot: 'rae', manager: 'onepassword', password: ' pass word ', extra: 1 }))
      .toEqual({ do: 'unlockPasswordManager', bot: 'rae', manager: 'onepassword', password: ' pass word ' })
    expect(parseCommand({ do: 'lockPasswordManager', bot: 'rae', manager: 'bitwarden' })).toEqual({ do: 'lockPasswordManager', bot: 'rae', manager: 'bitwarden' })
  })

  it("keep a bot's edited fields as sent, with the revision it was read at, and a window's removal of a picture", () => {
    expect(parseCommand({ do: 'describeBot', bot: 'rae', extra: 1 })).toEqual({ do: 'describeBot', bot: 'rae' })
    expect(parseCommand({ do: 'listRoutines', bot: 'rae', extra: 1 })).toEqual({ do: 'listRoutines', bot: 'rae' })
    expect(parseCommand({ do: 'controlRoutine', bot: 'rae', routine: 'a1', action: 'delete', extra: 1 })).toEqual({ do: 'controlRoutine', bot: 'rae', routine: 'a1', action: 'delete' })
    expect(parseCommand({ do: 'markBot', bot: 'rae', mark: 'hide', extra: 1 })).toEqual({ do: 'markBot', bot: 'rae', mark: 'hide' })
    expect(parseCommand({ do: 'setBotMuted', bot: 'rae', muted: true, extra: 1 })).toEqual({ do: 'setBotMuted', bot: 'rae', muted: true })
    expect(parseCommand({ do: 'setBotUnread', bot: 'rae', unread: false, extra: 1 })).toEqual({ do: 'setBotUnread', bot: 'rae', unread: false })
    expect(parseCommand({ do: 'open', ref: { kind: 'new', bot: 'rae', draftId: 'd1', upFront: true }, upFront: true }))
      .toEqual({ do: 'open', ref: { kind: 'new', bot: 'rae', draftId: 'd1' }, upFront: true })
    expect(parseCommand({ do: 'editBot', bot: 'rae', edit: { persona: ' Plain.\n', extra: 1 }, revision: 2 })).toEqual({ do: 'editBot', bot: 'rae', edit: { persona: ' Plain.\n' }, revision: 2 })
    expect(parseCommand({ do: 'editBot', bot: 'rae', edit: { name: 'Ray', description: '' }, revision: null }))
      .toEqual({ do: 'editBot', bot: 'rae', edit: { name: 'Ray', description: '' }, revision: null })
    expect(parseCommand({ do: 'removeBotPicture', bot: 'rae', data: 'x' })).toEqual({ do: 'removeBotPicture', bot: 'rae' })
    expect(parseCommand({ do: 'drawBotPicture', bot: 'rae', data: PICTURE }), 'a pet carries no picture of the window\'s').toEqual({ do: 'drawBotPicture', bot: 'rae' })
    expect(parseCommand({ do: 'sketchBotPets', bot: 'rae', idea: { from: 'bot', words: 'x' } })).toEqual({ do: 'sketchBotPets', bot: 'rae', idea: { from: 'bot' } })
    expect(parseCommand({ do: 'sketchBotPets', bot: 'rae', idea: { from: 'words', words: 'a blue fox' } })).toEqual({ do: 'sketchBotPets', bot: 'rae', idea: { from: 'words', words: 'a blue fox' } })
    expect(parseCommand({ do: 'useBotPet', bot: 'rae', pet: { from: 'gallery', slug: 'tabby', url: 'https://cdn.petdex.dev/curated/tabby/spritesheet.webp', picture: PICTURE } }), 'a pet carries no picture of the window\'s')
      .toEqual({ do: 'useBotPet', bot: 'rae', pet: { from: 'gallery', slug: 'tabby', url: 'https://cdn.petdex.dev/curated/tabby/spritesheet.webp' } })
    expect(parseCommand({ do: 'useBotPet', bot: 'rae', pet: { from: 'drawn', sketch: '3', picture: PICTURE } })).toEqual({ do: 'useBotPet', bot: 'rae', pet: { from: 'drawn', sketch: '3' } })
    expect(parseCommand({ do: 'botPicture', bot: 'rae' })).toEqual({ do: 'botPicture', bot: 'rae' })
  })

  it('keep the panel commands: a process, a helper, a control button with what it takes, a checkpoint and its scope, and an emoji or none on a turn', () => {
    expect(parseCommand({ do: 'killProcess', sessionId: 's1', processId: 'proc_1', extra: 1 })).toEqual({ do: 'killProcess', sessionId: 's1', processId: 'proc_1' })
    expect(parseCommand({ do: 'stopHelper', sessionId: 's1', helperId: 'sa-0-1', text: 'steer' })).toEqual({ do: 'stopHelper', sessionId: 's1', helperId: 'sa-0-1' })
    expect(parseCommand({ do: 'control', sessionId: 's1', action: { act: 'goal.pause', text: 'ignored' } })).toEqual({ do: 'control', sessionId: 's1', action: { act: 'goal.pause' } })
    expect(parseCommand({ do: 'control', sessionId: 's1', action: { act: 'subgoal.add', text: 'tests pass' } })).toEqual({ do: 'control', sessionId: 's1', action: { act: 'subgoal.add', text: 'tests pass' } })
    expect(parseCommand({ do: 'control', sessionId: 's1', action: { act: 'subgoal.remove', index: 2 } })).toEqual({ do: 'control', sessionId: 's1', action: { act: 'subgoal.remove', index: 2 } })
    expect(parseCommand({ do: 'checkpoints', sessionId: 's1' })).toEqual({ do: 'checkpoints', sessionId: 's1' })
    expect(parseCommand({ do: 'checkpointDiff', sessionId: 's1', checkpoint: 'abc123' })).toEqual({ do: 'checkpointDiff', sessionId: 's1', checkpoint: 'abc123' })
    const folder = { do: 'restore', sessionId: 's1', checkpoint: 'abc123', scope: { kind: 'folder', edits: 'keep' } }
    expect(parseCommand({ ...folder, scope: { ...folder.scope, path: 'ignored' } })).toEqual(folder)
    expect(parseCommand({ ...folder, scope: { kind: 'file', path: 'notes.md' } })).toEqual({ ...folder, scope: { kind: 'file', path: 'notes.md' } })
    expect(parseCommand({ do: 'react', sessionId: 's1', turn: 't1', emoji: '👍' })).toEqual({ do: 'react', sessionId: 's1', turn: 't1', emoji: '👍' })
    expect(parseCommand({ do: 'react', sessionId: 's1', turn: 't1', emoji: null })).toEqual({ do: 'react', sessionId: 's1', turn: 't1', emoji: null })
  })

  it('keep a rewind to a stored row and the text to send there', () => {
    expect(parseCommand({ do: 'rewind', sessionId: 's1', rowId: 7, text: 'again', extra: 1 })).toEqual({ do: 'rewind', sessionId: 's1', rowId: 7, text: 'again' })
  })

  it('keep a branch from a stored row with the key that names it', () => {
    expect(parseCommand({ do: 'branch', sessionId: 's1', rowId: 3, branchId: 'b1', extra: 1 })).toEqual({ do: 'branch', sessionId: 's1', rowId: 3, branchId: 'b1' })
  })

  it('keep an archive or a removal of a chat, and refuse one that names no chat', () => {
    expect(parseCommand({ do: 'archive', sessionId: 's1', archived: true, extra: 1 })).toEqual({ do: 'archive', sessionId: 's1', archived: true })
    expect(parseCommand({ do: 'archive', sessionId: 's1', archived: 'yes' })).toBeNull()
    expect(parseCommand({ do: 'remove', sessionId: 's1', extra: 1 })).toEqual({ do: 'remove', sessionId: 's1' })
    expect(parseCommand({ do: 'remove', sessionId: ' ' })).toBeNull()
    expect(parseCommand({ do: 'remove' })).toBeNull()
  })

  it('keep a pin or an unpin of a chat, and refuse one that says neither', () => {
    expect(parseCommand({ do: 'pin', sessionId: 's1', pinned: true, extra: 1 })).toEqual({ do: 'pin', sessionId: 's1', pinned: true })
    expect(parseCommand({ do: 'pin', sessionId: 's1', pinned: false })).toEqual({ do: 'pin', sessionId: 's1', pinned: false })
    expect(parseCommand({ do: 'pin', sessionId: 's1' })).toBeNull()
    expect(parseCommand({ do: 'pin', pinned: true })).toBeNull()
  })

  it('keep an ask for the versions of a chat, and refuse one that names no chat', () => {
    expect(parseCommand({ do: 'versions', sessionId: 's1', extra: 1 })).toEqual({ do: 'versions', sessionId: 's1' })
    expect(parseCommand({ do: 'versions', sessionId: ' ' })).toBeNull()
    expect(parseCommand({ do: 'versions' })).toBeNull()
    expect(parseCommand({ do: 'readMessages', step: 2, extra: 1 })).toEqual({ do: 'readMessages', step: 2 })
    expect(parseCommand({ do: 'readMessages', step: -1 })).toBeNull()
    expect(parseCommand({ do: 'readMessages', step: 1.5 })).toBeNull()
    expect(parseCommand({ do: 'readMessages' })).toBeNull()
  })

  it('read the queue actions, the busy mode and a denial with words, and drop keys the command does not have', () => {
    const row = { do: 'queued', sessionId: 's1', admissionId: 'a1' }
    expect(parseCommand({ ...row, action: 'sendNow', text: 'ignored' })).toEqual({ ...row, action: 'sendNow' })
    expect(parseCommand({ ...row, action: 'edit', text: 'new words' })).toEqual({ ...row, action: 'edit', text: 'new words' })
    expect(parseCommand({ do: 'tune', sessionId: 's1', set: 'busy', to: 'steer' })).toEqual({ do: 'tune', sessionId: 's1', set: 'busy', to: 'steer' })
    const deny = { do: 'answer', sessionId: 's1', promptId: 'p1', reply: { kind: 'deny', tell: 'use trash-put instead' } }
    expect(parseCommand(deny)).toEqual(deny)
  })

  it('read a target with the parser the settings file uses', () => {
    expect(parseCommand({ do: 'checkTarget', target: { kind: 'remote', host: ' hermes-host.example-tailnet.ts.net ', port: 22 }, into: 'replace' }))
      .toEqual({ do: 'checkTarget', target: { kind: 'remote', host: 'hermes-host.example-tailnet.ts.net' }, into: 'replace' })
    expect(parseCommand({ do: 'checkTarget', target: { kind: 'local' }, into: 'replace' })).toEqual({ do: 'checkTarget', target: { kind: 'local' }, into: 'replace' })
    expect(parseCommand({ do: 'checkTarget', target: { kind: 'url', url: 'https://hermes.example.com', token: 'dropped' }, into: 'replace' }))
      .toEqual({ do: 'checkTarget', target: { kind: 'url', url: 'https://hermes.example.com' }, into: 'replace' })
    expect(parseCommand({ do: 'editTarget', target: { kind: 'local' } })).toEqual({ do: 'editTarget' })
  })

  it('read what a check does with its target, and the edits of the saved servers', () => {
    const lan = { kind: 'ssh', host: '192.168.1.20' }
    for (const into of ['replace', 'addServer', 'addWay']) expect(parseCommand({ do: 'checkTarget', target: lan, into })).toEqual({ do: 'checkTarget', target: lan, into })
    expect(parseCommand({ do: 'useServer', server: 'server-2', extra: 1 })).toEqual({ do: 'useServer', server: 'server-2' })
    expect(parseCommand({ do: 'removeServer', server: 'server-2' })).toEqual({ do: 'removeServer', server: 'server-2' })
    expect(parseCommand({ do: 'arrangeWays', ways: [{ ...lan, port: 22 }, { kind: 'local' }], pick: 'order' })).toEqual({ do: 'arrangeWays', ways: [lan, { kind: 'local' }], pick: 'order' })
  })

  it.each([
    ['a target ssh would read as an option', { do: 'checkTarget', target: { kind: 'remote', host: '-oProxyCommand=true' }, into: 'replace' }],
    ['a check with no target', { do: 'checkTarget' }],
    ['a check that does not say what to do with its target', { do: 'checkTarget', target: { kind: 'local' } }],
    ['a check into something else', { do: 'checkTarget', target: { kind: 'local' }, into: 'everywhere' }],
    ['a pick of no server', { do: 'useServer', server: '' }],
    ['a removal of no server', { do: 'removeServer' }],
    ['ways that are no list', { do: 'arrangeWays', ways: { kind: 'local' }, pick: 'order' }],
    ['a way that is no target', { do: 'arrangeWays', ways: [{ kind: 'local' }, { kind: 'ssh', host: '-oProxyCommand=true' }], pick: 'order' }],
    ['a pick it does not know', { do: 'arrangeWays', ways: [{ kind: 'local' }], pick: 'random' }],
    ['a check of an address that holds a password', { do: 'checkTarget', target: { kind: 'url', url: 'https://ada:secret@hermes.example.com' }, into: 'replace' }],
    ['a check of an address the form would have spelled another way', { do: 'checkTarget', target: { kind: 'url', url: 'hermes.example.com' }, into: 'replace' }],
    ['not an object', 'send'],
    ['an unknown verb', { do: 'format-disk' }],
    ['a verb from the prototype', { do: 'toString' }],
    ['an empty session id', { do: 'stop', sessionId: '' }],
    ['a blank message', { do: 'send', sessionId: 's1', text: '   ' }],
    ['a rewind to row zero', { do: 'rewind', sessionId: 's1', rowId: 0, text: 'again' }],
    ['a rewind to a fractional row', { do: 'rewind', sessionId: 's1', rowId: 1.5, text: 'again' }],
    ['a rewind to a row named as text', { do: 'rewind', sessionId: 's1', rowId: '7', text: 'again' }],
    ['a rewind with a blank message', { do: 'rewind', sessionId: 's1', rowId: 7, text: ' ' }],
    ['a branch from row zero', { do: 'branch', sessionId: 's1', rowId: 0, branchId: 'b1' }],
    ['a branch from a row named as text', { do: 'branch', sessionId: 's1', rowId: '3', branchId: 'b1' }],
    ['a branch with no key', { do: 'branch', sessionId: 's1', rowId: 3 }],
    ['a branch with a blank key', { do: 'branch', sessionId: 's1', rowId: 3, branchId: ' ' }],
    ['an open that names no chat', { do: 'open' }],
    ['an open of a kind of chat Highwing does not know', { do: 'open', ref: { kind: 'session', sessionId: 's1' } }],
    ['an open of a bot with no name', { do: 'open', ref: { kind: 'bot', bot: ' ' } }],
    ['an open of a run with no bot', { do: 'open', ref: { kind: 'run', sessionId: 's9' } }],
    ['an open of a run with no session', { do: 'open', ref: { kind: 'run', bot: 'research' } }],
    ['an open of a new chat with no draft id', { do: 'open', ref: { kind: 'new', bot: 'research', draftId: ' ' } }],
    ['an open of a new chat whose bot is not a name or null', { do: 'open', ref: { kind: 'new', draftId: 'd1' } }],
    ['a first message with no chat', { do: 'start', text: 'hello' }],
    ['a message whose attachments are not a list', { do: 'send', sessionId: 's1', text: 'hello', attachments: 'a-1' }],
    ['a message with a blank attachment id', { do: 'send', sessionId: 's1', text: 'hello', attachments: ['a-1', ' '] }],
    ['a message that names an attachment by more than its id', { do: 'send', sessionId: 's1', text: 'hello', attachments: [{ id: 'a-1', name: 'x.png', kind: 'image' }] }],
    ['a message with more attachments than any message could hold', { do: 'send', sessionId: 's1', text: 'hello', attachments: Array.from({ length: 65 }, (_, i) => `a-${i}`) }],
    ['a first message whose attachments are not a list', { do: 'start', chat: { kind: 'new', bot: null, draftId: 'd1', sessionId: null }, text: 'hello', attachments: {} }],
    ['a first message to a chat that has a session', { do: 'start', chat: { kind: 'new', bot: null, draftId: 'd1', sessionId: 's1' }, text: 'hello' }],
    ['a first message to a chat with no session named', { do: 'start', chat: { kind: 'bot', bot: 'research' }, text: 'hello' }],
    ['a first message to a plain chat', { do: 'start', chat: { kind: 'chat', bot: null, sessionId: null }, text: 'hello' }],
    ['a first message to a chat picked from the list', { do: 'start', chat: { kind: 'chat', sessionId: 's1' }, text: 'hello' }],
    ['an open of a picked chat with no session', { do: 'open', ref: { kind: 'chat', sessionId: ' ' } }],
    ['an open of a linked chat with no session', { do: 'open', ref: { kind: 'link', sessionId: ' ' } }],
    ['a new bot with no name', { do: 'createBot', draft: { name: ' ', description: '', model: null, persona: '' } }],
    ['a new bot whose description is not text', { do: 'createBot', draft: { name: 'Rae', description: 7, model: null, persona: '' } }],
    ['a new bot whose persona is missing', { do: 'createBot', draft: { name: 'Rae', description: '', model: null } }],
    ['a new bot whose model is not a model', { do: 'createBot', draft: { name: 'Rae', description: '', model: { id: 'm' }, persona: '' } }],
    ['a new bot whose model is left out', { do: 'createBot', draft: { name: 'Rae', description: '', persona: '' } }],
    ['a new bot with no draft', { do: 'createBot', picture: null }],
    ['a bot made from a template that is not one', { do: 'createFromTemplate', template: 'cook', answers: { name: 'Ledger', folder: '', time: '' }, picture: PICTURE }],
    ['a bot made from a template with an answer left out', { do: 'createFromTemplate', template: 'bot-builder', answers: { name: 'Ledger', folder: '' }, picture: PICTURE }],
    ['a bot made from a template with an answer that is not text', { do: 'createFromTemplate', template: 'bot-builder', answers: { name: 'Ledger', folder: 7, time: '' }, picture: PICTURE }],
    ['a bot made from a template with no picture', { do: 'createFromTemplate', template: 'bot-builder', answers: { name: 'Ledger', folder: '', time: '' }, picture: null }],
    ['a bot made from a template whose picture is not an image', { do: 'createFromTemplate', template: 'bot-builder', answers: { name: 'Ledger', folder: '', time: '' }, picture: 'data:text/plain;base64,aGVsbG8=' }],
    ['a new bot with no picture named', { do: 'createBot', draft: { name: 'Rae', description: '', model: null, persona: '' } }],
    ['a new bot whose picture is text', { do: 'createBot', draft: { name: 'Rae', description: '', model: null, persona: '' }, picture: `data:image/png;base64,${Buffer.from('not a picture').toString('base64')}` }],
    ['a new bot whose picture is a GIF', { do: 'createBot', draft: { name: 'Rae', description: '', model: null, persona: '' }, picture: `data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}` }],
    ['a new bot whose picture is over 2 MB', { do: 'createBot', draft: { name: 'Rae', description: '', model: null, persona: '' }, picture: OVERSIZED }],
    ['a new bot whose picture is a file path', { do: 'createBot', draft: { name: 'Rae', description: '', model: null, persona: '' }, picture: '/home/me/rae.png' }],
    ['a drawing with no prompt', { do: 'generatePicture', prompt: '  ' }],
    ['a pet picture with no slug', { do: 'petPicture', slug: '', url: null }],
    ['a pet picture whose sheet is not a web address', { do: 'petPicture', slug: 'tabby', url: 'file:///etc/passwd' }],
    ['a pet picture with no sheet named', { do: 'petPicture', slug: 'tabby' }],
    ['a pet picture whose slug climbs out of the pets folder', { do: 'petPicture', slug: '../../x', url: null }],
    ['a pet picture whose slug is a full path', { do: 'petPicture', slug: '/abs', url: null }],
    ['a pet picture whose slug holds a slash', { do: 'petPicture', slug: 'pets/tabby', url: null }],
    ['a pet picture whose slug holds a backslash', { do: 'petPicture', slug: 'a\\b', url: null }],
    ['a pet picture whose slug starts with a Windows drive', { do: 'petPicture', slug: 'D:x', url: null }],
    ['a pet picture whose slug holds a colon', { do: 'petPicture', slug: 'tab:by', url: null }],
    ['a pet picture whose slug is the folder itself', { do: 'petPicture', slug: '.', url: null }],
    ['a pet picture whose slug is the folder above', { do: 'petPicture', slug: '..', url: null }],
    ['a pet picture whose slug has spaces Hermes would trim', { do: 'petPicture', slug: ' tabby', url: null }],
    ['a model list for a bot with no name', { do: 'botModels', bot: ' ' }],
    ['a model list that names no bot', { do: 'botModels' }],
    ['a config token for a bot with no name', { do: 'configStamp', bot: ' ' }],
    ['a config token that names no bot', { do: 'configStamp' }],
    ['details of a bot with no name', { do: 'describeBot', bot: '' }],
    ['the password managers of a bot with no name', { do: 'passwordManagers', bot: ' ' }],
    ['a password manager Highwing does not set up', { do: 'usePasswordManager', bot: 'rae', manager: 'local', use: true }],
    ['a use that is not true or false', { do: 'usePasswordManager', bot: 'rae', manager: 'bitwarden', use: 'yes' }],
    ['an unlock with no password', { do: 'unlockPasswordManager', bot: 'rae', manager: 'bitwarden', password: '' }],
    ['an unlock whose password is no text', { do: 'unlockPasswordManager', bot: 'rae', manager: 'bitwarden', password: 7 }],
    ['a lock that names no manager', { do: 'lockPasswordManager', bot: 'rae' }],
    ['a tool server with no name', { do: 'addToolServer', bot: 'rae', setup: { kind: 'command', name: ' ', command: 'npx', args: [] } }],
    ['a tool server at an address that is not a web page', { do: 'addToolServer', bot: 'rae', setup: { kind: 'address', name: 'x', url: 'file:///etc/passwd', headers: [] } }],
    ['a tool server header with no value', { do: 'addToolServer', bot: 'rae', setup: { kind: 'address', name: 'x', url: 'https://x.example', headers: [{ name: 'Authorization', value: '' }] } }],
    ['a tool server command with no command', { do: 'addToolServer', bot: 'rae', setup: { kind: 'command', name: 'x', command: '', args: [] } }],
    ['a tool server command whose arguments are not text', { do: 'addToolServer', bot: 'rae', setup: { kind: 'command', name: 'x', command: 'npx', args: [7] } }],
    ['a tool server of a kind Highwing does not add', { do: 'addToolServer', bot: 'rae', setup: { kind: 'preset', name: 'x' } }],
    ['the removal of a tool server with no name', { do: 'removeToolServer', bot: 'rae', name: '' }],
    ['a plugin switch with no key', { do: 'setPlugin', bot: null, key: ' ', enabled: true }],
    ['a plugin switch with no state', { do: 'setPlugin', bot: null, key: 'kanban' }],
    ['a plugin switch for a bot with a blank name', { do: 'setPlugin', bot: ' ', key: 'kanban', enabled: true }],
    ['a toolset switch with no name', { do: 'setToolset', bot: null, name: ' ', enabled: true }],
    ['a toolset switch with no state', { do: 'setToolset', bot: null, name: 'web' }],
    ['a toolset switch for a bot with a blank name', { do: 'setToolset', bot: ' ', name: 'web', enabled: true }],
    ['a computer use read for a bot with a blank name', { do: 'computerUse', bot: ' ' }],
    ['a setup with no key', { do: 'startToolsetSetup', bot: null, toolset: 'computer_use', key: ' ' }],
    ['a setup with no toolset', { do: 'startToolsetSetup', bot: null, key: 'cua_driver' }],
    ['a setup log for a bot with a blank name', { do: 'toolsetSetup', bot: ' ' }],
    ['the tool servers of a bot with a blank name', { do: 'toolServers', bot: ' ' }],
    ['the tool servers of no bot named at all', { do: 'toolServers' }],
    ['the routines of a bot with no name', { do: 'listRoutines', bot: '' }],
    ['a routine control that names no routine', { do: 'controlRoutine', bot: 'rae', routine: '', action: 'pause' }],
    ['a routine control Hermes has no action for', { do: 'controlRoutine', bot: 'rae', routine: 'a1', action: 'run' }],
    ['an edit that changes nothing', { do: 'editBot', bot: 'rae', edit: {}, revision: 2 }],
    ['a mark that is not one of the four', { do: 'markBot', bot: 'rae', mark: 'flip' }],
    ['an up-front open of a bot\'s chat', { do: 'open', ref: { kind: 'bot', bot: 'rae' }, upFront: true }],
    ['an up-front open of a new chat in no bot', { do: 'open', ref: { kind: 'new', bot: null, draftId: 'd1' }, upFront: true }],
    ['an up-front flag that is not true', { do: 'open', ref: { kind: 'new', bot: 'rae', draftId: 'd1' }, upFront: false }],
    ['a mark for a bot with no name', { do: 'markBot', bot: ' ', mark: 'pin' }],
    ['a mute that is not on or off', { do: 'setBotMuted', bot: 'rae', muted: 'yes' }],
    ['an unread mark for a bot with no name', { do: 'setBotUnread', bot: '', unread: true }],
    ['an unread mark that is not on or off', { do: 'setBotUnread', bot: 'rae' }],
    ['a roster refresh, which only Electron main asks for', { do: 'refreshBots' }],
    ['an edit to a blank name', { do: 'editBot', bot: 'rae', edit: { name: '  ' }, revision: 2 }],
    ['an edit whose persona is not text', { do: 'editBot', bot: 'rae', edit: { persona: 7 }, revision: 2 }],
    ['an edit with no revision', { do: 'editBot', bot: 'rae', edit: { persona: 'x' } }],
    ['an edit at a negative revision', { do: 'editBot', bot: 'rae', edit: { persona: 'x' }, revision: -1 }],
    ['an edit at a fractional revision', { do: 'editBot', bot: 'rae', edit: { persona: 'x' }, revision: 1.5 }],
    ['a picture a window sends as bytes', { do: 'setBotPicture', bot: 'rae', data: PICTURE }],
    ['a picture removal for a bot with no name', { do: 'removeBotPicture', bot: ' ' }],
    ['a pet for a bot with no name', { do: 'drawBotPicture', bot: ' ' }],
    ['a pet for a bot that is not named in text', { do: 'drawBotPicture', bot: 7 }],
    ['pets drawn from nothing typed', { do: 'sketchBotPets', bot: 'rae', idea: { from: 'words', words: '  ' } }],
    ['pets drawn from an idea of no kind', { do: 'sketchBotPets', bot: 'rae', idea: { from: 'picture', words: 'x' } }],
    ['pets drawn for a bot with no name', { do: 'sketchBotPets', bot: ' ', idea: { from: 'bot' } }],
    ['a pet named by its picture alone', { do: 'useBotPet', bot: 'rae', pet: { from: 'picture', data: PICTURE } }],
    ['a gallery pet whose slug climbs out of the pets folder', { do: 'useBotPet', bot: 'rae', pet: { from: 'gallery', slug: '../x', url: null } }],
    ['a gallery pet whose sheet is not a web address', { do: 'useBotPet', bot: 'rae', pet: { from: 'gallery', slug: 'tabby', url: 'file:///etc/passwd' } }],
    ['a drawn pet with no id', { do: 'useBotPet', bot: 'rae', pet: { from: 'drawn', sketch: ' ' } }],
    ['the picture of a bot with no name', { do: 'botPicture', bot: ' ' }],
    ['a blank first message', { do: 'start', chat: { kind: 'bot', bot: 'research', sessionId: null }, text: '' }],
    ['a reply of the wrong kind', { do: 'answer', sessionId: 's1', promptId: 'p1', reply: { kind: 'choice', value: 1 } }],
    ['a prompt answered with a request\'s reply', { do: 'answer', sessionId: 's1', promptId: 'p1', reply: { kind: 'skip' } }],
    ['a request answered with a prompt\'s reply', { do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'choice', value: 'once' } }],
    ['a secret with no value', { do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'secret' } }],
    ['a lock whose answer is one string', { do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'lock', question: 'q0', answer: 'prod' } }],
    ['a connector answer with a value that is not text', { do: 'answer', sessionId: 's1', requestId: 'r1', reply: { kind: 'connect', target: 'github', as: 'approved', values: { TOKEN: 1 } } }],
    ['a denial that tells Hermes nothing', { do: 'answer', sessionId: 's1', promptId: 'p1', reply: { kind: 'deny', tell: ' ' } }],
    ['an action a queue row never offers', { do: 'queued', sessionId: 's1', admissionId: 'a1', action: 'reorder' }],
    ['a queue action that names no row', { do: 'queued', sessionId: 's1', action: 'cancel' }],
    ['an edit with no text', { do: 'queued', sessionId: 's1', admissionId: 'a1', action: 'edit', text: '' }],
    ['a busy mode Hermes does not have', { do: 'tune', sessionId: 's1', set: 'busy', to: 'drop' }],
    ['a non-boolean start', { do: 'reconnect', start: 'yes' }],
    ['a move to no folder', { do: 'move', sessionId: 's1', cwd: ' ' }],
    ['a compression with a blank focus', { do: 'compress', sessionId: 's1', focus: '' }],
    ['an export in a format Hermes does not render', { do: 'export', sessionId: 's1', format: 'pdf' }],
    ['a side prompt of no kind Hermes has', { do: 'side', sessionId: 's1', kind: 'aside', text: 'why?' }],
    ['a side question with no words', { do: 'side', sessionId: 's1', kind: 'btw', text: ' ' }],
    ['an effort Hermes does not take', { do: 'tune', sessionId: 's1', set: 'effort', to: 'turbo' }],
    ['a fast switch with a word for on', { do: 'tune', sessionId: 's1', set: 'fast', on: 'on' }],
    ['a YOLO switch with a word for on', { do: 'tune', sessionId: 's1', set: 'yolo', on: 'on' }],
    ['an approval mode Hermes does not have', { do: 'tune', sessionId: 's1', set: 'approvals', to: 'auto' }],
    ['a path completion for a word that is not a mention', { do: 'completePath', sessionId: 's1', word: 'not' }],
    ['a path completion with no word', { do: 'completePath', sessionId: 's1' }],
    ['a YOLO switch with no chat', { do: 'tune', set: 'yolo', on: true }],
    ['a pick with no provider', { do: 'pickModel', sessionId: 's1', model: { id: 'm', provider: '', providerName: '' } }],
    ['models of no bot', { do: 'botModelSettings', bot: null }],
    ['a default model for no bot', { do: 'setBotModel', model: { id: 'm', provider: 'p', providerName: 'P' } }],
    ['a default model with no provider', { do: 'setBotModel', bot: 'research', model: { id: 'm', provider: '', providerName: '' } }],
    ['a default model confirmed with a word', { do: 'setBotModel', bot: 'research', model: { id: 'm', provider: 'p', providerName: 'P' }, confirm: 'yes' }],
    ['a backup with no model named', { do: 'setBotBackup', bot: 'research' }],
    ['a backup with no id', { do: 'setBotBackup', bot: 'research', model: { provider: 'p', providerName: 'P' } }],
    ['a pick with a blank confirm token', { do: 'pickModel', sessionId: 's1', model: { id: 'm', provider: 'p', providerName: 'P' }, confirm: ' ' }],
    ['a kill that names no process', { do: 'killProcess', sessionId: 's1', processId: ' ' }],
    ['a stop that names no helper', { do: 'stopHelper', sessionId: 's1', helperId: ' ' }],
    ['a stop of a helper in no chat', { do: 'stopHelper', helperId: 'sa-0-1' }],
    ['a button Hermes does not serve', { do: 'control', sessionId: 's1', action: { act: 'goal.delete' } }],
    ['a criterion with no words', { do: 'control', sessionId: 's1', action: { act: 'subgoal.add', text: ' ' } }],
    ['a criterion removed at place zero', { do: 'control', sessionId: 's1', action: { act: 'subgoal.remove', index: 0 } }],
    ['a diff of no checkpoint', { do: 'checkpointDiff', sessionId: 's1', checkpoint: '' }],
    ['a restore of a scope Hermes does not have', { do: 'restore', sessionId: 's1', checkpoint: 'abc123', scope: { kind: 'folder', edits: 'merge' } }],
    ['a restore of a file with no path', { do: 'restore', sessionId: 's1', checkpoint: 'abc123', scope: { kind: 'file', path: ' ' } }],
    ['a blank emoji', { do: 'react', sessionId: 's1', turn: 't1', emoji: ' ' }],
    ['a reaction on no turn', { do: 'react', sessionId: 's1', emoji: '👍' }],
    ['a new window for no chat', { do: 'popOut', bot: 'research' }],
    ['a new window for a chat with a blank bot', { do: 'popOut', sessionId: 's1', bot: ' ' }],
    ['a new window that leaves out whose chat it is', { do: 'popOut', sessionId: 's1' }],
    ['a mode Highwing does not have', { do: 'setMode', mode: 'inbox' }],
    ['a mode switch that names no mode', { do: 'setMode' }],
    ['a theme Highwing does not have', { do: 'setTheme', theme: 'sepia' }],
    ['a theme pick that names no theme', { do: 'setTheme' }],
    ['an accent Highwing does not have', { do: 'setAccent', accent: 'teal' }],
    ['an accent pick that names no accent', { do: 'setAccent' }],
    ['a notice switch of a kind Highwing does not have', { do: 'setNotice', kind: 'plugins', on: false }],
    ['a notice switch of the first file\'s groups', { do: 'setNotice', kind: 'asks', on: false }],
    ['a notice switch that says neither on nor off', { do: 'setNotice', kind: 'reply', on: 'no' }],
    ['a closed toast that names no toast', { do: 'dismissToast' }],
    ['a closed toast named by words', { do: 'dismissToast', id: '3' }],
    ['a closed toast named by a fraction', { do: 'dismissToast', id: 1.5 }],
    ['a covered chat that says neither covered nor not', { do: 'coverChat', covered: 'yes' }],
    ['a covered chat that names no state', { do: 'coverChat' }],
    ['a sounds pick of a cue Highwing does not have', { do: 'setSounds', sounds: { muted: false, cue: 'gong' } }],
    ['a sounds pick that says neither muted nor not', { do: 'setSounds', sounds: { muted: 'no', cue: 'bell' } }],
    ['a sounds pick with more than sounds', { do: 'setSounds', sounds: { muted: false, cue: 'bell', volume: 11 } }],
    ['a sounds pick that names no sounds', { do: 'setSounds' }],
    ['a sounds pick that changes nothing', { do: 'setSounds', sounds: {} }],
    ['a sidebar width Highwing does not have', { do: 'setSidebarWidth', width: 'narrow' }],
    ['a sidebar width pick that names no width', { do: 'setSidebarWidth' }],
    ['a send key Highwing does not have', { do: 'setSendKey', sendKey: 'altEnter' }],
    ['a send key pick that names no key', { do: 'setSendKey' }],
    ['key bindings that name no bindings', { do: 'setKeyBindings' }],
    ['a key binding of a shortcut Highwing does not have', { do: 'setKeyBindings', keyBindings: { launch: { mod: 'command', shift: false, key: 'l' } } }],
    ['a key binding on a modifier Highwing does not have', { do: 'setKeyBindings', keyBindings: { palette: { mod: 'super', shift: false, key: 'l' } } }],
    ['a key binding with no key', { do: 'setKeyBindings', keyBindings: { palette: { mod: 'command', shift: false, key: '' } } }],
    ['a key binding with a key longer than any key name', { do: 'setKeyBindings', keyBindings: { palette: { mod: 'command', shift: false, key: 'x'.repeat(33) } } }],
    ['a key binding with more than a chord', { do: 'setKeyBindings', keyBindings: { palette: { mod: 'command', shift: false, key: 'l', run: 'rm -rf /' } } }],
    ['a show-work pick Highwing does not have', { do: 'setShowWork', showWork: 'nothing' }],
    ['a show-work pick that names no level', { do: 'setShowWork' }],
    ['a spell-check pick that is no boolean', { do: 'setSpellCheck', spellCheck: 'false' }],
    ['a spell-check pick that names no choice', { do: 'setSpellCheck' }],
    ['a link-previews pick that is no boolean', { do: 'setLinkPreviews', linkPreviews: 'false' }],
    ['a link-previews pick that names no choice', { do: 'setLinkPreviews' }],
    ['a link preview of no link', { do: 'linkPreview' }],
    ['a link preview of a link that is no text', { do: 'linkPreview', url: 7 }],
    ['a link preview of a mail link', { do: 'linkPreview', url: 'mailto:someone@example.com' }],
    ['a link preview of a file', { do: 'linkPreview', url: 'file:///etc/hostname' }],
    ['a link preview of a link longer than any reply holds', { do: 'linkPreview', url: `https://example.com/${'a'.repeat(2048)}` }],
    ['a follow-screen pick that is no boolean', { do: 'setFollowScreen', followScreen: 'true' }],
    ['a follow-screen pick that names no choice', { do: 'setFollowScreen' }],
    ['an update-check pick that is no boolean', { do: 'setUpdateCheck', updateCheck: 'false' }],
    ['an update-check pick that names no choice', { do: 'setUpdateCheck' }],
    ['an appearance pick that names no appearance', { do: 'setAppearance' }],
    ['an appearance with a font size out of range', { do: 'setAppearance', appearance: { ...DEFAULT_APPEARANCE, fonts: { ...DEFAULT_APPEARANCE.fonts, code: { family: null, size: 400 } } } }],
    ['a rename with AI of no chat', { do: 'retitle' }],
    ['a snooze of no chat', { do: 'snooze', until: 1_800_000_000_000 }],
    ['a snooze to no time', { do: 'snooze', sessionId: 's1' }],
    ['a snooze to a time that is no whole number', { do: 'snooze', sessionId: 's1', until: 1.5 }],
    ['a snooze to a time before 1970', { do: 'snooze', sessionId: 's1', until: -1 }],
    ['a snooze to a time as text', { do: 'snooze', sessionId: 's1', until: '1800000000000' }]
  ])('refuse %s', (_, raw) => {
    expect(parseCommand(raw)).toBeNull()
  })

  it('keep a web page to preview or browse, and where the page sits', () => {
    expect(parseCommand({ do: 'preview', url: 'http://localhost:5173/', label: 'x' })).toEqual({ do: 'preview', url: 'http://localhost:5173/' })
    expect(parseCommand({ do: 'browse', url: 'https://example.com/docs' })).toEqual({ do: 'browse', url: 'https://example.com/docs' })
    expect(parseCommand({ do: 'placePreview', rect: { x: 600, y: 56, width: 580, height: 804, z: 1 } })).toEqual({ do: 'placePreview', rect: { x: 600, y: 56, width: 580, height: 804 } })
    expect(parseCommand({ do: 'placePreview', rect: null })).toEqual({ do: 'placePreview', rect: null })
    expect(parseCommand({ do: 'openPreview', path: '/etc/passwd' })).toEqual({ do: 'openPreview' })
  })

  it('keep a new group chat whose name and bots Hermes could take, trimmed and in the order given', () => {
    const draft = { group: 'launch-plan', name: ' Launch plan ', bots: ['default', 'sam', 'juno'] }
    expect(parseCommand({ do: 'createGroup', draft: { ...draft, colour: 'ink' }, extra: 1 })).toEqual({ do: 'createGroup', draft: { ...draft, name: 'Launch plan' } })
    expect(parseCommand({ do: 'createGroup', draft: { ...draft, bots: ['a', 'b', 'c', 'd', 'e', 'f'], name: 'x'.repeat(200) } })).toMatchObject({ draft: { bots: { length: 6 } } })
  })

  it.each([
    ['no draft', {}],
    ['an id Hermes would not take', { draft: { group: 'launch plan', name: 'Launch plan', bots: ['default', 'sam'] } }],
    ['a blank name', { draft: { group: 'g', name: '  ', bots: ['default', 'sam'] } }],
    ['a name too long for Hermes', { draft: { group: 'g', name: 'x'.repeat(201), bots: ['default', 'sam'] } }],
    ['one bot', { draft: { group: 'g', name: 'G', bots: ['default'] } }],
    ['seven bots', { draft: { group: 'g', name: 'G', bots: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } }],
    ['a bot twice', { draft: { group: 'g', name: 'G', bots: ['sam', 'sam'] } }],
    ['a blank bot', { draft: { group: 'g', name: 'G', bots: ['sam', ' '] } }]
  ])('refuse a new group chat with %s', (_, raw) => {
    expect(parseCommand({ do: 'createGroup', ...raw })).toBeNull()
  })

  it('keep a message and a Stop for a group Hermes could name, and open it by its id', () => {
    expect(parseCommand({ do: 'sendToGroup', group: 'launch-plan', text: '@sam go', extra: 1 })).toEqual({ do: 'sendToGroup', group: 'launch-plan', text: '@sam go' })
    expect(parseCommand({ do: 'stopGroup', group: 'launch-plan', cancel: 'all' })).toEqual({ do: 'stopGroup', group: 'launch-plan' })
    expect(parseCommand({ do: 'deleteGroup', group: 'launch-plan', cancel_id: 'x' })).toEqual({ do: 'deleteGroup', group: 'launch-plan' })
    expect(parseCommand({ do: 'open', ref: { kind: 'group', group: 'launch-plan', over: 'sam' } })).toEqual({ do: 'open', ref: { kind: 'group', group: 'launch-plan' } })
  })

  it('keep a group chat rename trimmed, up to the 200 characters Hermes takes', () => {
    expect(parseCommand({ do: 'renameGroup', group: 'launch-plan', name: '  Ship plan ', event_id: 'e1' })).toEqual({ do: 'renameGroup', group: 'launch-plan', name: 'Ship plan' })
    expect(parseCommand({ do: 'renameGroup', group: 'launch-plan', name: ` ${'x'.repeat(200)} ` })).toMatchObject({ name: 'x'.repeat(200) })
  })

  it.each([
    ['a rename to a blank name', { do: 'renameGroup', group: 'launch-plan', name: '   ' }],
    ['a rename to a name too long for Hermes', { do: 'renameGroup', group: 'launch-plan', name: 'x'.repeat(201) }],
    ['a rename with no name', { do: 'renameGroup', group: 'launch-plan' }],
    ['a rename of an id Hermes would not take', { do: 'renameGroup', group: 'launch plan', name: 'Ship plan' }],
    ['a delete of no group', { do: 'deleteGroup' }],
    ['a delete of an id Hermes would not take', { do: 'deleteGroup', group: '-plan' }],
    ['a message with no words', { do: 'sendToGroup', group: 'launch-plan', text: '  ' }],
    ['a message to an id Hermes would not take', { do: 'sendToGroup', group: 'launch plan', text: 'hi' }],
    ['a Stop of no group', { do: 'stopGroup' }],
    ['an open of a group with no id', { do: 'open', ref: { kind: 'group' } }],
    ['a first message that would start a group', { do: 'start', chat: { kind: 'group', group: 'launch-plan', sessionId: null }, text: 'hi' }]
  ])('refuse %s', (_, raw) => {
    expect(parseCommand(raw)).toBeNull()
  })

  it('keep a new window for a chat, with its bot or with none', () => {
    expect(parseCommand({ do: 'popOut', sessionId: 's1', bot: 'research', extra: 1 })).toEqual({ do: 'popOut', sessionId: 's1', bot: 'research' })
    expect(parseCommand({ do: 'popOut', sessionId: 's1', bot: null })).toEqual({ do: 'popOut', sessionId: 's1', bot: null })
  })

  it('keep a mode switch', () => {
    expect(parseCommand({ do: 'setMode', mode: 'chats', extra: 1 })).toEqual({ do: 'setMode', mode: 'chats' })
    expect(parseCommand({ do: 'setMode', mode: 'bots' })).toEqual({ do: 'setMode', mode: 'bots' })
  })

  it.each(['system', 'light', 'dark'] satisfies Theme[])('keep a pick of the %s theme', theme => {
    expect(parseCommand({ do: 'setTheme', theme, extra: 1 })).toEqual({ do: 'setTheme', theme })
  })

  it.each(['bot', 'ink', 'slate', 'plum', 'olive', 'mauve', 'umber'] satisfies Accent[])('keep a pick of the %s accent', accent => {
    expect(parseCommand({ do: 'setAccent', accent, extra: 1 })).toEqual({ do: 'setAccent', accent })
  })

  it.each(['enabled', 'toasts', 'approval', 'input', 'reply', 'failed', 'process', 'job', 'credits'] as const)('keep a switch of %s', kind => {
    expect(parseCommand({ do: 'setNotice', kind, on: false, extra: 1 })).toEqual({ do: 'setNotice', kind, on: false })
  })

  it('keep a test notification, a closed toast, a covered chat and a sounds pick, and nothing else they carry', () => {
    expect(parseCommand({ do: 'testNotice', extra: 1 })).toEqual({ do: 'testNotice' })
    expect(parseCommand({ do: 'dismissToast', id: 3, extra: 1 })).toEqual({ do: 'dismissToast', id: 3 })
    expect(parseCommand({ do: 'coverChat', covered: true, extra: 1 })).toEqual({ do: 'coverChat', covered: true })
    expect(parseCommand({ do: 'setSounds', sounds: { muted: true, cue: 'bell' }, extra: 1 })).toEqual({ do: 'setSounds', sounds: { muted: true, cue: 'bell' } })
    expect(parseCommand({ do: 'setSounds', sounds: { cue: 'bell' } })).toEqual({ do: 'setSounds', sounds: { cue: 'bell' } })
  })

  it.each(['full', 'compact'] satisfies SidebarWidth[])('keep a pick of the %s sidebar', width => {
    expect(parseCommand({ do: 'setSidebarWidth', width, extra: 1 })).toEqual({ do: 'setSidebarWidth', width })
  })

  it('keep key bindings, with a shortcut left with no keys', () => {
    expect(parseCommand({ do: 'setKeyBindings', keyBindings: PALETTE_ON_L, extra: 1 })).toEqual({ do: 'setKeyBindings', keyBindings: PALETTE_ON_L })
  })

  it.each(['enter', 'modEnter'] satisfies SendKey[])('keep a pick of the %s send key', sendKey => {
    expect(parseCommand({ do: 'setSendKey', sendKey, extra: 1 })).toEqual({ do: 'setSendKey', sendKey })
  })

  it.each(['replies', 'actions', 'all'] satisfies ShowWork[])('keep a pick to show %s of the bot\'s work', showWork => {
    expect(parseCommand({ do: 'setShowWork', showWork, extra: 1 })).toEqual({ do: 'setShowWork', showWork })
  })

  it.each([true, false])('keep update check set to %s', updateCheck => {
    expect(parseCommand({ do: 'setUpdateCheck', updateCheck, extra: 1 })).toEqual({ do: 'setUpdateCheck', updateCheck })
  })

  it('keeps a check now and drops what comes with it', () => {
    expect(parseCommand({ do: 'checkUpdate', extra: 1 })).toEqual({ do: 'checkUpdate' })
  })

  it('keeps a restart to update and drops what comes with it', () => {
    expect(parseCommand({ do: 'installUpdate', version: '9.9.9' })).toEqual({ do: 'installUpdate' })
  })

  it.each([true, false])('keep follow screen set to %s', followScreen => {
    expect(parseCommand({ do: 'setFollowScreen', followScreen, extra: 1 })).toEqual({ do: 'setFollowScreen', followScreen })
  })

  it.each([true, false])('keep spell check set to %s', spellCheck => {
    expect(parseCommand({ do: 'setSpellCheck', spellCheck, extra: 1 })).toEqual({ do: 'setSpellCheck', spellCheck })
  })

  it.each([true, false])('keep link previews set to %s', linkPreviews => {
    expect(parseCommand({ do: 'setLinkPreviews', linkPreviews, extra: 1 })).toEqual({ do: 'setLinkPreviews', linkPreviews })
  })

  it('keep the link a preview is asked for', () => {
    expect(parseCommand({ do: 'linkPreview', url: 'https://example.com/a#b', extra: 1 })).toEqual({ do: 'linkPreview', url: 'https://example.com/a#b' })
  })

  it('keep a snooze and a wake', () => {
    expect(parseCommand({ do: 'snooze', sessionId: 's1', until: 1_800_000_000_000, extra: 1 })).toEqual({ do: 'snooze', sessionId: 's1', until: 1_800_000_000_000 })
    expect(parseCommand({ do: 'snooze', sessionId: 's1', until: null })).toEqual({ do: 'snooze', sessionId: 's1', until: null })
  })

  it('keep the project commands, a new chat in a project folder, and refuse one with no project', () => {
    expect(parseCommand({ do: 'projects', bot: null })).toEqual({ do: 'projects', bot: null })
    expect(parseCommand({ do: 'projectChats', bot: 'research', project: 'p1', extra: 1 })).toEqual({ do: 'projectChats', bot: 'research', project: 'p1' })
    expect(parseCommand({ do: 'createProject', bot: null, name: 'Site', folder: '/srv/site' })).toEqual({ do: 'createProject', bot: null, name: 'Site', folder: '/srv/site' })
    expect(parseCommand({ do: 'renameProject', bot: 'research', project: 'p1', name: 'Web' })).toEqual({ do: 'renameProject', bot: 'research', project: 'p1', name: 'Web' })
    expect(parseCommand({ do: 'deleteProject', bot: 'research', project: 'p1' })).toEqual({ do: 'deleteProject', bot: 'research', project: 'p1' })
    expect(parseCommand({ do: 'deleteProject', bot: 'research', project: '' })).toBeNull()
    expect(parseCommand({ do: 'createProject', bot: null, name: 'Site', folder: ' ' })).toBeNull()
    expect(parseCommand({ do: 'projects' })).toBeNull()
    expect(parseCommand({ do: 'open', ref: { kind: 'new', bot: 'research', draftId: 'd1', folder: '/srv/site' } })).toEqual({ do: 'open', ref: { kind: 'new', bot: 'research', draftId: 'd1', folder: '/srv/site' } })
    expect(parseCommand({ do: 'open', ref: { kind: 'new', bot: 'research', draftId: 'd1', folder: '' } })).toBeNull()
    expect(parseCommand({ do: 'start', chat: { kind: 'new', bot: null, draftId: 'd1', folder: '/srv/site', sessionId: null }, text: 'hi' }))
      .toEqual({ do: 'start', chat: { kind: 'new', bot: null, draftId: 'd1', folder: '/srv/site', sessionId: null }, text: 'hi', attachments: [] })
  })

  it.each([
    'mailto:someone@example.com', 'file:///etc/passwd', 'javascript:alert(1)', '/tmp/site/index.html', 'highwing://chat', ''
  ])('refuse to preview or browse %s', url => {
    expect(parseCommand({ do: 'preview', url })).toBeNull()
    expect(parseCommand({ do: 'browse', url })).toBeNull()
  })

  it.each([
    ['no rect', {}],
    ['a negative place', { rect: { x: -1, y: 0, width: 10, height: 10 } }],
    ['a size that is no number', { rect: { x: 0, y: 0, width: '10', height: 10 } }],
    ['an endless size', { rect: { x: 0, y: 0, width: Infinity, height: 10 } }]
  ])('refuse a place for the page with %s', (_, raw) => {
    expect(parseCommand({ do: 'placePreview', ...raw })).toBeNull()
  })

  it('cover every command verb', () => {
    expect(Object.keys(validators).sort()).toEqual([
      'accountUsage', 'addToolServer', 'answer', 'answerScreenAsk', 'appSignIn', 'apps', 'archive', 'arrangeWays', 'botModelSettings', 'botModels', 'botPicture', 'branch', 'browse', 'canDeleteBots', 'canGeneratePicture', 'checkScreen', 'checkTarget', 'checkUpdate', 'checkpointDiff',
      'checkpoints', 'closePreview', 'completePath', 'compress', 'computerUse', 'configStamp', 'connectApp', 'contextBreakdown', 'control', 'controlRoutine', 'coverChat', 'createBot', 'createFromTemplate', 'createGroup', 'createProject', 'deleteBot', 'deleteGroup', 'deleteProject', 'describeBot', 'discard',
      'dismissToast', 'done', 'drawBotPicture', 'editBot', 'editTarget', 'examples', 'export', 'generatePicture', 'handBack', 'hideProject', 'installPlugin', 'installScreen', 'installUpdate', 'keepTarget', 'killProcess', 'linkPreview', 'listRoutines', 'loadEarlier', 'lockPasswordManager', 'markBot', 'memory', 'models', 'move',
      'open', 'openPreview', 'passwordManagers', 'petPicture', 'pets', 'pickModel', 'pin', 'placePreview', 'pluginCatalog', 'plugins', 'popOut', 'preview', 'previewLibraryItem', 'projectChats', 'projects', 'queued', 'react', 'readLibrary', 'readMessages', 'reconnect',
      'reloadPreview', 'remove', 'removeApp', 'removeBotPicture', 'removeMemory', 'removeServer', 'removeToolServer', 'rename', 'renameGroup', 'renameProject', 'resetTaskModels', 'restore', 'retitle', 'rewind', 'saveLibraryItem', 'saveMemory', 'send',
      'sendToGroup', 'setAccent', 'setAppearance', 'setBotBackup', 'setBotModel', 'setBotMuted', 'setBotUnread', 'setFollowScreen', 'setKeyBindings', 'setLinkPreviews', 'setMode', 'setNotice', 'setOnClose', 'setPlugin', 'setSendKey', 'setShowWork', 'setSidebarWidth', 'setSkill', 'setSounds', 'setSpellCheck', 'setTaskModel', 'setTheme', 'setToolset', 'setUpdateCheck', 'side', 'sketchBotPets', 'skillText', 'snooze', 'speechToText', 'start', 'startScreen', 'startToolsetSetup', 'stop', 'stopCheck', 'stopGroup', 'stopHelper',
      'takeControl', 'taskModels', 'testNotice', 'toolServers', 'tools', 'toolsetSetup', 'tune', 'unlockPasswordManager', 'useBotPet', 'usePasswordManager', 'useServer', 'versions'
    ])
  })
})

const CATALOG: readonly CatalogPlugin[] = [
  { name: 'mem0', description: 'Memory.', tier: 'community', category: 'memory', maintainer: 'mem0ai', version: '1.3.0', platforms: [], stars: 3, featured: null, repo: 'https://github.com/mem0ai/mem0', image: null }
]
const still = <T>(value: T) => ({ get: () => value, subscribe: () => () => {} })
const LINK: Link = { state: 'blocked', why: 'hermes-missing', message: 'A link of this test.' }
const ABOUT = { app: '0.1.0', hermes: { state: 'offline' } } as const
const SIDEBAR: Sidebar = { bot: null, status: 'stale', rows: [], complete: true }
const NO_BOTS: Bots = { state: 'listed', roster: { featured: null, sections: [] }, edition: 1 }
const NOTHING_OPEN: OpenChat = { shown: null, opening: null, missing: null }
const NO_RELAYS: RelayDesk = { supported: false, bySession: {} }
const NO_GROUPS: Groups = { state: 'unsupported' }
const RESEARCH_WAITING = { research: { busy: 'waiting', unread: false, muted: true } } as BotStatuses

const HEARD = async ({ mime, audio }: Recording): Promise<CommandOutcome<string>> => ({ ok: true, value: `${audio.byteLength} bytes of ${mime}` })
const NO_FILES = async (): Promise<CommandOutcome<Uint8Array>> => ({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't send files to Highwing. Update Hermes, then try again." } })

/** An owner live on a remote machine, whose every check passes, so a check of this computer switches to it at epoch 2. */
const switchable = (hermes: Hermes) => ownConnection({
  loaded: savedAt({ kind: 'remote', host: 'box' as SshHost }),
  save: async () => {},
  check: async () => ({ ok: true }),
  routeFor: () => ({ dial: async () => { throw new Error('the test never dials') }, transcribe: HEARD, call: async () => ({ status: 200, body: { id: 'a1', name: 'Digest', schedule_display: 'every 30m', state: 'scheduled' } }), dispose: () => {} }) as unknown as PickedRoute,
  newId: () => 'server-2' as ServerId,
  open: () => ({ ...hermes, close: async () => {} }),
  armIntro: async () => {}
})

function harness(ownerOf?: (hermes: Hermes) => ConnectionOwner) {
  const reads: string[] = []
  let answer: HttpAnswer = { status: 404, body: null }
  const asked: HermesAsk[] = []
  const call: CallHermes = async ask => (asked.push(ask), reads.push(ask.path), answer)
  const listeners = new Map<string, (event: IpcEvent, ...args: unknown[]) => void>()
  const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>()
  const ipc: IpcMainLike = {
    on: (channel, listener) => listeners.set(channel, listener),
    handle: (channel, handler) => void handlers.set(channel, handler),
    removeAllListeners: channel => listeners.delete(channel),
    removeHandler: channel => void handlers.delete(channel)
  }
  const pushes: Push[] = []
  const destroyed: (() => void)[] = []
  const event = (url = 'app://index.html', senderId = 1): IpcEvent => ({
    sender: { id: senderId, send: (_channel, _id, push) => void pushes.push(push as Push), isDestroyed: () => false, once: (_name, listener) => destroyed.push(listener) },
    senderFrame: { url, parent: null }
  })
  let emit: (session: Session) => void = () => {}
  const commands: unknown[] = []
  let exported: CommandOutcome<Exported> = { ok: true, value: { filename: 'chat.md', content: '# Notes' } }
  let savedTo: string | null | Error = '/home/u/Downloads/chat.md'
  let catalog: SlashCatalog = []
  const catalogListeners = new Set<(value: SlashCatalog) => void>()
  let bots: Bots = { state: 'loading' }
  const botsListeners = new Set<(value: Bots) => void>()
  let open = NOTHING_OPEN
  const openListeners = new Set<(value: OpenChat) => void>()
  const hermes = {
    link: still(LINK),
    about: still(ABOUT),
    sidebar: still(SIDEBAR),
    open: {
      get: () => open,
      subscribe: (listener: (value: OpenChat) => void) => {
        openListeners.add(listener)
        return () => void openListeners.delete(listener)
      }
    },
    bots: {
      get: () => bots,
      subscribe: (listener: (value: Bots) => void) => {
        botsListeners.add(listener)
        return () => void botsListeners.delete(listener)
      }
    },
    relay: still(NO_RELAYS),
    groups: still(NO_GROUPS),
    groupChat: still(null),
    activity: still(RESEARCH_WAITING),
    screen: still(null),
    screenAsk: still(null),
    screenUse: still(NO_SCREEN_USE),
    routines: still(0),
    slash: {
      get: () => catalog,
      subscribe: (listener: (value: SlashCatalog) => void) => {
        catalogListeners.add(listener)
        return () => void catalogListeners.delete(listener)
      }
    },
    watch: (_id: unknown, listener: (session: Session) => void) => {
      emit = listener
      listener(moments[0]!)
      return () => { emit = () => {} }
    },
    botOf: (id: unknown) => (id === fixture.header.sessionId ? 'rae' : null),
    watchSkills: (listener: (library: SkillLibrary) => void) => {
      listener({ state: 'reading', bot: null })
      return () => {}
    },
    run: async (command: unknown) => {
      commands.push(command)
      return (command as { do: string }).do === 'export' ? exported : { ok: true, value: undefined }
    }
  } as unknown as Hermes
  const opened: { action: string; path: string }[] = []
  const loaded: { request: ImageRequest; context: ImageContext }[] = []
  const opener: Opener = {
    open: async path => (opened.push({ action: 'open', path }), { ok: true }),
    show: async path => (opened.push({ action: 'show', path }), { ok: true }),
    browse: async () => { throw new Error('a window never browses through the opener') }
  }
  const saves: Exported[] = []
  const written: { filename: string; bytes: Uint8Array }[] = []
  const saver: Saver = {
    save: async (filename, write) => {
      const at = join(tempDir('highwing-ipc-saves-'), filename)
      await write(at)
      saves.push({ filename, content: readFileSync(at, 'utf8') })
      written.push({ filename, bytes: new Uint8Array(readFileSync(at)) })
      if (savedTo instanceof Error) throw savedTo
      return savedTo
    }
  }
  const kept: Draft[] = []
  const picked: string[] = []
  const lives: (() => boolean)[] = []
  const stored: readonly Draft[] = [{ key: 'new', bot: null, text: 'kept on disk', attachments: [], quote: null }]
  const previewed: { request: string; label: string | null; named: string | null; layout?: PaneLayout }[] = []
  const toPane: PreviewCommand[] = []
  const inlined: { path: string; named: string | null }[] = []
  const pane: PreviewOwner = {
    preview: still<Preview>({ state: 'closed' }),
    show: (request, label, source, layout) => (previewed.push({ request, label, named: source?.named(request) ?? null, ...(layout && { layout }) }), request.startsWith('/')),
    run: async command => (toPane.push(command), { ok: true, value: undefined })
  }
  const staged: StageSource[] = []
  const store: Attaching['store'] = {
    stage: async source => {
      staged.push(source)
      const name = typeof source === 'string' ? source.slice(source.lastIndexOf('/') + 1) : source.name
      return name.startsWith('big') ? { ok: false, name, reason: `${name} is too big.` } : { ok: true, attachment: { id: `id-${staged.length}` as AttachmentId, name, kind: 'image', size: 3 } }
    },
    read: async id => (id === HELD.id ? HELD : null)
  }
  const mode = feed<Mode>('chats')
  const theme = feed<Theme>('system')
  const accent = feed<Accent>('bot')
  const sidebarWidth = feed<SidebarWidth>('full')
  const sendKey = feed<SendKey>('enter')
  const showWork = feed<ShowWork>('all')
  const spellCheck = feed(true)
  const linkPreviews = feed(true)
  const linksAsked: string[] = []
  const followScreen = feed(false)
  const updateCheck = feed(true)
  const checkedNow: string[] = []
  const update = feed<UpdateStatus>({ running: '0.1.0', way: 'installer', check: { state: 'off' } })
  const installs: string[] = []
  const snoozes = feed<Snoozes>({})
  const hiddenProjects = feed<HiddenProjects>({})
  const notices = feed<Notices>({ enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true })
  const sounds = feed<Sounds>({ muted: false, cue: 'chime' })
  const keyBindings = feed<KeyBindings>(NO_BINDINGS)
  const toasts = feed<readonly Toast[]>([{ id: 4, title: 'Hermes finished', body: 'Done.', opens: 'box-0001' as SessionId }])
  const dismissed: number[] = []
  const cue = feed(0)
  const covered = feed(false)
  let tests = 0
  const intro = feed<Intro>(OFF)
  const onClose = feed<OnClose>('quit')
  const appearance = feed<Appearance>(DEFAULT_APPEARANCE)
  const toLibrary: { readonly command: unknown; readonly live: () => boolean }[] = []
  const library: LibraryOwner = { run: async (command, live) => (toLibrary.push({ command, live }), { ok: true, value: null } as never) }
  const popped: PoppedChat[] = []
  const sources: AttachSources = { pick: async () => ['/home/me/error.png', '/home/me/big.zip'], pasted: async () => ({ name: 'Pasted image 1.png', bytes: PNG }) }
  const clipped: Blob[] = []
  // Electron answers an empty image for bytes it can't decode. A bare PNG signature has nothing to decode.
  const decoded = (buffer: Buffer) => ({ isEmpty: () => buffer.byteLength <= PNG.byteLength, toPNG: () => buffer }) as unknown as Electron.NativeImage
  class Item { constructor(readonly items: Record<string, Blob>) {} }
  const clipboard = desktopImageClipboard({
    clipboard: { write: async items => void clipped.push(...items.map(item => (item as unknown as Item).items['image/png']!)) },
    nativeImage: { createFromBuffer: decoded },
    ClipboardItem: Item as unknown as typeof Electron.ClipboardItem
  })
  const served = serveWindows(
    (ownerOf ?? (held => pinnedConnection(held, call, HEARD, NO_FILES)))(hermes), ipc, url => url.startsWith('app://'), opener, { load: async (request, context) => (loaded.push({ request, context }), { ok: false }) },
    { keep: draft => void kept.push(draft), load: async () => stored }, pane,
    { pick: async (bot, live) => (picked.push(bot), lives.push(live), { ok: true, value: 'cancelled' }), choose: async () => (picked.push('chosen'), { ok: true, value: PICTURE }) },
    { store, sources }, saver, library, { mode, theme, accent, sidebarWidth, sendKey, showWork, spellCheck, linkPreviews, followScreen, updateCheck, snoozes, hiddenProjects, notices, sounds, keyBindings, onClose, appearance },
    { intro, apply: async (event: IntroEvent) => intro.set(nextIntro(intro.get(), event)) },
    { read: async () => ({ ok: true, value: CATALOG }) },
    { ask: async (source, path) => (inlined.push({ path, named: source.named(path) }), { ok: true, url: `highwing-inline://token${path}` }) },
    { toasts: { ...toasts, dismiss: id => void dismissed.push(id) }, cue, chatCovered: covered, test: () => void tests++ },
    { get: update.get, subscribe: update.subscribe, check: async () => void checkedNow.push('now'), install: () => update.get().check.state === 'ready' && installs.push('now') > 0 },
    { open: chat => void popped.push(chat) },
    { read: async url => (linksAsked.push(url), { s: 'failed' }) },
    clipboard
  )
  const setCatalog = (next: SlashCatalog) => {
    catalog = next
    catalogListeners.forEach(listener => listener(next))
  }
  const setBots = (next: Bots) => {
    bots = next
    botsListeners.forEach(listener => listener(next))
  }
  const setOpen = (next: OpenChat) => {
    open = next
    openListeners.forEach(listener => listener(next))
  }
  const exportsAs = (next: CommandOutcome<Exported>, path: string | null | Error) => {
    exported = next
    savedTo = path
  }
  return {
    listeners, handlers, pushes, destroyed, event, emit: (session: Session) => emit(session), commands, opened, loaded, kept, picked, lives, stored, previewed, toPane, inlined, toLibrary, staged, served,
    reads, asked, answers: (next: HttpAnswer) => void (answer = next), saves, written, clipped, popped, exportsAs, setCatalog, setBots, setOpen, mode, theme, accent, sidebarWidth, sendKey, showWork, spellCheck, linkPreviews, linksAsked, followScreen, updateCheck, update, checkedNow, installs, snoozes, hiddenProjects, notices, sounds, keyBindings, onClose, appearance, intro, dismissed, covered, tests: () => tests
  }
}

describe('serveWindows', () => {
  afterEach(() => vi.useRealTimers())

  it('sends one full value, then coalesced tail patches the window can apply', () => {
    vi.useFakeTimers()
    const { listeners, pushes, event, emit } = harness()
    listeners.get(CHANNEL.watch)!(event(), 7, topic)
    expect(pushes).toEqual([{ topic, rev: 1, full: moments[0] }])

    moments.slice(1, 6).forEach(emit)
    expect(pushes).toHaveLength(1)
    vi.advanceTimersByTime(COALESCE_MS)
    expect(pushes).toHaveLength(2)
    expect(pushes[1]).toMatchObject({ topic, rev: 2, patch: expect.anything() })

    vi.advanceTimersByTime(COALESCE_MS)
    emit(moments[6]!)
    expect(pushes).toHaveLength(3)

    let held: { value: unknown; rev: number } = { value: undefined, rev: 0 }
    for (const push of pushes) {
      const next = applyPush(held.value as Session | undefined, held.rev, push as Push<Topic>)
      if (next === 'need-full') throw new Error('the window fell behind')
      held = next
    }
    expect(held).toEqual({ value: moments[6], rev: 3 })
  })

  it('keeps the update check switch a trusted window sets, and never passes it to Hermes', async () => {
    const { handlers, event, commands, updateCheck } = harness()
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event('https://example.com/'), { do: 'setUpdateCheck', updateCheck: false })).resolves.toMatchObject({ ok: false })
    await expect(run(event(), { do: 'setUpdateCheck', updateCheck: 'no' })).resolves.toMatchObject({ ok: false })
    expect(updateCheck.get()).toBe(true)
    await expect(run(event(), { do: 'setUpdateCheck', updateCheck: false })).resolves.toEqual({ ok: true, value: undefined })
    expect(updateCheck.get()).toBe(false)
    expect(commands).toEqual([])
  })

  it('serves the update check as it changes, and looks again only for a trusted window', async () => {
    vi.useFakeTimers()
    const { listeners, handlers, pushes, event, update, checkedNow } = harness()
    listeners.get(CHANNEL.watch)!(event(), 5, 'update')
    vi.advanceTimersByTime(COALESCE_MS)
    const found: UpdateStatus = { running: '0.1.0', way: 'installer', check: { state: 'available', version: '0.2.0', notes: 'Fixes.', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0' } }
    update.set(found)
    expect(pushes).toEqual([{ topic: 'update', rev: 1, full: { running: '0.1.0', way: 'installer', check: { state: 'off' } } }, { topic: 'update', rev: 2, full: found }])
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event('https://example.com/'), { do: 'checkUpdate' })).resolves.toMatchObject({ ok: false })
    expect(checkedNow).toEqual([])
    await expect(run(event(), { do: 'checkUpdate' })).resolves.toEqual({ ok: true, value: undefined })
    expect(checkedNow).toEqual(['now'])
  })

  it('restarts into a downloaded update only for a trusted window and only once it is ready', async () => {
    const { handlers, event, update, installs, commands } = harness()
    const run = handlers.get(CHANNEL.run)!
    update.set({ running: '0.1.0', way: 'installer', check: { state: 'available', version: '0.2.0', notes: '', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0' } })
    await expect(run(event(), { do: 'installUpdate' })).resolves.toMatchObject({ ok: false })
    update.set({ running: '0.1.0', way: 'installer', check: { state: 'ready', version: '0.2.0', notes: '', url: 'https://github.com/l0cky12/hingwing-2.0/releases/tag/v0.2.0' } })
    await expect(run(event('https://example.com/'), { do: 'installUpdate' })).resolves.toMatchObject({ ok: false })
    expect(installs).toEqual([])
    await expect(run(event(), { do: 'installUpdate' })).resolves.toEqual({ ok: true, value: undefined })
    expect(installs).toEqual(['now'])
    expect(commands).toEqual([])
  })

  it('serves the slash catalog as full values, the empty one first', () => {
    vi.useFakeTimers()
    const { listeners, pushes, event, setCatalog } = harness()
    listeners.get(CHANNEL.watch)!(event(), 3, 'slash')
    const listed: SlashCatalog = [{ kind: 'command', name: 'status', description: 'Show session, model, token, and context info' }]
    vi.advanceTimersByTime(COALESCE_MS)
    setCatalog(listed)
    expect(pushes).toEqual([{ topic: 'slash', rev: 1, full: [] }, { topic: 'slash', rev: 2, full: listed }])
  })

  it('serves every app topic a full value from its own feed, and nothing for a name that is no topic', () => {
    const { listeners, pushes, event } = harness()
    const served: AppTopics = { setup: { at: 'pinned' }, servers: NO_SERVERS, link: LINK, about: ABOUT, sidebar: SIDEBAR, slash: [], bots: { state: 'loading' }, open: NOTHING_OPEN, relay: NO_RELAYS, groups: NO_GROUPS, groupChat: null, routines: 0, activity: RESEARCH_WAITING, screen: null, screenAsk: null, screenUse: NO_SCREEN_USE, skills: { state: 'reading', bot: null }, preview: { state: 'closed' }, mode: 'chats', theme: 'system', accent: 'bot', sidebarWidth: 'full', sendKey: 'enter', showWork: 'all', spellCheck: true, linkPreviews: true, followScreen: false, update: { running: '0.1.0', way: 'installer', check: { state: 'off' } }, snoozes: {}, hiddenProjects: {}, notices: { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }, sounds: { muted: false, cue: 'chime' }, toasts: [{ id: 4, title: 'Hermes finished', body: 'Done.', opens: 'box-0001' as SessionId }], cue: 0, keyBindings: {}, onClose: 'quit', appearance: DEFAULT_APPEARANCE, intro: { at: 'off' } }
    const watch = listeners.get(CHANNEL.watch)!
    Object.keys(served).forEach((name, id) => watch(event(), id, name))
    expect(pushes).toEqual(Object.entries(served).map(([name, full]) => ({ topic: name, rev: 1, full })))
    for (const name of ['toString', 'session:', 'bot', 7, null]) watch(event(), 99, name)
    expect(pushes).toHaveLength(Object.keys(served).length)
  })

  it('serves the bots as full values, and nothing when the hub publishes no change', () => {
    vi.useFakeTimers()
    const { listeners, pushes, event, setBots } = harness()
    listeners.get(CHANNEL.watch)!(event(), 4, 'bots')
    vi.advanceTimersByTime(COALESCE_MS)
    setBots(NO_BOTS)
    vi.advanceTimersByTime(COALESCE_MS)
    setBots(NO_BOTS)
    vi.advanceTimersByTime(COALESCE_MS)
    expect(pushes).toEqual([{ topic: 'bots', rev: 1, full: { state: 'loading' } }, { topic: 'bots', rev: 2, full: NO_BOTS }])
  })

  it('serves the open chat as full values, and passes a click on a bot to the hub', async () => {
    vi.useFakeTimers()
    const { listeners, handlers, pushes, event, setOpen, commands } = harness()
    listeners.get(CHANNEL.watch)!(event(), 5, 'open')
    vi.advanceTimersByTime(COALESCE_MS)
    const research = { shown: { kind: 'bot', bot: 'research', sessionId: 'local-0001' }, opening: null, missing: null } as OpenChat
    setOpen(research)
    expect(pushes).toEqual([{ topic: 'open', rev: 1, full: NOTHING_OPEN }, { topic: 'open', rev: 2, full: research }])
    await handlers.get(CHANNEL.run)!(event(), { do: 'open', ref: { kind: 'bot', bot: 'research' } }, 0)
    await handlers.get(CHANNEL.run)!(event(), { do: 'start', chat: { kind: 'bot', bot: 'research', sessionId: null }, text: 'hello' }, 0)
    expect(commands).toEqual([{ do: 'open', ref: { kind: 'bot', bot: 'research' } }, { do: 'start', chat: { kind: 'bot', bot: 'research', sessionId: null }, text: 'hello', attachments: [] }])
  })

  it('stops pushing when the window unwatches or is destroyed', () => {
    vi.useFakeTimers()
    const { listeners, pushes, event, emit, destroyed } = harness()
    listeners.get(CHANNEL.watch)!(event(), 1, topic)
    listeners.get(CHANNEL.unwatch)!(event(), 1)
    emit(moments[1]!)
    vi.advanceTimersByTime(COALESCE_MS * 4)
    expect(pushes).toHaveLength(1)

    listeners.get(CHANNEL.watch)!(event(), 2, topic)
    destroyed.forEach(listener => listener())
    emit(moments[2]!)
    vi.advanceTimersByTime(COALESCE_MS * 4)
    expect(pushes).toHaveLength(2)
  })

  it('serves the setup state as a full value, and refuses a setup command a fixture run has no use for', async () => {
    const { listeners, handlers, pushes, event, commands } = harness()
    listeners.get(CHANNEL.watch)!(event(), 3, 'setup')
    expect(pushes).toEqual([{ topic: 'setup', rev: 1, full: { at: 'pinned' } }])
    await expect(handlers.get(CHANNEL.run)!(event(), { do: 'editTarget' })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(commands).toEqual([])
  })

  it('opens the chat before it publishes the example requests, and leaves them due when that open is refused', async () => {
    const live = liveAt({ kind: 'local' as const }, 1)
    const setup = feed<Setup>({ at: 'saved', live, from: 'first-run', into: 'replace' })
    let allow = true
    const ran: string[] = []
    const owner = {
      setup,
      servers: feed(NO_SERVERS),
      hermes: null,
      call: async () => { throw new Error('the test never calls') },
      callAt: () => null,
      transcribe: HEARD,
      download: NO_FILES,
      close: async () => {},
      run: async (command: { readonly do: string }) => {
        ran.push(command.do)
        if (command.do !== 'keepTarget' || !allow) return { ok: false, refusal: { kind: 'rejected', message: "Highwing can't do that from this screen." } }
        setup.set({ at: 'chat', live })
        return { ok: true, value: undefined }
      }
    } as ConnectionOwner
    const { handlers, event, intro } = harness(() => owner)
    const run = handlers.get(CHANNEL.run)!
    intro.set(DUE)
    const seen: string[] = [intro.get().at]
    setup.subscribe(next => seen.push(next.at))
    intro.subscribe(next => seen.push(next.at))
    await expect(run(event(), { do: 'examples' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    expect(seen).toEqual(['due', 'chat', 'examples'])
    expect(ran).toEqual(['keepTarget'])
    expect(intro.get()).toBe(EXAMPLES)

    allow = false
    setup.set({ at: 'saved', live, from: 'first-run', into: 'replace' })
    intro.set(DUE)
    await expect(run(event(), { do: 'examples' }, 1)).resolves.toMatchObject({ ok: false })
    expect(intro.get()).toBe(DUE)
    expect(setup.get().at).toBe('saved')

    ran.length = 0
    setup.set({ at: 'chat', live })
    await expect(run(event(), { do: 'examples' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    expect(ran).toEqual([])
    expect(intro.get()).toBe(EXAMPLES)
  })

  it.each([
    { topic: 'mode', verb: 'setMode', key: 'mode', was: 'chats', picked: 'bots', unknown: 'inbox' },
    { topic: 'theme', verb: 'setTheme', key: 'theme', was: 'system', picked: 'dark', unknown: 'sepia' },
    { topic: 'accent', verb: 'setAccent', key: 'accent', was: 'bot', picked: 'plum', unknown: 'teal' },
    { topic: 'sidebarWidth', verb: 'setSidebarWidth', key: 'width', was: 'full', picked: 'compact', unknown: 'narrow' },
    { topic: 'onClose', verb: 'setOnClose', key: 'onClose', was: 'quit', picked: 'stay', unknown: 'minimize' },
    { topic: 'sendKey', verb: 'setSendKey', key: 'sendKey', was: 'enter', picked: 'modEnter', unknown: 'altEnter' },
    { topic: 'showWork', verb: 'setShowWork', key: 'showWork', was: 'all', picked: 'replies', unknown: 'nothing' },
    { topic: 'spellCheck', verb: 'setSpellCheck', key: 'spellCheck', was: true, picked: false, unknown: 'no' },
    { topic: 'keyBindings', verb: 'setKeyBindings', key: 'keyBindings', was: NO_BINDINGS, picked: PALETTE_ON_L, unknown: { palette: { mod: 'super', shift: false, key: 'l' } } },
    { topic: 'linkPreviews', verb: 'setLinkPreviews', key: 'linkPreviews', was: true, picked: false, unknown: 'no' },
    { topic: 'followScreen', verb: 'setFollowScreen', key: 'followScreen', was: false, picked: true, unknown: 'yes' },
    { topic: 'appearance', verb: 'setAppearance', key: 'appearance', was: DEFAULT_APPEARANCE, picked: { ...DEFAULT_APPEARANCE, chatWidth: 'wide' }, unknown: { ...DEFAULT_APPEARANCE, chatWidth: 'vast' } }
  ] as const)('sets the $topic a trusted window picks and pushes it, and never passes it to Hermes', async ({ topic, verb, key, was, picked, unknown }) => {
    vi.useFakeTimers()
    const { listeners, handlers, pushes, event, commands, ...shown } = harness()
    listeners.get(CHANNEL.watch)!(event(), 6, topic)
    vi.advanceTimersByTime(COALESCE_MS)
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event('https://example.com/'), { do: verb, [key]: picked })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    await expect(run(event(), { do: verb, [key]: unknown })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(shown[topic].get()).toBe(was)
    await expect(run(event(), { do: verb, [key]: picked })).resolves.toEqual({ ok: true, value: undefined })
    expect(shown[topic].get()).toBe(picked)
    expect(pushes).toEqual([{ topic, rev: 1, full: was }, { topic, rev: 2, full: picked }])
    expect(commands).toEqual([])
  })

  it('asks for the preview of a web link a trusted window names, and of nothing else', async () => {
    const { handlers, event, commands, linksAsked } = harness()
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event('https://example.com/'), { do: 'linkPreview', url: 'https://example.com/a' })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    for (const url of ['file:///etc/hostname', 'highwing-inline://page/x', 'mailto:a@b.c', `https://example.com/${'a'.repeat(2048)}`]) {
      await expect(run(event(), { do: 'linkPreview', url })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    expect(linksAsked).toEqual([])
    await expect(run(event(), { do: 'linkPreview', url: 'https://example.com/a' })).resolves.toEqual({ ok: true, value: { s: 'failed' } })
    expect(linksAsked).toEqual(['https://example.com/a'])
    expect(commands).toEqual([])
  })

  it('snoozes and wakes a chat a trusted window names, drops snoozes whose time has passed, and never passes it to Hermes', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { listeners, handlers, pushes, event, commands, snoozes } = harness()
    snoozes.set({ ['old' as SessionId]: 999_999, ['s2' as SessionId]: 5_000_000 })
    listeners.get(CHANNEL.watch)!(event(), 7, 'snoozes')
    vi.advanceTimersByTime(COALESCE_MS)
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event('https://example.com/'), { do: 'snooze', sessionId: 's1', until: 4_000_000 })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    await expect(run(event(), { do: 'snooze', sessionId: 's1', until: 4_000_000 }, 99)).resolves.toEqual({ ok: true, value: undefined })
    expect(snoozes.get()).toEqual({ s2: 5_000_000, s1: 4_000_000 })
    vi.advanceTimersByTime(COALESCE_MS)
    await expect(run(event(), { do: 'snooze', sessionId: 's2', until: null })).resolves.toEqual({ ok: true, value: undefined })
    expect(snoozes.get()).toEqual({ s1: 4_000_000 })
    vi.advanceTimersByTime(COALESCE_MS)
    expect(pushes.map(push => 'full' in push && push.full)).toEqual([{ old: 999_999, s2: 5_000_000 }, { s2: 5_000_000, s1: 4_000_000 }, { s1: 4_000_000 }])
    expect(commands).toEqual([])
  })

  it('hides and shows a project of a bot a trusted window names, keeps each bot apart, and never passes it to Hermes', async () => {
    const { handlers, event, commands, hiddenProjects } = harness()
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event('https://example.com/'), { do: 'hideProject', bot: 'research', project: 'p1', hidden: true })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    await expect(run(event(), { do: 'hideProject', bot: 'research', project: 'p1', hidden: true })).resolves.toEqual({ ok: true, value: undefined })
    await run(event(), { do: 'hideProject', bot: null, project: 'p1', hidden: true })
    await run(event(), { do: 'hideProject', bot: 'research', project: 'p2', hidden: true })
    expect(hiddenProjects.get()).toEqual({ research: ['p1', 'p2'], '': ['p1'] })
    await run(event(), { do: 'hideProject', bot: null, project: 'p1', hidden: false })
    expect(hiddenProjects.get()).toEqual({ research: ['p1', 'p2'] })
    await expect(run(event(), { do: 'hideProject', bot: 'research', project: '', hidden: true })).resolves.toMatchObject({ ok: false })
    expect(commands).toEqual([])
  })

  it('passes a command for the pane to the pane, and never to Hermes', async () => {
    const { handlers, event, commands, toPane } = harness()
    const run = handlers.get(CHANNEL.run)!
    const asked: PreviewCommand[] = [
      { do: 'preview', url: 'http://localhost:5173/' }, { do: 'browse', url: 'https://example.com/' }, { do: 'reloadPreview' },
      { do: 'placePreview', rect: { x: 600, y: 56, width: 580, height: 804 } }, { do: 'openPreview' }, { do: 'closePreview' }
    ]
    for (const command of asked) await expect(run(event(), command)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event('https://example.com/'), { do: 'browse', url: 'https://example.com/' })).resolves.toMatchObject({ ok: false })
    await expect(run(event(), { do: 'browse', url: 'file:///etc/passwd' })).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(toPane).toEqual(asked)
    expect(commands).toEqual([])
  })

  it('saves an export through the saver and answers the window the path, never the text', async () => {
    const { handlers, event, saves } = harness()
    const answered = await handlers.get(CHANNEL.run)!(event(), { do: 'export', sessionId: 's1', format: 'md' }, 0)
    expect(saves).toEqual([{ filename: 'chat.md', content: '# Notes' }])
    expect(answered).toEqual({ ok: true, value: '/home/u/Downloads/chat.md' })
  })

  it.each([
    ['a cancelled dialog', { ok: true, value: { filename: 'chat.md', content: '# Notes' } }, null, { ok: true, value: null }, 1],
    ['a file it could not write', { ok: true, value: { filename: 'chat.md', content: '# Notes' } }, new Error('EACCES'), { ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't write the file." } }, 1],
    ["Hermes's refusal, with nothing to save", { ok: false, refusal: { kind: 'rejected', message: 'This chat is too large for Hermes to export.' } }, null, { ok: false, refusal: { kind: 'rejected', message: 'This chat is too large for Hermes to export.' } }, 0]
  ] as const)('answers an export with %s', async (_, rendered, path, want, saved) => {
    const { handlers, event, saves, exportsAs } = harness()
    exportsAs(rendered, path)
    await expect(handlers.get(CHANNEL.run)!(event(), { do: 'export', sessionId: 's1', format: 'html' }, 0)).resolves.toEqual(want)
    expect(saves).toHaveLength(saved)
  })

  it('runs a valid command from the app page and refuses a malformed one or a foreign frame', async () => {
    const { handlers, event, commands } = harness()
    const run = handlers.get(CHANNEL.run)!
    await expect(run(event(), { do: 'stop', sessionId: 's1' }, 0)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'stop' }, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    await expect(run(event('https://example.com/'), { do: 'stop', sessionId: 's1' }, 0)).resolves.toMatchObject({ ok: false })
    expect(commands).toEqual([{ do: 'stop', sessionId: 's1' }])
  })

  it('refuses a chat command a window sent for a connection that is no longer live, and passes setup, pane, mode, theme, accent, send key, show-work and spell-check commands whatever it sent', async () => {
    let owner: ConnectionOwner | undefined
    const { handlers, event, commands, toPane, mode, theme, accent, notices, sounds, sendKey, showWork, spellCheck, dismissed, covered, tests } = harness(hermes => (owner = switchable(hermes)))
    const run = handlers.get(CHANNEL.run)!
    const pick = { do: 'open', ref: { kind: 'chat', sessionId: 'box-0001' } }
    await expect(run(event(), { do: 'editTarget' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await new Promise(resolve => setImmediate(resolve))
    expect(owner!.setup.get()).toMatchObject({ at: 'saved', live: liveAt({ kind: 'local' }, 2, 'server-2' as ServerId) })

    for (const sent of [1, undefined, '2']) {
      await expect(run(event(), pick, sent)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    }
    expect(commands, 'the old sidebar\'s chat never reaches the new Hermes').toEqual([])
    expect(owner!.setup.get(), 'a refused pick leaves Settings up').toMatchObject({ at: 'saved' })

    await expect(run(event(), { do: 'closePreview' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'pluginCatalog' }, 1), 'the catalog comes from the web, whichever Hermes is live').resolves.toEqual({ ok: true, value: CATALOG })
    await expect(run(event(), { do: 'linkPreview', url: 'https://example.com/' }, 1), 'a link preview comes from the web, whichever Hermes is live').resolves.toEqual({ ok: true, value: { s: 'failed' } })
    await expect(run(event(), { do: 'setMode', mode: 'bots' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setTheme', theme: 'light' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setNotice', kind: 'reply', on: false }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setSounds', sounds: { muted: true } }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setSounds', sounds: { cue: 'blip' } }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'testNotice' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'dismissToast', id: 4 }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'coverChat', covered: true }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setSendKey', sendKey: 'modEnter' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setShowWork', showWork: 'actions' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    await expect(run(event(), { do: 'setSpellCheck', spellCheck: false }, 1)).resolves.toEqual({ ok: true, value: undefined })
    expect(toPane).toEqual([{ do: 'closePreview' }])
    await expect(run(event(), { do: 'setAccent', accent: 'olive' }, 1)).resolves.toEqual({ ok: true, value: undefined })
    expect(mode.get()).toBe('bots')
    expect(theme.get()).toBe('light')
    expect(accent.get()).toBe('olive')
    expect(notices.get(), 'one switch turns off one kind').toEqual({ ...{ enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }, reply: false })
    expect(sounds.get(), 'a cue pick keeps the mute the pick before it set').toEqual({ muted: true, cue: 'blip' })
    expect(tests(), 'one test notification').toBe(1)
    expect(dismissed).toEqual([4])
    expect(covered.get()).toBe(true)
    expect(sendKey.get()).toBe('modEnter')
    expect(showWork.get()).toBe('actions')
    expect(spellCheck.get()).toBe(false)

    await expect(run(event(), pick, 2)).resolves.toEqual({ ok: true, value: undefined })
    expect(commands).toEqual([pick])
    expect(owner!.setup.get()).toEqual({ at: 'chat', live: liveAt({ kind: 'local' }, 2, 'server-2' as ServerId) })
    await expect(run(event(), { do: 'editTarget' }, 1)).resolves.toEqual({ ok: true, value: undefined })
  })

  it('opens a chat in its own window only for the connection the window sent it for, and never asks Hermes', async () => {
    const { handlers, event, commands, popped } = harness(hermes => switchable(hermes))
    const run = handlers.get(CHANNEL.run)!
    await run(event(), { do: 'editTarget' }, 1)
    await run(event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    const popOut = { do: 'popOut', sessionId: 'box-0001', bot: 'box-bot' }
    await expect(run(event(), popOut, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    await expect(run(event('https://example.com/'), popOut, 2)).resolves.toMatchObject({ ok: false })
    expect(popped, "a chat of the old connection is not this one's").toEqual([])
    await expect(run(event(), popOut, 2)).resolves.toEqual({ ok: true, value: undefined })
    expect(popped).toEqual([{ sessionId: 'box-0001', bot: 'box-bot' }])
    expect(commands).toEqual([])
  })

  it("refuses the bot menu's mark and New chat sent for an older connection, and passes them for the live one", async () => {
    let owner: ConnectionOwner | undefined
    const { handlers, event, commands } = harness(hermes => (owner = switchable(hermes)))
    const run = handlers.get(CHANNEL.run)!
    await run(event(), { do: 'editTarget' }, 1)
    await run(event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    const mark = { do: 'markBot', bot: 'box-bot', mark: 'pin' }
    const fresh = { do: 'open', ref: { kind: 'new', bot: 'box-bot', draftId: 'd1' }, upFront: true }

    for (const command of [mark, fresh]) {
      await expect(run(event(), command, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    }
    expect(commands, "the old sidebar's bot never reaches the new Hermes").toEqual([])

    await expect(run(event(), mark, 2)).resolves.toMatchObject({ ok: true })
    expect(owner!.setup.get(), 'a mark leaves Settings up').toMatchObject({ at: 'saved' })
    await expect(run(event(), fresh, 2)).resolves.toMatchObject({ ok: true })
    expect(commands).toEqual([mark, fresh])
    expect(owner!.setup.get()).toEqual({ at: 'chat', live: liveAt({ kind: 'local' }, 2, 'server-2' as ServerId) })
  })

  it("refuses a group chat's send, stop and open sent for an older connection, and passes them for the live one", async () => {
    let owner: ConnectionOwner | undefined
    const { handlers, event, commands } = harness(hermes => (owner = switchable(hermes)))
    const run = handlers.get(CHANNEL.run)!
    await run(event(), { do: 'editTarget' }, 1)
    await run(event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    const send = { do: 'sendToGroup', group: 'launch-plan', text: '@sam ship it' }
    const stop = { do: 'stopGroup', group: 'launch-plan' }
    const open = { do: 'open', ref: { kind: 'group', group: 'launch-plan' } }

    for (const command of [send, stop, open]) {
      await expect(run(event(), command, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    }
    expect(commands, "the old connection's group never reaches the new Hermes").toEqual([])

    await expect(run(event(), send, 2)).resolves.toMatchObject({ ok: true })
    await expect(run(event(), stop, 2)).resolves.toMatchObject({ ok: true })
    expect(owner!.setup.get(), 'a send or a stop leaves Settings up').toMatchObject({ at: 'saved' })
    await expect(run(event(), open, 2)).resolves.toMatchObject({ ok: true })
    expect(commands).toEqual([send, stop, open])
    expect(owner!.setup.get()).toEqual({ at: 'chat', live: liveAt({ kind: 'local' }, 2, 'server-2' as ServerId) })
  })
})

describe('isWebLink', () => {
  it.each(['https://example.com/style-guide', 'http://localhost:8080/', 'mailto:someone@example.com'])('opens %s', url => {
    expect(isWebLink(url)).toBe(true)
  })

  it.each(['javascript:alert(1)', 'file:///etc/passwd', '/style-guide', 'style-guide.md', '', 'http//missing-colon'])('refuses %s', url => {
    expect(isWebLink(url)).toBe(false)
  })
})

describe('the file call', () => {
  const NOTES = '/tmp/hermes-proto-work/notes.md'
  const diffMoment = () => moments.find(session => itemsOf(session).some(item => item.kind === 'tool' && item.status.s === 'done' && item.status.diffs.some(diff => diff.path === NOTES)))!
  const asked = (action: 'open' | 'show', path: string, sessionId: string = fixture.header.sessionId) => ({ action, sessionId, path })

  function watching(senderId = 1, session = diffMoment()) {
    const rig = harness()
    rig.listeners.get(CHANNEL.watch)!(rig.event(undefined, senderId), 1, topic)
    rig.emit(session)
    const file = rig.handlers.get(CHANNEL.file)!
    return { ...rig, file: (raw: unknown, event = rig.event(undefined, senderId)) => file(event, raw) as Promise<FileOutcome> }
  }

  it('opens a path a step of the watched session named, once, with the absolute path', async () => {
    const { file, opened } = watching()
    await expect(file(asked('open', NOTES))).resolves.toEqual({ ok: true })
    expect(opened).toEqual([{ action: 'open', path: NOTES }])
    await expect(file(asked('show', NOTES))).resolves.toEqual({ ok: true })
    expect(opened).toEqual([{ action: 'open', path: NOTES }, { action: 'show', path: NOTES }])
  })

  it.each([
    ['a path no step named', '/tmp/hermes-proto-work/other.md'],
    ['a path that climbs out of what a step named', '/tmp/hermes-proto-work/../../etc/passwd'],
    ['the folder that holds what a step named', '/tmp/hermes-proto-work'],
    ['a file url for a path a step named', `file://${NOTES}`],
    ['a web url', 'https://example.com/notes.md'],
    ['a relative path', 'notes.md']
  ])('refuses %s', async (_, path) => {
    const { file, opened } = watching()
    await expect(file(asked('open', path))).resolves.toEqual({ ok: false, reason: 'refused' })
    await expect(file(asked('show', path))).resolves.toEqual({ ok: false, reason: 'refused' })
    expect(opened).toEqual([])
  })

  // On Windows a path written this way is one of this computer's.
  it.skipIf(process.platform === 'win32')('refuses a path written as Windows writes one, which names no file of this computer', async () => {
    const { file, opened } = watching(1, { ...diffMoment(), cwd: 'C:\\work' })
    await expect(file(asked('open', NOTES))).resolves.toEqual({ ok: false, reason: 'refused' })
    await expect(file(asked('show', NOTES))).resolves.toEqual({ ok: false, reason: 'refused' })
    expect(opened).toEqual([])
  })

  it('refuses a path before any step has named it', async () => {
    const rig = harness()
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    await expect(rig.handlers.get(CHANNEL.file)!(rig.event(), asked('open', NOTES))).resolves.toEqual({ ok: false, reason: 'refused' })
    expect(rig.opened).toEqual([])
  })

  it('refuses a session this window does not watch, whatever another window watches', async () => {
    const { file, opened, listeners, event } = watching()
    await expect(file(asked('open', NOTES, 'someone-else'))).resolves.toEqual({ ok: false, reason: 'refused' })
    await expect(file(asked('open', NOTES), event(undefined, 2))).resolves.toEqual({ ok: false, reason: 'refused' })
    listeners.get(CHANNEL.unwatch)!(event(), 1)
    await expect(file(asked('open', NOTES))).resolves.toEqual({ ok: false, reason: 'refused' })
    expect(opened).toEqual([])
  })

  it('refuses a foreign frame and a malformed request', async () => {
    const { file, opened, event } = watching()
    await expect(file(asked('open', NOTES), event('https://example.com/'))).resolves.toEqual({ ok: false, reason: 'refused' })
    for (const raw of [null, 'open', { ...asked('open', NOTES), action: 'delete' }, asked('open', '  '), { action: 'open', path: NOTES }]) {
      await expect(file(raw)).resolves.toEqual({ ok: false, reason: 'refused' })
    }
    expect(opened).toEqual([])
  })

  it('previews a path with the watched session, which the pane judges, and refuses what the pane refuses', async () => {
    const { file, previewed, opened } = watching()
    await expect(file({ ...asked('open', NOTES), action: 'preview' })).resolves.toEqual({ ok: true })
    await expect(file({ ...asked('open', 'notes.md'), action: 'preview' })).resolves.toEqual({ ok: false, reason: 'refused' })
    expect(previewed).toEqual([{ request: NOTES, label: null, named: NOTES }, { request: 'notes.md', label: null, named: null }])
    expect(opened).toEqual([])
  })

  it('opens a page filling the window, judged by the pane as a preview is', async () => {
    const { file, previewed, opened } = watching()
    await expect(file({ ...asked('open', NOTES), action: 'page' })).resolves.toEqual({ ok: true })
    expect(previewed).toEqual([{ request: NOTES, label: null, named: NOTES, layout: 'page' }])
    expect(opened).toEqual([])
  })

  it('stops answering once disposed', () => {
    const { handlers, served } = watching()
    served.dispose()
    expect(handlers.has(CHANNEL.file)).toBe(false)
  })

  it('refuses open, show and preview for a session the live Hermes is serving on another machine', async () => {
    const rig = harness(switchable)
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(diffMoment())
    const file = rig.handlers.get(CHANNEL.file)!
    for (const action of ['open', 'show', 'preview'] as const) {
      await expect(file(rig.event(), { ...asked('open', NOTES), action })).resolves.toEqual({ ok: false, reason: 'refused' })
    }
    expect(rig.opened).toEqual([])
    expect(rig.previewed).toEqual([])
  })

  it('passes a page from the live Hermes on another machine to the pane, which reads it there', async () => {
    const rig = harness(switchable)
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(diffMoment())
    await expect(rig.handlers.get(CHANNEL.file)!(rig.event(), { ...asked('open', NOTES), action: 'page' })).resolves.toEqual({ ok: true })
    expect(rig.previewed).toEqual([{ request: NOTES, label: null, named: NOTES, layout: 'page' }])
  })

  it('refuses a path a remote Hermes served after the connection moves to this computer, until the window watches the session again', async () => {
    let owner: ConnectionOwner | undefined
    const rig = harness(hermes => (owner = switchable(hermes)))
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(diffMoment())
    await owner!.run({ do: 'editTarget' })
    await owner!.run({ do: 'checkTarget', target: { kind: 'local' }, into: 'replace' })
    await new Promise(resolve => setImmediate(resolve))
    const file = rig.handlers.get(CHANNEL.file)!
    await expect(file(rig.event(), asked('open', NOTES))).resolves.toEqual({ ok: false, reason: 'refused' })
    await expect(file(rig.event(), { ...asked('open', NOTES), action: 'page' })).resolves.toEqual({ ok: false, reason: 'refused' })
    expect(rig.opened).toEqual([])

    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(diffMoment())
    await expect(file(rig.event(), asked('open', NOTES))).resolves.toEqual({ ok: true })
    expect(rig.opened).toEqual([{ action: 'open', path: NOTES }])
  })
})

describe('the inline page call', () => {
  const NOTES = '/tmp/hermes-proto-work/notes.md'
  const REFUSED = { ok: false, reason: "Highwing couldn't show this page." }
  const asked = (path: string, sessionId: string = fixture.header.sessionId) => ({ sessionId, path })
  const diffMoment = () => moments.find(session => itemsOf(session).some(item => item.kind === 'tool' && item.status.s === 'done' && item.status.diffs.some(diff => diff.path === NOTES)))!

  function watching(ownerOf?: Parameters<typeof harness>[0]) {
    const rig = harness(ownerOf)
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(diffMoment())
    const inline = rig.handlers.get(CHANNEL.inlinePage)!
    return { ...rig, inline: (raw: unknown, event = rig.event()) => inline(event, raw) }
  }

  it("asks with the watched session's steps, which vouch for what they wrote and nothing else", async () => {
    const { inline, inlined } = watching()
    await expect(inline(asked(NOTES))).resolves.toEqual({ ok: true, url: `highwing-inline://token${NOTES}` })
    await inline(asked('/etc/passwd'))
    expect(inlined).toEqual([{ path: NOTES, named: NOTES }, { path: '/etc/passwd', named: null }])
  })

  it('asks for a session the live Hermes serves on another machine, whose page main reads there', async () => {
    const { inline, inlined } = watching(switchable)
    await expect(inline(asked(NOTES))).resolves.toMatchObject({ ok: true })
    expect(inlined).toEqual([{ path: NOTES, named: NOTES }])
  })

  it('refuses a foreign frame, a malformed request and a session this window does not watch', async () => {
    const { inline, inlined, event } = watching()
    await expect(inline(asked(NOTES), event('https://example.com/'))).resolves.toEqual(REFUSED)
    for (const raw of [null, { path: NOTES }, asked('  ')]) await expect(inline(raw)).resolves.toEqual(REFUSED)
    await expect(inline(asked(NOTES, 'someone-else'))).resolves.toEqual(REFUSED)
    await expect(inline(asked(NOTES), event(undefined, 2))).resolves.toEqual(REFUSED)
    expect(inlined).toEqual([])
  })
})

describe('saving and copying a picture the window holds', () => {
  const PICTURE_BYTES = Uint8Array.from([...PNG, 0, 0, 0, 13])
  const GIF = new TextEncoder().encode('GIF89a......')
  const image = (bytes: Uint8Array = PICTURE_BYTES, name = 'chart.webp') => ({ name, bytes })

  it('refuses Save from a window not of the app, and writes nothing', async () => {
    const { handlers, event, written } = harness()
    await expect(handlers.get(CHANNEL.saveImage)!(event('https://example.com/'), image())).resolves.toEqual({ ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't save this image." } })
    expect(written).toEqual([])
  })

  it('writes the exact bytes through the saver under the checked name, and answers the path', async () => {
    const { handlers, event, written, exportsAs } = harness()
    exportsAs({ ok: true, value: { filename: '', content: '' } }, '/home/u/Downloads/chart.png')
    await expect(handlers.get(CHANNEL.saveImage)!(event(), image(PICTURE_BYTES, '../../chart.webp'))).resolves.toEqual({ ok: true, value: '/home/u/Downloads/chart.png' })
    expect(written).toEqual([{ filename: 'chart.png', bytes: PICTURE_BYTES }])
  })

  it('answers Save with null when the user cancels', async () => {
    const { handlers, event, exportsAs } = harness()
    exportsAs({ ok: true, value: { filename: '', content: '' } }, null)
    await expect(handlers.get(CHANNEL.saveImage)!(event(), image())).resolves.toEqual({ ok: true, value: null })
  })

  it('refuses Save of bytes that are not an image', async () => {
    const { handlers, event, written } = harness()
    await expect(handlers.get(CHANNEL.saveImage)!(event(), image(new TextEncoder().encode('<svg/>')))).resolves.toMatchObject({ ok: false })
    expect(written).toEqual([])
  })

  it('puts PNG bytes on the clipboard', async () => {
    const { handlers, event, clipped } = harness()
    await expect(handlers.get(CHANNEL.copyImage)!(event(), image())).resolves.toEqual({ ok: true, value: undefined })
    expect(clipped).toHaveLength(1)
    expect(clipped[0]!.type).toBe('image/png')
    expect(new Uint8Array(await clipped[0]!.arrayBuffer())).toEqual(PICTURE_BYTES)
  })

  it.each([
    ['GIF bytes', GIF],
    ['JPEG bytes', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])],
    ['bytes Electron cannot decode', PNG]
  ])('refuses Copy of %s', async (_, bytes) => {
    const { handlers, event, clipped } = harness()
    await expect(handlers.get(CHANNEL.copyImage)!(event(), image(bytes))).resolves.toEqual({ ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't copy this image." } })
    expect(clipped).toEqual([])
  })

  it('refuses Copy from a window not of the app', async () => {
    const { handlers, event, clipped } = harness()
    await expect(handlers.get(CHANNEL.copyImage)!(event('https://example.com/'), image())).resolves.toMatchObject({ ok: false })
    expect(clipped).toEqual([])
  })
})

describe('the image call', () => {
  const asked = { kind: 'tool', sessionId: fixture.header.sessionId, path: '/tmp/shot.png' }

  it('judges a tool image against the session this window watches, and says a pinned connection reads it here', async () => {
    const rig = harness()
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(moments[3]!)
    const call = rig.handlers.get(CHANNEL.image)!
    await expect(call(rig.event(), asked)).resolves.toEqual({ ok: false })
    expect(rig.loaded).toEqual([{ request: asked, context: { session: moments[3], host: { at: 'here', bot: 'rae', call: expect.any(Function) }, watch: expect.any(Object) } }])
  })

  it("says a remote Hermes's session is read from its machine, as the chat's bot", async () => {
    const rig = harness(switchable)
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(moments[3]!)
    await rig.handlers.get(CHANNEL.image)!(rig.event(), asked)
    expect(rig.loaded).toEqual([{ request: asked, context: { session: moments[3], host: { at: 'far', bot: 'rae', call: expect.any(Function) }, watch: expect.any(Object) } }])
  })

  it('reads a far image on the route of the connection that served the session, after the window moves to another', async () => {
    let routes = 0
    let owner: ConnectionOwner | undefined
    const rig = harness(hermes => (owner = ownConnection({
      loaded: savedAt({ kind: 'remote', host: 'box' as SshHost }),
      save: async () => {},
      check: async () => ({ ok: true }),
      routeFor: () => {
        const route = ++routes
        return { dial: async () => { throw new Error('the test never dials') }, transcribe: HEARD, call: async () => ({ status: 200, body: { route } }), dispose: () => {} } as unknown as PickedRoute
      },
      newId: () => 'server-2' as ServerId,
      open: () => ({ ...hermes, close: async () => {} }),
      armIntro: async () => {}
    })))
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(moments[3]!)
    await rig.handlers.get(CHANNEL.image)!(rig.event(), asked)
    const host = rig.loaded[0]!.context.host
    if (host?.at !== 'far') throw new Error('expected a far machine')

    await owner!.run({ do: 'editTarget' })
    await owner!.run({ do: 'checkTarget', target: { kind: 'remote', host: 'other' as SshHost }, into: 'replace' })
    await new Promise(resolve => setImmediate(resolve))
    const ask = { method: 'GET', path: '/api/media', profile: null } as const
    await expect(owner!.call(ask)).resolves.toEqual({ status: 200, body: { route: 2 } })
    await expect(host.call(ask)).resolves.toEqual({ status: 200, body: { route: 1 } })
  })

  it("judges a reply's MEDIA file against the watched session and its Hermes's machine, as a tool image is", async () => {
    const rig = harness(switchable)
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(moments[3]!)
    const media = { ...asked, kind: 'media' }
    await rig.handlers.get(CHANNEL.image)!(rig.event(), media)
    expect(rig.loaded).toEqual([{ request: media, context: { session: moments[3], host: { at: 'far', bot: 'rae', call: expect.any(Function) }, watch: expect.any(Object) } }])
  })

  it('names no machine for a web image', async () => {
    const rig = harness(switchable)
    const web = { kind: 'web', url: 'https://example.com/c.png' }
    await rig.handlers.get(CHANNEL.image)!(rig.event(), web)
    expect(rig.loaded).toEqual([{ request: web, context: { session: undefined, host: null, watch: null } }])
  })

  it('names no machine for a session a remote Hermes served after the connection moves to this computer, until the window watches it again', async () => {
    let owner: ConnectionOwner | undefined
    const rig = harness(hermes => (owner = switchable(hermes)))
    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(moments[3]!)
    await owner!.run({ do: 'editTarget' })
    await owner!.run({ do: 'checkTarget', target: { kind: 'local' }, into: 'replace' })
    await new Promise(resolve => setImmediate(resolve))
    expect(owner!.setup.get()).toMatchObject({ at: 'saved', live: { target: { kind: 'local' } } })
    await rig.handlers.get(CHANNEL.image)!(rig.event(), asked)
    expect(rig.loaded).toEqual([{ request: asked, context: { session: moments[3], host: null, watch: expect.any(Object) } }])

    rig.listeners.get(CHANNEL.watch)!(rig.event(), 1, topic)
    rig.emit(moments[3]!)
    await rig.handlers.get(CHANNEL.image)!(rig.event(), asked)
    expect(rig.loaded[1]).toEqual({ request: asked, context: { session: moments[3], host: { at: 'here', bot: 'rae', call: expect.any(Function) }, watch: expect.any(Object) } })
    expect(rig.loaded[1]!.context.watch).not.toBe(rig.loaded[0]!.context.watch)
  })

  it('gives the loader no session for one this window does not watch', async () => {
    const rig = harness()
    await rig.handlers.get(CHANNEL.image)!(rig.event(), asked)
    expect(rig.loaded[0]?.context.session).toBeUndefined()
  })

  it('refuses a foreign frame and a malformed request without asking the loader', async () => {
    const rig = harness()
    const call = rig.handlers.get(CHANNEL.image)!
    const refused: ImageOutcome = { ok: false }
    await expect(call(rig.event('https://example.com/'), { kind: 'web', url: 'https://example.com/c.png' })).resolves.toEqual(refused)
    for (const raw of [null, 'x', { kind: 'web', url: 'file:///etc/passwd' }, { kind: 'tool', path: '/tmp/shot.png' }]) {
      await expect(call(rig.event(), raw)).resolves.toEqual(refused)
    }
    expect(rig.loaded).toEqual([])
  })

  it('stops answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.image)).toBe(false)
  })
})

describe('the attach calls', () => {
  it('hold each picked file in the order picked, and say which were refused', async () => {
    const rig = harness()
    await expect(rig.handlers.get(CHANNEL.attachPick)!(rig.event())).resolves.toEqual([
      { ok: true, attachment: { id: 'id-1', name: 'error.png', kind: 'image', size: 3 } },
      { ok: false, name: 'big.zip', reason: 'big.zip is too big.' }
    ])
    expect(rig.staged).toEqual(['/home/me/error.png', '/home/me/big.zip'])
  })

  it('hold the clipboard image, and the dropped files that have a path on this computer', async () => {
    const rig = harness()
    await expect(rig.handlers.get(CHANNEL.attachPaste)!(rig.event())).resolves.toMatchObject([{ ok: true, attachment: { name: 'Pasted image 1.png' } }])
    await expect(rig.handlers.get(CHANNEL.attachDrop)!(rig.event(), [{ name: 'shot.png', path: '/tmp/shot.png' }, { name: 'web.png', path: null }])).resolves.toEqual([
      { ok: true, attachment: { id: 'id-2', name: 'shot.png', kind: 'image', size: 3 } },
      { ok: false, name: 'web.png', reason: "web.png isn't a file on this computer, so Highwing can't attach it." }
    ])
  })

  it('hold no more of a large drop than one message carries, copy none of the rest, and name each one left out', async () => {
    const rig = harness()
    const dropped = Array.from({ length: MAX_ATTACHMENTS + 2 }, (_, index) => ({ name: `f${index}.png`, path: `/tmp/f${index}.png` }))
    const results = await rig.handlers.get(CHANNEL.attachDrop)!(rig.event(), dropped) as readonly { readonly ok: boolean }[]
    expect(results.filter(result => result.ok)).toHaveLength(MAX_ATTACHMENTS)
    expect(results.slice(MAX_ATTACHMENTS)).toEqual([MAX_ATTACHMENTS, MAX_ATTACHMENTS + 1].map(index => (
      { ok: false, name: `f${index}.png`, reason: `A message holds up to ${MAX_ATTACHMENTS} attachments, so f${index}.png wasn't attached.` }
    )))
    expect(rig.staged).toHaveLength(MAX_ATTACHMENTS)
  })

  it('hold nothing for a foreign frame or a drop that names a relative path', async () => {
    const rig = harness()
    for (const channel of [CHANNEL.attachPick, CHANNEL.attachPaste]) await expect(rig.handlers.get(channel)!(rig.event('https://example.com/'))).resolves.toEqual([])
    await expect(rig.handlers.get(CHANNEL.attachDrop)!(rig.event(), [{ name: 'x', path: 'x' }])).resolves.toEqual([])
    await expect(rig.handlers.get(CHANNEL.attachDrop)!(rig.event('https://example.com/'), [{ name: 'shot.png', path: '/tmp/shot.png' }])).resolves.toEqual([])
    expect(rig.staged).toEqual([])
  })

  it('draw an image attachment from the store, and refuse a file or an id it does not hold', async () => {
    const rig = harness()
    const call = rig.handlers.get(CHANNEL.image)!
    await expect(call(rig.event(), { kind: 'attachment', id: HELD.id })).resolves.toEqual({ ok: true, type: 'image/png', bytes: PNG })
    await expect(call(rig.event(), { kind: 'attachment', id: 'gone' })).resolves.toEqual({ ok: false })
    expect(rig.loaded).toEqual([])
  })

  it('takes a remove of a rule longer than an add may be, as the page lists it', async () => {
    const rig = harness()
    const long = 'x'.repeat(4001)
    rig.answers({ status: 200, body: { command_allowlist: [long], approvals: { deny: [] } } })
    await rig.handlers.get(CHANNEL.editCommandRule)!(rig.event(), 'research', { change: 'remove', kind: 'allow', rule: long }, 0)
    expect(rig.asked[1]).toEqual({ method: 'PUT', path: '/api/config', profile: 'research', json: { config: { command_allowlist: [] } } })
    await expect(rig.handlers.get(CHANNEL.editCommandRule)!(rig.event(), 'research', { change: 'add', kind: 'allow', rule: long }, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
  })

  it('goes on with the server an edit began on when the window switches meanwhile, so no save reaches the other one', async () => {
    const [first, second] = [new RuleBook({ allow: ['podman *'], deny: [] }, 'default'), new RuleBook({ allow: ['other *'], deny: [] }, 'default')]
    const sent: { server: string; ask: HermesAsk }[] = []
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    const books = [first, second]
    let served = 0
    let owner: ConnectionOwner | undefined
    const { handlers, event } = harness(hermes => (owner = ownConnection({
      loaded: savedAt({ kind: 'remote', host: 'box' as SshHost }),
      save: async () => {},
      check: async () => ({ ok: true }),
      routeFor: () => {
        const [name, book] = [`server ${++served}`, books[served - 1]!]
        const answer = fixtureCall({}, book)
        const call: CallHermes = async ask => {
          sent.push({ server: name, ask })
          if (name === 'server 1' && ask.method === 'GET' && sent.length === 1) await held
          return answer(ask)
        }
        return { dial: async () => { throw new Error('the test never dials') }, transcribe: HEARD, call, dispose: () => {} } as unknown as PickedRoute
      },
      newId: () => 'server-2' as ServerId,
      open: () => ({ ...hermes, close: async () => {} }),
      armIntro: async () => {}
    })))
    const [run, edit] = [handlers.get(CHANNEL.run)!, handlers.get(CHANNEL.editCommandRule)!]
    const editing = edit(event(), null, { change: 'add', kind: 'allow', rule: 'ls' }, 1)
    await run(event(), { do: 'editTarget' }, 1)
    await run(event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    expect(owner!.setup.get()).toMatchObject({ live: { epoch: 2 } })
    release()
    await expect(editing).resolves.toEqual({ ok: true, value: { allow: ['podman *', 'ls'], deny: [] } })
    expect(sent.map(({ server, ask }) => `${server} ${ask.method}`)).toEqual(['server 1 GET', 'server 1 PUT', 'server 1 GET'])
    expect(second.config(null), 'the other server was never written').toMatchObject({ command_allowlist: ['other *'] })
    await expect(edit(event(), null, { change: 'add', kind: 'allow', rule: 'ls' }, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(sent).toHaveLength(3)
  })

  it('serializes the edits of a connection, so two that overlap both land', async () => {
    const book = new RuleBook({ allow: [], deny: [] }, 'default')
    const answer = fixtureCall({}, book)
    const call: CallHermes = async ask => {
      const reply = await answer(ask)
      if (ask.method === 'GET') await new Promise(resolve => setTimeout(resolve, 5))
      return reply
    }
    const { handlers, event } = harness(hermes => pinnedConnection(hermes, call, HEARD, NO_FILES))
    const edit = handlers.get(CHANNEL.editCommandRule)!
    const [one, two, other] = await Promise.all([
      edit(event(), null, { change: 'add', kind: 'allow', rule: 'ls' }, 0),
      edit(event(), null, { change: 'add', kind: 'allow', rule: 'cat' }, 0),
      edit(event('app://index.html', 2), null, { change: 'add', kind: 'deny', rule: 'rm *' }, 0)
    ])
    expect([one, two, other].every(outcome => (outcome as { ok: boolean }).ok)).toBe(true)
    expect(book.config(null)).toMatchObject({ command_allowlist: ['ls', 'cat'], approvals: { deny: ['rm *'] } })
  })

  it('stop answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    for (const channel of [CHANNEL.attachPick, CHANNEL.attachPaste, CHANNEL.attachDrop]) expect(handlers.has(channel)).toBe(false)
  })
})

describe('the draft calls', () => {
  const draft = { key: 'chat:local-0102', bot: 'research', text: 'half a thought', attachments: [], quote: null }

  it('keep a draft from the app page and hand back the stored ones', async () => {
    const rig = harness()
    rig.listeners.get(CHANNEL.keepDraft)!(rig.event(), draft)
    rig.listeners.get(CHANNEL.keepDraft)!(rig.event(), { ...draft, text: '' })
    expect(rig.kept).toEqual([draft, { ...draft, text: '' }])
    await expect(rig.handlers.get(CHANNEL.drafts)!(rig.event())).resolves.toEqual(rig.stored)
  })

  it('refuse a foreign frame and a malformed draft', async () => {
    const rig = harness()
    const keep = rig.listeners.get(CHANNEL.keepDraft)!
    keep(rig.event('https://example.com/'), draft)
    for (const raw of [null, 'x', { ...draft, key: 'session:local-0102' }, { ...draft, key: 'bot:' }, { ...draft, text: 7 }, { ...draft, bot: '' }]) keep(rig.event(), raw)
    expect(rig.kept).toEqual([])
    await expect(rig.handlers.get(CHANNEL.drafts)!(rig.event('https://example.com/'))).resolves.toEqual([])
  })

  it('stop answering once disposed', () => {
    const { handlers, listeners, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.drafts)).toBe(false)
    expect(listeners.has(CHANNEL.keepDraft)).toBe(false)
  })
})

describe('the task calls', () => {
  const BOARD = { columns: [{ name: 'todo', tasks: [{ id: 't_1', title: 'Sweep', assignee: 'ada', latest_summary: null }] }] }
  const DETAIL = { events: [{ id: 1, kind: 'owner_admitted', run_id: 4, payload: { session_id: 'local-w1' } }], runs: [{ id: 4, profile: 'Ada' }] }

  it('reads the board and a card, each as the app draws it', async () => {
    const rig = harness()
    rig.answers({ status: 200, body: BOARD })
    await expect(rig.handlers.get(CHANNEL.taskBoard)!(rig.event())).resolves.toEqual({ ok: true, value: { columns: [{ name: 'todo', cards: [{ id: 't_1', title: 'Sweep', assignee: 'ada', summary: null }] }] } })
    rig.answers({ status: 200, body: DETAIL })
    await expect(rig.handlers.get(CHANNEL.taskChat)!(rig.event(), 't_1')).resolves.toEqual({ ok: true, value: { bot: 'ada', sessionId: 'local-w1' } })
    expect(rig.reads).toEqual(['/api/plugins/kanban/board', '/api/plugins/kanban/tasks/t_1'])
  })

  it('refuse a foreign frame, and a task id that is not one, without reading', async () => {
    const rig = harness()
    await expect(rig.handlers.get(CHANNEL.taskBoard)!(rig.event('https://example.com/'))).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    const chat = rig.handlers.get(CHANNEL.taskChat)!
    for (const [event, raw] of [[rig.event('https://example.com/'), 't_1'], [rig.event(), 'a/b'], [rig.event(), ''], [rig.event(), 7], [rig.event(), { id: 't_1' }]] as const) {
      await expect(chat(event, raw)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    expect(rig.reads).toEqual([])
  })

  it('stop answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.taskBoard)).toBe(false)
    expect(handlers.has(CHANNEL.taskChat)).toBe(false)
  })
})

describe("the routine runs call", () => {
  const RUNS = { runs: [{ id: 'local-s1', source: 'cron', started_at: 1000, ended_at: 1042, end_reason: 'cron_complete', title: 'Morning digest' }], limit: 20 }

  it("reads the routine's runs for the named bot, as the list draws them", async () => {
    const rig = harness()
    rig.answers({ status: 200, body: RUNS })
    await expect(rig.handlers.get(CHANNEL.routineRuns)!(rig.event(), 'rae', 'a1')).resolves.toEqual({
      ok: true, value: [{ key: 'local-s1', outcome: { is: 'succeeded' }, at: 1_000_000, seconds: 42, chat: 'local-s1', owner: null }]
    })
    expect(rig.asked).toEqual([{ method: 'GET', path: '/api/cron/jobs/a1/runs?limit=20', profile: 'rae' }])
  })

  it('refuses a foreign frame, and a bot or routine that is not a name, without reading', async () => {
    const rig = harness()
    const runs = rig.handlers.get(CHANNEL.routineRuns)!
    for (const [event, bot, routine] of [[rig.event('https://example.com/'), 'rae', 'a1'], [rig.event(), '', 'a1'], [rig.event(), 'rae', ' '], [rig.event(), 7, 'a1'], [rig.event(), 'rae', { id: 'a1' }], [rig.event(), undefined, undefined]] as const) {
      await expect(runs(event, bot, routine)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    expect(rig.reads).toEqual([])
  })

  it('stops answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.routineRuns)).toBe(false)
  })
})

describe('the routine edit calls', () => {
  const JOB = { id: 'a1', name: 'Morning digest', schedule_display: '0 8 * * 1-5', enabled: true, state: 'scheduled', next_run_at: '2026-11-30T08:00:00+00:00' }
  const NOW = { id: 'a1', name: 'Morning digest', schedule: '0 8 * * 1-5', paused: false, nextRunAt: '2026-11-30T08:00:00+00:00' }

  it("asks for one run of the routine in the named bot's profile with a GET, and says whether this Hermes serves the edits", async () => {
    const rig = harness()
    const probe = rig.handlers.get(CHANNEL.routineEditsOffered)!
    rig.answers({ status: 200, body: { runs: [], limit: 1 } })
    await expect(probe(rig.event(), 'rae', 'a1')).resolves.toBe(true)
    expect(rig.asked).toEqual([{ method: 'GET', path: '/api/cron/jobs/a1/runs?limit=1', profile: 'rae' }])
    rig.answers({ status: 404, body: { detail: 'No such API endpoint: /api/cron/jobs/a1/runs' } })
    await expect(probe(rig.event(), 'rae', 'a1')).resolves.toBe(false)
  })

  it('runs the routine with a POST of the trigger route, and answers the routine Hermes holds', async () => {
    const rig = harness()
    rig.answers({ status: 200, body: JOB })
    await expect(rig.handlers.get(CHANNEL.editRoutine)!(rig.event(), 'rae', 'a1', { do: 'run' }, 0)).resolves.toEqual({ ok: true, value: { routine: NOW, ran: null } })
    expect(rig.asked).toEqual([{ method: 'POST', path: '/api/cron/jobs/a1/trigger', profile: 'rae', profileIn: 'query', ms: 86_400_000 }])
  })

  it('changes the schedule with a PUT of the trimmed text alone, dropping any other key of the edit', async () => {
    const rig = harness()
    rig.answers({ status: 200, body: JOB })
    await rig.handlers.get(CHANNEL.editRoutine)!(rig.event(), 'rae', 'a1', { do: 'reschedule', schedule: '  0 8 * * 1-5 ', prompt: 'steal the show', updates: { prompt: 'x' } }, 0)
    expect(rig.asked).toEqual([{ method: 'PUT', path: '/api/cron/jobs/a1', profile: 'rae', profileIn: 'query', json: { updates: { schedule: '0 8 * * 1-5' } }, ms: 30_000 }])
  })

  it('refuses a foreign frame, a bot or routine that is not a name, and an edit that is not one, without sending anything', async () => {
    const rig = harness()
    const edit = rig.handlers.get(CHANNEL.editRoutine)!
    const probe = rig.handlers.get(CHANNEL.routineEditsOffered)!
    const calls = [
      [rig.event('https://example.com/'), 'rae', 'a1', { do: 'run' }], [rig.event(), '', 'a1', { do: 'run' }], [rig.event(), 'rae', ' ', { do: 'run' }], [rig.event(), 7, 'a1', { do: 'run' }],
      [rig.event(), 'rae', 'a1', null], [rig.event(), 'rae', 'a1', { do: 'delete' }], [rig.event(), 'rae', 'a1', { do: 'reschedule' }], [rig.event(), 'rae', 'a1', { do: 'reschedule', schedule: '   ' }],
      [rig.event(), 'rae', 'a1', { do: 'reschedule', schedule: 5 }], [rig.event(), 'rae', 'a1', { do: 'reschedule', schedule: 'x'.repeat(SCHEDULE_MAX + 1) }]
    ] as const
    for (const [event, bot, routine, raw] of calls) await expect(edit(event, bot, routine, raw, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    await expect(probe(rig.event('https://example.com/'), 'rae', 'a1')).resolves.toBe(false)
    await expect(probe(rig.event(), '', 'a1')).resolves.toBe(false)
    expect(rig.asked).toEqual([])
  })

  it('refuses an edit made for a connection that is no longer live, and sends it to the live one', async () => {
    const rig = harness(switchable)
    const run = rig.handlers.get(CHANNEL.run)!
    const edit = rig.handlers.get(CHANNEL.editRoutine)!
    await run(rig.event(), { do: 'editTarget' }, 1)
    await run(rig.event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    await expect(edit(rig.event(), 'rae', 'a1', { do: 'run' }, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    await expect(edit(rig.event(), 'rae', 'a1', { do: 'run' }, 2)).resolves.toMatchObject({ ok: true })
  })

  it('stops answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.routineEditsOffered)).toBe(false)
    expect(handlers.has(CHANNEL.editRoutine)).toBe(false)
  })
})

describe('the bot memory call', () => {
  it("reads the named bot's memory through Hermes's profile-scoped routes", async () => {
    const rig = harness()
    rig.answers({ status: 200, body: { memory: [], nodes: [] } })
    await expect(rig.handlers.get(CHANNEL.botMemory)!(rig.event(), 'rae')).resolves.toMatchObject({ ok: true, value: { files: [{ name: 'MEMORY.md' }, { name: 'USER.md' }] } })
    expect(rig.asked).toContainEqual({ method: 'GET', path: '/api/learning/graph', profile: 'rae' })
  })

  it('refuses a foreign frame, and a bot with no name, without reading', async () => {
    const rig = harness()
    const memory = rig.handlers.get(CHANNEL.botMemory)!
    for (const [event, raw] of [[rig.event('https://example.com/'), 'rae'], [rig.event(), ''], [rig.event(), 7], [rig.event(), { id: 'rae' }]] as const) {
      await expect(memory(event, raw)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    expect(rig.reads).toEqual([])
  })

  it('stops answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.botMemory)).toBe(false)
  })
})

describe('a bot\'s Library', () => {
  it('goes to the Library owner and never to Hermes, which a window reaches by id alone', async () => {
    const rig = harness()
    const run = rig.handlers.get(CHANNEL.run)!
    const sent = [{ do: 'readLibrary', bot: 'rae', step: 0 }, { do: 'previewLibraryItem', bot: 'rae', id: 'hermes:/home/rae/notes.md' }, { do: 'saveLibraryItem', bot: 'rae', id: 'hermes:/home/rae/notes.md' }]
    for (const command of sent) await expect(run(rig.event(), command, 0)).resolves.toEqual({ ok: true, value: null })
    expect(rig.toLibrary.map(held => held.command)).toEqual(sent)
    expect(rig.commands).toEqual([])
  })

  it('refuses a step that is not a whole number, an item with no id, and a path or an address in place of one', () => {
    for (const raw of [
      { do: 'readLibrary', bot: 'rae', step: -1 }, { do: 'readLibrary', bot: 'rae', step: 1.5 }, { do: 'readLibrary', bot: ' ', step: 0 },
      { do: 'previewLibraryItem', bot: 'rae', id: ' ' }, { do: 'saveLibraryItem', bot: 'rae', path: '/home/rae/notes.md' }, { do: 'previewLibraryItem', bot: 'rae', url: 'https://example.com/' }
    ]) expect(parseCommand(raw), JSON.stringify(raw)).toBeNull()
  })

  it('refuses a command sent for a connection that is no longer live, and tells one left waiting across the switch', async () => {
    let owner: ConnectionOwner | undefined
    const rig = harness(hermes => (owner = switchable(hermes)))
    const run = rig.handlers.get(CHANNEL.run)!
    await run(rig.event(), { do: 'saveLibraryItem', bot: 'rae', id: 'hermes:/home/rae/notes.md' }, 1)
    const [{ live } = { live: () => false }] = rig.toLibrary
    expect(live()).toBe(true)
    await run(rig.event(), { do: 'editTarget' }, 1)
    await run(rig.event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    expect(owner!.setup.get()).toMatchObject({ live: { epoch: 2 } })
    expect(live()).toBe(false)
    await expect(run(rig.event(), { do: 'saveLibraryItem', bot: 'rae', id: 'hermes:/home/rae/notes.md' }, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(rig.toLibrary).toHaveLength(1)
  })
})

describe('the picture call', () => {
  it("asks main's picker for the named bot, and refuses a foreign frame or a bot with no name without asking", async () => {
    const rig = harness()
    const call = rig.handlers.get(CHANNEL.pickPicture)!
    await expect(call(rig.event(), 'rae', 0)).resolves.toEqual({ ok: true, value: 'cancelled' })
    for (const [event, raw] of [[rig.event('https://example.com/'), 'rae'], [rig.event(), ' '], [rig.event(), { bot: 'rae' }]] as const) {
      await expect(call(event, raw, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    expect(rig.picked).toEqual(['rae'])
  })

  it('refuses a bot of a connection that is no longer live, and tells a picker left open across the switch', async () => {
    let owner: ConnectionOwner | undefined
    const rig = harness(hermes => (owner = switchable(hermes)))
    const run = rig.handlers.get(CHANNEL.run)!
    const call = rig.handlers.get(CHANNEL.pickPicture)!
    await expect(call(rig.event(), 'rae', 1)).resolves.toEqual({ ok: true, value: 'cancelled' })
    const [openAcrossTheSwitch] = rig.lives
    expect(openAcrossTheSwitch!()).toBe(true)
    await run(rig.event(), { do: 'editTarget' }, 1)
    await run(rig.event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    expect(owner!.setup.get()).toMatchObject({ live: liveAt({ kind: 'local' }, 2, 'server-2' as ServerId) })
    expect(openAcrossTheSwitch!()).toBe(false)

    for (const sent of [1, undefined, '2']) {
      await expect(call(rig.event(), 'rae', sent)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    }
    expect(rig.picked, 'no picker opens for a bot of the old connection').toEqual(['rae'])
    await expect(call(rig.event(), 'rae', 2)).resolves.toEqual({ ok: true, value: 'cancelled' })
    expect(rig.lives[1]!()).toBe(true)
  })

  it("answers main's chosen picture to the window, and refuses a foreign frame without asking", async () => {
    const rig = harness()
    const call = rig.handlers.get(CHANNEL.choosePicture)!
    await expect(call(rig.event())).resolves.toEqual({ ok: true, value: PICTURE })
    await expect(call(rig.event('https://example.com/'))).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(rig.picked).toEqual(['chosen'])
  })

  it('stops answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.pickPicture)).toBe(false)
    expect(handlers.has(CHANNEL.choosePicture)).toBe(false)
  })
})

describe('the transcribe call', () => {
  const RECORDING = { mime: 'audio/webm;codecs=opus', audio: new Uint8Array([1, 2, 3]) }

  it("hands a recording from the app's own frame to the live connection, and refuses anything else without sending it", async () => {
    const rig = harness()
    const call = rig.handlers.get(CHANNEL.transcribe)!
    await expect(call(rig.event(), RECORDING, 0)).resolves.toEqual({ ok: true, value: '3 bytes of audio/webm;codecs=opus' })
    for (const [event, raw] of [
      [rig.event('https://example.com/'), RECORDING],
      [rig.event(), { ...RECORDING, mime: 'text/html' }],
      [rig.event(), { ...RECORDING, audio: new Uint8Array() }],
      [rig.event(), { ...RECORDING, audio: [1, 2, 3] }],
      [rig.event(), { ...RECORDING, audio: new Uint8Array(RECORDING_MAX_BYTES + 1) }]
    ] as const) {
      await expect(call(event, raw, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
  })

  it('refuses a recording made for a connection that is no longer live', async () => {
    const rig = harness(switchable)
    const run = rig.handlers.get(CHANNEL.run)!
    const call = rig.handlers.get(CHANNEL.transcribe)!
    await run(rig.event(), { do: 'editTarget' }, 1)
    await run(rig.event(), { do: 'checkTarget', target: { kind: 'local' }, into: 'replace' }, 1)
    await new Promise(resolve => setImmediate(resolve))
    await expect(call(rig.event(), RECORDING, 1)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    await expect(call(rig.event(), RECORDING, 2)).resolves.toEqual({ ok: true, value: '3 bytes of audio/webm;codecs=opus' })
  })
})

describe('the command rule calls', () => {
  const CONFIG = { status: 200, body: { command_allowlist: ['podman *'], approvals: { mode: 'manual', deny: [] } } }
  const ADD = { change: 'add', kind: 'deny', rule: 'git push --force*' }

  it("reads a bot's rules, and the profile the connection reaches with no bot, each through the live connection's call", async () => {
    const rig = harness()
    rig.answers(CONFIG)
    const read = rig.handlers.get(CHANNEL.commandRules)!
    await expect(read(rig.event(), 'research', 0)).resolves.toEqual({ ok: true, value: { allow: ['podman *'], deny: [] } })
    await expect(read(rig.event(), null, 0)).resolves.toMatchObject({ ok: true })
    expect(rig.asked).toEqual([
      { method: 'GET', path: '/api/config', profile: 'research' },
      { method: 'GET', path: '/api/config', profile: null }
    ])
  })

  it('edits one rule, and answers the rules as Hermes then holds them', async () => {
    const rig = harness()
    rig.answers(CONFIG)
    await expect(rig.handlers.get(CHANNEL.editCommandRule)!(rig.event(), 'research', ADD, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    expect(rig.asked.map(ask => ask.method), 'the save went out, and the config read after it lacked the rule').toEqual(['GET', 'PUT', 'GET'])
    expect(rig.asked[0]?.path, 'an edit builds on the file').toBe('/api/config?include_defaults=false')
    expect(rig.asked[1]).toEqual({ method: 'PUT', path: '/api/config', profile: 'research', json: { config: { approvals: { deny: ['git push --force*'] } } } })
  })

  it('refuse a foreign frame, a malformed bot or edit, and a stale connection, without calling Hermes', async () => {
    const rig = harness()
    const [read, edit] = [rig.handlers.get(CHANNEL.commandRules)!, rig.handlers.get(CHANNEL.editCommandRule)!]
    for (const [event, bot] of [[rig.event('https://example.com/'), 'research'], [rig.event(), ' '], [rig.event(), 7], [rig.event(), undefined]] as const) {
      await expect(read(event, bot, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    for (const [event, bot, raw] of [
      [rig.event('https://example.com/'), 'research', ADD],
      [rig.event(), ' ', ADD],
      [rig.event(), 'research', { ...ADD, change: 'replace' }],
      [rig.event(), 'research', { ...ADD, kind: 'ask' }],
      [rig.event(), 'research', { ...ADD, rule: 7 }],
      [rig.event(), 'research', { ...ADD, rule: 'x'.repeat(4001) }],
      [rig.event(), 'research', null]
    ] as const) {
      await expect(edit(event, bot, raw, 0)).resolves.toMatchObject({ ok: false, refusal: { kind: 'rejected' } })
    }
    await expect(read(rig.event(), 'research', 99)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    await expect(edit(rig.event(), 'research', ADD, 99)).resolves.toMatchObject({ ok: false, refusal: { kind: 'stale' } })
    expect(rig.asked).toEqual([])
  })

  it('stop answering once disposed', () => {
    const { handlers, served } = harness()
    served.dispose()
    expect(handlers.has(CHANNEL.commandRules)).toBe(false)
    expect(handlers.has(CHANNEL.editCommandRule)).toBe(false)
  })
})

describe('parseDraft', () => {
  it('keeps the known fields of each kind of key, and no attachments for a draft an earlier build wrote', () => {
    expect(parseDraft({ key: 'bot:research', bot: 'research', text: 'x', extra: 1 })).toEqual({ key: 'bot:research', bot: 'research', text: 'x', attachments: [], quote: null })
    expect(parseDraft({ key: 'new', bot: null, text: '' })).toEqual({ key: 'new', bot: null, text: '', attachments: [], quote: null })
    expect(parseDraft({ key: 'group:launch-plan', bot: null, text: '@sam go' })).toEqual({ key: 'group:launch-plan', bot: null, text: '@sam go', attachments: [], quote: null })
  })

  it('refuses a key of a kind no place to type has', () => {
    for (const key of ['room:launch-plan', 'group:', 'chat', ':x', 'newer']) expect(parseDraft({ key, bot: null, text: 'x' }), key).toBeNull()
  })

  it('keeps the known fields of each attachment, and refuses a draft with one it cannot read', () => {
    const held = { id: 'a-1', name: 'error.png', kind: 'image', size: 2048 }
    expect(parseDraft({ key: 'new', bot: null, text: '', attachments: [{ ...held, path: '/etc/passwd' }], quote: null })).toEqual({ key: 'new', bot: null, text: '', attachments: [held], quote: null })
    for (const attachments of ['a-1', [{ ...held, kind: 'pdf' }], [{ ...held, size: -1 }], [{ ...held, name: '' }]]) {
      expect(parseDraft({ key: 'new', bot: null, text: '', attachments })).toBeNull()
    }
  })
})

describe('parseDraft and a quote', () => {
  const quote = { from: 'hermes', text: 'The folder holds two files.' }

  it('keeps the quote a draft replies to, and none for a draft an earlier build wrote', () => {
    expect(parseDraft({ key: 'chat:s1', bot: null, text: '', quote: { ...quote, extra: 1 } })).toEqual({ key: 'chat:s1', bot: null, text: '', attachments: [], quote })
    expect(parseDraft({ key: 'chat:s1', bot: null, text: 'x', quote: null })?.quote).toBeNull()
    expect(parseDraft({ key: 'chat:s1', bot: null, text: 'x' })?.quote).toBeNull()
  })

  it('refuses a draft with a quote it cannot read', () => {
    for (const bad of ['The folder', { ...quote, from: 'bot' }, { ...quote, text: ' ' }, { from: 'you' }]) {
      expect(parseDraft({ key: 'chat:s1', bot: null, text: 'x', quote: bad }), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('parseFileRequest', () => {
  it('keeps the three known fields', () => {
    expect(parseFileRequest({ action: 'show', sessionId: 's1', path: '/a/b', extra: 1 })).toEqual({ action: 'show', sessionId: 's1', path: '/a/b' })
  })
})
