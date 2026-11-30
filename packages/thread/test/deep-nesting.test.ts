import type { ChatMade, SessionId } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import { leafText, libraryOf, parseMarkdown, proseLeaves, type Block } from '../src/thread-view'

const isWeb = (url: string) => /^https?:/.test(url)
const chat = (said: string): ChatMade => ({ sessionId: 'long' as SessionId, title: 'Long', rows: [{ at: 1, said }] })
const words = (blocks: readonly Block[]) => proseLeaves(blocks).map(leafText).join('\n')

describe('the markdown parser on deeply nested replies', () => {
  const deepQuote = `Here you go:\n\n${'>'.repeat(10_000)} x\n`
  const deepList = `Steps:\n\n${'- '.repeat(10_000)}x\n`
  const deepMix = `${'> - '.repeat(5_000)}x\n`

  it('parses a reply of 10,000 nested quote marks and keeps its words (the renderer draws every reply with it)', () => {
    expect(words(parseMarkdown(deepQuote))).toMatch(/^Here you go:\n[> ]*x$/)
  })

  it('parses a reply of 10,000 nested list markers and keeps its words', () => {
    expect(words(parseMarkdown(deepList))).toMatch(/^Steps:\n[- ]*x$/)
  })

  it('parses quotes and lists nested in turn 10,000 deep', () => {
    expect(words(parseMarkdown(deepMix))).toMatch(/^[>\- ]*x$/)
  })

  it('still nests a few quotes and lists as blocks', () => {
    expect(parseMarkdown('> > - x')).toEqual([{ kind: 'quote', blocks: [{ kind: 'quote', blocks: [
      { kind: 'list', ordered: false, start: 1, items: [[{ kind: 'paragraph', inline: [{ t: 'text', v: 'x' }] }]] }
    ] }] }])
  })

  it("lists a bot's Library in main even when one reply nests quotes deeply", () => {
    expect(() => libraryOf([chat(deepQuote)], isWeb)).not.toThrow()
  })
})
