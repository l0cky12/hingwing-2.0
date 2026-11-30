import type { BotId, SessionId, Unread, UnreadChat } from '@highwing/hermes/domain'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readUnread, unreadStore } from '../src/main/unread'
import { tempDir } from '../../../scripts/temp-dir'
import { expectMode } from './support/mode'

const unread = (chat: string, bot: string): UnreadChat => ({ chat: chat as SessionId, bot: bot as BotId })
const EGGBOT = unread('local-0000', 'dr-eggbot')
const RESEARCH = unread('local-0102', 'research')
const LOCAL = JSON.stringify({ kind: 'local' })
const REMOTE = JSON.stringify({ kind: 'remote', host: 'studio' })
const text = (value: unknown) => JSON.stringify(value)
const emptyDir = () => join(tempDir('highwing-unread-'), 'unread')
const chatsOnly = (...chats: readonly UnreadChat[]): Unread => ({ chats, marked: [] })
const NONE = chatsOnly()

describe('readUnread', () => {
  it('reads the chats and the marks this build wrote', () => {
    expect(readUnread(text({ version: 1, chats: [EGGBOT, RESEARCH], marked: ['timothy'] }))).toEqual({ chats: [EGGBOT, RESEARCH], marked: ['timothy'] })
  })

  it('reads a file an older build wrote, with no marks, keeping its chats', () => {
    expect(readUnread(text({ version: 1, chats: [EGGBOT, RESEARCH] }))).toEqual(chatsOnly(EGGBOT, RESEARCH))
  })

  it('drops a row or a mark it cannot read and keeps the rest', () => {
    expect(readUnread(text({ version: 1, chats: [EGGBOT, null, { chat: '', bot: 'research' }, { chat: 'local-0102' }, { chat: 7, bot: 'research' }, RESEARCH], marked: ['timothy', '', 7, null, 'research'] })))
      .toEqual({ chats: [EGGBOT, RESEARCH], marked: ['timothy', 'research'] })
    expect(readUnread(text({ version: 1, chats: [EGGBOT], marked: 'timothy' })), 'marks that are not a list').toEqual(chatsOnly(EGGBOT))
  })

  it.each([
    ['half a file', '{"version": 1, "chats": ['],
    ['null', 'null'],
    ['no version', text({ chats: [EGGBOT] })],
    ['a later version', text({ version: 2, chats: [EGGBOT] })],
    ['chats that are not a list', text({ version: 1, chats: { 'local-0000': 'dr-eggbot' } })]
  ])('reads %s as none, without throwing', (_what, content) => {
    expect(readUnread(content)).toEqual(NONE)
  })
})

describe('unreadStore', () => {
  it('loads none for a place it never kept', () => {
    expect(unreadStore(emptyDir()).load(LOCAL)).toEqual(NONE)
  })

  it('reads back the latest it kept for a place, from a file only the user can read, in the shape older builds read', async () => {
    const dir = emptyDir()
    const store = unreadStore(dir)
    store.keep(LOCAL, chatsOnly(EGGBOT))
    store.keep(LOCAL, { chats: [EGGBOT, RESEARCH], marked: ['timothy' as BotId] })
    await store.settled()
    expect(unreadStore(dir).load(LOCAL)).toEqual({ chats: [EGGBOT, RESEARCH], marked: ['timothy'] })
    const [name] = readdirSync(dir)
    expect(readdirSync(dir)).toHaveLength(1)
    expectMode(join(dir, name!), 0o600)
    expect(JSON.parse(readFileSync(join(dir, name!), 'utf8'))).toEqual({ version: 1, chats: [EGGBOT, RESEARCH], marked: ['timothy'] })
  })

  it('keeps each place apart', async () => {
    const dir = emptyDir()
    const store = unreadStore(dir)
    store.keep(LOCAL, chatsOnly(EGGBOT))
    store.keep(REMOTE, chatsOnly(RESEARCH))
    await store.settled()
    const reread = unreadStore(dir)
    expect(reread.load(LOCAL)).toEqual(chatsOnly(EGGBOT))
    expect(reread.load(REMOTE)).toEqual(chatsOnly(RESEARCH))
  })

  it('loads what it was last given before the write reaches the disk', async () => {
    const store = unreadStore(emptyDir())
    store.keep(LOCAL, chatsOnly(EGGBOT))
    expect(store.load(LOCAL)).toEqual(chatsOnly(EGGBOT))
    await store.settled()
  })

  it('ignores a file it cannot read', async () => {
    const dir = emptyDir()
    const store = unreadStore(dir)
    store.keep(LOCAL, chatsOnly(EGGBOT))
    await store.settled()
    for (const name of readdirSync(dir)) writeFileSync(join(dir, name), '{"version": 1, "chats": [')
    expect(unreadStore(dir).load(LOCAL)).toEqual(NONE)
  })

  it('says why it could not keep the list', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const dir = emptyDir()
    mkdirSync(join(dir, '..'), { recursive: true })
    writeFileSync(dir, 'not a folder')
    const store = unreadStore(dir)
    store.keep(LOCAL, chatsOnly(EGGBOT))
    await expect(store.settled()).resolves.toBeUndefined()
    expect(logged).toHaveBeenCalledOnce()
    logged.mockRestore()
  })
})
