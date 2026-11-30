import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Session } from '@highwing/hermes/domain'
import { loadFixture, play } from '@highwing/hermes/testing'
import { parseMarkdown, proseLeaves, threadView } from '../src/thread-view'

const inlineOf = (source: string) => {
  const block = parseMarkdown(source)[0]
  if (block?.kind !== 'paragraph') throw new Error('expected a paragraph')
  return block.inline
}

describe('Markdown images', () => {
  it('reads ![alt](url) as an image with the label as its alt text', () => {
    expect(inlineOf('![a chart](x.png)')).toEqual([{ t: 'image', src: 'x.png', alt: 'a chart' }])
  })

  it('keeps [label](url) a link', () => {
    expect(inlineOf('[a chart](x.png)')).toEqual([{ t: 'link', href: 'x.png', children: [{ t: 'text', v: 'a chart' }] }])
  })

  it('uses the plain text of a styled label as the alt', () => {
    expect(inlineOf('![a **bold** chart](x.png)')).toEqual([{ t: 'image', src: 'x.png', alt: 'a bold chart' }])
  })

  it('leaves an unclosed image as text until the closing paren arrives', () => {
    expect(inlineOf('![a](x.png')).toEqual([{ t: 'text', v: '![a](x.png' }])
    expect(inlineOf('![a](x.png)')).toEqual([{ t: 'image', src: 'x.png', alt: 'a' }])
  })

  it('keeps an image inside a link label', () => {
    expect(inlineOf('[![logo](l.png)](https://example.com)')).toEqual([
      { t: 'link', href: 'https://example.com', children: [{ t: 'image', src: 'l.png', alt: 'logo' }] }
    ])
  })
})

describe('the images fixture played through the real client', () => {
  it('settles with the reply image and the tool image as image nodes', async () => {
    const fixture = loadFixture(fileURLToPath(new URL('../../../fixtures/images.jsonl', import.meta.url)))
    let last: Session | undefined
    for await (const { session } of play(fixture)) last = session
    const turn = threadView(last as Session, { now: 0, timeZone: 'UTC' }).turns.at(-1)
    expect(turn?.end.kind).toBe('done')
    const images = (turn?.nodes ?? []).flatMap(node => (node.kind === 'prose' ? proseLeaves(parseMarkdown(node.markdown)) : []))
      .flatMap(leaf => ('kind' in leaf ? [] : leaf.filter(inline => inline.t === 'image')))
    expect(images).toEqual([{ t: 'image', src: 'https://example.com/signups-chart.png', alt: 'a chart' }])
    const steps = (turn?.nodes ?? []).flatMap(node => (node.kind === 'step' ? [node.step] : node.kind === 'group' ? node.steps : []))
    expect(steps.map(step => step.image)).toEqual(['/tmp/hermes-proto-work/dashboard.png'])
  })
})

describe('MEDIA lines', () => {
  const SHOT = '/home/liam/.hermes/cache/images/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png'

  it('reads the line at the end of a reply as a media block, and keeps it out of what find searches', () => {
    const blocks = parseMarkdown(`The screen shows the dashboard.\n\nMEDIA:${SHOT}`)
    expect(blocks).toEqual([{ kind: 'paragraph', inline: [{ t: 'text', v: 'The screen shows the dashboard.' }] }, { kind: 'media', path: SHOT }])
    expect(proseLeaves(blocks)).toEqual([blocks[0]!.kind === 'paragraph' ? blocks[0]!.inline : null])
  })

  it('ends the paragraph it follows with no blank line between', () => {
    expect(parseMarkdown(`Here it is:\nMEDIA:${SHOT}`).map(block => block.kind)).toEqual(['paragraph', 'media'])
  })

  it.each([
    ['a space after the colon', `MEDIA: ${SHOT}`, SHOT],
    ['a quoted name with spaces', "MEDIA:'/tmp/AI Brain/shot one.png'", '/tmp/AI Brain/shot one.png'],
    ['the whole line in code', `\`MEDIA:${SHOT}\``, SHOT],
    ['a Windows path', 'MEDIA:C:\\Users\\rae\\.hermes\\cache\\images\\shot.png', 'C:\\Users\\rae\\.hermes\\cache\\images\\shot.png'],
    ['a share on another machine', 'MEDIA:\\\\nas\\shots\\shot.png', '\\\\nas\\shots\\shot.png']
  ])('takes the path from %s', (_, line, path) => {
    expect(parseMarkdown(line)).toEqual([{ kind: 'media', path }])
  })

  it.each([
    ['a relative path', 'MEDIA:shot.png'],
    ['a tag inside a sentence', `Open MEDIA:${SHOT} to see it.`],
    ['no path', 'MEDIA:'],
    ['a path with words after it', `MEDIA:${SHOT} shows the dashboard.`],
    ['a path that ends in an image name after words', 'MEDIA:/tmp/shot.png is an example of a screenshot.png'],
    ['an unquoted name with spaces', 'MEDIA:/tmp/AI Brain/shot one.png']
  ])('leaves %s as text', (_, line) => {
    expect(parseMarkdown(line).map(block => block.kind)).toEqual(['paragraph'])
  })

  it('leaves a line inside a quote or a list as words, an example of the line', () => {
    expect(parseMarkdown(`> MEDIA:${SHOT}`)).toEqual([{ kind: 'quote', blocks: [{ kind: 'paragraph', inline: [{ t: 'text', v: `MEDIA:${SHOT}` }] }] }])
    expect(parseMarkdown(`- MEDIA:${SHOT}`)).toMatchObject([{ kind: 'list', items: [[{ kind: 'paragraph' }]] }])
  })

  it('leaves a line inside a code block as code', () => {
    expect(parseMarkdown(`\`\`\`\nMEDIA:${SHOT}\n\`\`\``)).toMatchObject([{ kind: 'code', text: `MEDIA:${SHOT}` }])
  })

  it('reads a line of 100,000 spaces at once, as each streamed piece of a reply is read again', () => {
    const started = performance.now()
    const blocks = [`MEDIA:/a${' '.repeat(100_000)}x`, `\`MEDIA:/a${' '.repeat(100_000)}x`, `MEDIA:"/a${' '.repeat(100_000)}x`].map(line => parseMarkdown(line))
    expect(performance.now() - started).toBeLessThan(100)
    expect(blocks.flat().map(block => block.kind)).toEqual(['paragraph', 'paragraph', 'paragraph'])
  })

  it('keeps a path with spaces after it, or before the closing mark', () => {
    expect(parseMarkdown(`MEDIA:${SHOT}   `)).toEqual([{ kind: 'media', path: SHOT }])
    expect(parseMarkdown(`\`MEDIA:${SHOT} \`  `)).toEqual([{ kind: 'media', path: SHOT }])
  })
})
