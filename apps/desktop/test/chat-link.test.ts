import type { SessionId } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import { chatLink, cut, linkIn, NEW_TEXT_MAX, NEW_TITLE_MAX, parseLink } from '../src/chat-link'

const chat = (sessionId: string) => ({ kind: 'chat', sessionId })
const asked = (fields: Partial<{ text: string; bot: string | null; title: string | null; send: boolean }>) => ({ kind: 'new', text: '', bot: null, title: null, send: false, ...fields })

describe('parseLink, chat links', () => {
  it.each([
    ['highwing://chat/local-0001', 'local-0001'],
    ['highwing://chat/local-832ffad3cb49cd0284d5dd4cb3a8790dafef42b38a259dc1d93e2bc962b80666', 'local-832ffad3cb49cd0284d5dd4cb3a8790dafef42b38a259dc1d93e2bc962b80666'],
    ['highwing://chat/chat-research-1', 'chat-research-1'],
    ['highwing://chat/local-0001-compressed', 'local-0001-compressed']
  ])('reads %s', (text, id) => {
    expect(parseLink(text)).toEqual(chat(id))
  })

  it.each([
    'highwing://other/x', 'highwing://chat/', 'highwing://chat', 'highwing://chat/a/b', 'highwing://chat/..', 'highwing://chat/a/../b', 'highwing://chat/a%2Fb',
    'highwing://chat/.hidden', 'https://x', 'https://chat/local-0001', 'hermes://chat/local-0001', 'highwing:chat/local-0001', 'HIGHWING://chat/local-0001',
    'highwing://chat/local-0001?send=hi', 'highwing://chat/local-0001#x', 'highwing://me@chat/local-0001', 'highwing://chat:1/local-0001', 'highwing://chat/local-0001/',
    `highwing://chat/${'a'.repeat(129)}`, '', 'local-0001'
  ])('names nothing for %s', text => {
    expect(parseLink(text)).toBeNull()
  })

  it('reads back every link it writes', () => {
    for (const id of ['local-0001', 'chat-x-1', 'branch-x-1', 'A_b-9'] as SessionId[]) expect(parseLink(chatLink(id))).toEqual(chat(id))
  })
})

describe('parseLink, new chat links', () => {
  it.each([
    ['highwing://new', asked({})],
    ['highwing://new/', asked({})],
    ['highwing://new?text=hello', asked({ text: 'hello' })],
    ['highwing://new?text=hello%20there&bot=research', asked({ text: 'hello there', bot: 'research' })],
    ['highwing://new?text=a+b', asked({ text: 'a b' })],
    ['highwing://new?text=one%0D%0Atwo', asked({ text: 'one\ntwo' })],
    ['highwing://new?text=%20%20%0A', asked({})],
    ['highwing://new?text=hi&send=1', asked({ text: 'hi', send: true })],
    ['highwing://new?text=hi&send=yes', asked({ text: 'hi' })],
    ['highwing://new?title=%20Weekly%0Areport%20', asked({ title: 'Weekly report' })],
    ['highwing://new?title=%20%20', asked({})],
    ['highwing://new?text=hi&utm=x', asked({ text: 'hi' })],
    ['highwing://new?text=50%', asked({ text: '50%' })]
  ])('reads %s', (text, link) => {
    expect(parseLink(text)).toEqual(link)
  })

  it.each([
    ['an odd bot name', 'highwing://new?text=hi&bot=Research'],
    ['a bot name with a path in it', 'highwing://new?text=hi&bot=..%2Fx'],
    ['an empty bot name', 'highwing://new?text=hi&bot='],
    ['a bot name longer than Hermes takes', `highwing://new?bot=${'a'.repeat(65)}`],
    ['a fragment', 'highwing://new?text=hi#x'],
    ['an empty fragment', 'highwing://new?text=hi#'],
    ['a user', 'highwing://me@new?text=hi'],
    ['a password', 'highwing://me:pw@new?text=hi'],
    ['a port', 'highwing://new:1?text=hi'],
    ['a path', 'highwing://new/chat?text=hi'],
    ['a text given twice', 'highwing://new?text=a&text=b'],
    ['a bot given twice', 'highwing://new?bot=research&bot=emu'],
    ['another host', 'highwing://newer?text=hi'],
    ['a capital scheme', 'HIGHWING://new?text=hi']
  ])('ignores a link with %s', (_, text) => {
    expect(parseLink(text)).toBeNull()
  })

  it('drops controls and bidi marks that would hide what is sent, and keeps tabs and newlines', () => {
    expect(parseLink('highwing://new?text=a%00b%1B%5B31m%E2%80%AEc%09d%0Ae&title=x%E2%81%A6y')).toEqual(asked({ text: 'ab[31mc\td\ne', title: 'xy' }))
  })

  it('cuts long text and a long title to their limits', () => {
    const link = parseLink(`highwing://new?text=${'a'.repeat(NEW_TEXT_MAX + 10)}&title=${'t'.repeat(NEW_TITLE_MAX + 10)}`)
    expect(link).toEqual(asked({ text: 'a'.repeat(NEW_TEXT_MAX), title: 't'.repeat(NEW_TITLE_MAX) }))
  })

  it('cuts a title between two characters, never inside one', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}'
    const link = parseLink(`highwing://new?title=${encodeURIComponent('t'.repeat(NEW_TITLE_MAX - 3) + family)}`)
    expect(link).toEqual(asked({ title: 't'.repeat(NEW_TITLE_MAX - 3) }))
  })
})

describe('cut', () => {
  it('keeps text within the limit as it is', () => {
    expect(cut('hello', 5)).toBe('hello')
  })

  it('never leaves half of a surrogate pair or an accent apart from its letter', () => {
    expect(cut('ab\u{1F600}', 3)).toBe('ab')
    expect(cut('abé', 3)).toBe('ab')
  })
})

describe('linkIn', () => {
  it('finds the link wherever Chromium put it on the command line', () => {
    expect(linkIn(['/usr/lib/highwing/highwing', '--ozone-platform-hint=auto', 'highwing://chat/local-0001', '--allow-file-access-from-files'])).toEqual(chat('local-0001'))
    expect(linkIn(['/usr/lib/highwing/highwing', '--ozone-platform-hint=auto', 'highwing://new?text=hi'])).toEqual(asked({ text: 'hi' }))
  })

  it('names nothing for a command line with no link, or a malformed one', () => {
    expect(linkIn(['/usr/lib/highwing/highwing', '--ozone-platform-hint=auto'])).toBeNull()
    expect(linkIn(['highwing', 'highwing://chat/a/../b', 'highwing://new?bot=Bad'])).toBeNull()
  })
})
