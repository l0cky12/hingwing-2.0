import type { SessionId } from '@highwing/hermes/domain'
import type { StepView } from '@highwing/thread'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ViewerBody, type ViewerHandlers } from '../src/renderer/chat/Gallery'
import { FIT, type Picture, type PictureId } from '../src/renderer/chat/gallery-model'
import { ImageSessionContext, ImageView, settle } from '../src/renderer/chat/Image'
import { Step } from '../src/renderer/chat/Step'
import { Markdown } from '../src/renderer/chat/text'

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const WEB = { kind: 'web', url: 'https://example.com/c.png' } as const
const answering = (outcome: Awaited<ReturnType<Parameters<typeof settle>[1]['image']>>) => ({ image: vi.fn(async () => outcome) })

const render = (source: string) => renderToStaticMarkup(<Markdown source={source} caret={false} nodeKey="t1/0" />)

describe('settling an image request', () => {
  it('turns the bytes main answers with into a blob url', async () => {
    const bridge = answering({ ok: true, type: 'image/png', bytes: PNG })
    const state = await settle(WEB, bridge)
    expect(bridge.image).toHaveBeenCalledWith(WEB)
    expect(state).toMatchObject({ s: 'ready', url: expect.stringMatching(/^blob:/) })
    if (state.s === 'ready') {
      const blob = await (await fetch(state.url)).blob()
      expect(blob.type).toBe('image/png')
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PNG)
      URL.revokeObjectURL(state.url)
    }
  })

  it('keeps the bytes main sent, typed as main sniffed them, after the url is revoked', async () => {
    const state = await settle(WEB, answering({ ok: true, type: 'image/webp', bytes: PNG }))
    if (state.s !== 'ready') throw new Error('the image did not settle')
    URL.revokeObjectURL(state.url)
    expect(state.blob.type).toBe('image/webp')
    expect(new Uint8Array(await state.blob.arrayBuffer())).toEqual(PNG)
  })

  it.each([
    ['a refusal', answering({ ok: false })],
    ['a bridge that throws', { image: vi.fn(async () => { throw new Error('gone') }) }]
  ])('fails on %s', async (_, bridge) => {
    await expect(settle(WEB, bridge)).resolves.toEqual({ s: 'failed' })
  })

  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 'mailto:a@example.com', 'c.png'])('fails on %s without asking main', async url => {
    const bridge = answering({ ok: true, type: 'image/png', bytes: PNG })
    await expect(settle({ kind: 'web', url }, bridge)).resolves.toEqual({ s: 'failed' })
    await expect(settle(null, bridge)).resolves.toEqual({ s: 'failed' })
    expect(bridge.image).not.toHaveBeenCalled()
  })
})

describe('an image in a reply', () => {
  it('holds its place with a slot while main has not answered, and is no link', () => {
    const markup = render('Here is the chart.\n\n![a chart](https://example.com/c.png)')
    expect(markup).toContain('class="pic-slot"')
    expect(markup).not.toContain('<a ')
    expect(markup).not.toContain('![')
  })

  it('shows the alt text and the failure for a url main would refuse, with no trip to main', () => {
    const markup = render('![a chart](file:///etc/passwd)')
    expect(markup).toContain('a chart')
    expect(markup).toContain('Couldn&#x27;t load this image.')
    expect(markup).not.toContain('<img')
  })

  it('keeps a link a link', () => {
    expect(render('[a chart](https://example.com/c.png)')).toContain('<a href="https://example.com/c.png" target="_blank" rel="noreferrer" aria-expanded="false">a chart</a>')
  })
})

describe('the image view', () => {
  it('is a button that opens a dialog and holds the picture under its alt text, with no label of its own', () => {
    const markup = renderToStaticMarkup(<ImageView state={{ s: 'ready', url: 'blob:app://x/1', blob: new Blob([PNG]) }} alt="a chart" name="c.png" />)
    const button = /<button[^>]*>/.exec(markup)![0]
    expect(button).toContain('aria-haspopup="dialog"')
    expect(button).toContain('type="button"')
    expect(button).not.toContain('aria-label')
    expect(markup).toMatch(/<button[^>]*><img alt="a chart" src="blob:app:\/\/x\/1"\/><\/button>/)
  })

  it('says it could not load, under the alt text when there is one', () => {
    expect(renderToStaticMarkup(<ImageView state={{ s: 'failed' }} alt="a chart" name="c.png" />)).toMatch(/a chart.*Couldn&#x27;t load this image\./)
    expect(renderToStaticMarkup(<ImageView state={{ s: 'failed' }} alt="" name="image" />)).not.toContain('pic-alt')
  })
})

describe('the viewer', () => {
  const picture = (n: number): Picture => ({ id: `p${n}` as PictureId, url: `blob:app://x/${n}`, blob: new Blob([PNG], { type: 'image/png' }), alt: `chart ${n}`, name: `chart-${n}.png` })
  const THREE = [picture(1), picture(2), picture(3)]
  const on: ViewerHandlers = { dispatch: () => {}, save: () => {}, copy: () => {}, close: () => {}, natural: () => {}, box: () => {} }
  const draw = (pictures: readonly Picture[], index: number, said: Parameters<typeof ViewerBody>[0]['said'] = { s: 'idle' }) =>
    renderToStaticMarkup(<ViewerBody pictures={pictures} index={index} view={FIT} frame={null} said={said} on={on} />)
  const button = (markup: string, name: string) => new RegExp(`<button[^>]*aria-label="${name}"[^>]*>`).exec(markup)?.[0] ?? null

  it('says "2 of 3" and shows the picture under its alt text', () => {
    const markup = draw(THREE, 1)
    expect(markup).toContain('2 of 3')
    expect(markup).toMatch(/class="pic-stage"[^>]*><img alt="chart 2" src="blob:app:\/\/x\/2"/)
  })

  it('turns Previous off on the first picture and Next off on the last', () => {
    expect(button(draw(THREE, 0), 'Previous image')).toContain('aria-disabled="true"')
    expect(button(draw(THREE, 0), 'Next image')).not.toContain('aria-disabled="true"')
    expect(button(draw(THREE, 2), 'Previous image')).not.toContain('aria-disabled="true"')
    expect(button(draw(THREE, 2), 'Next image')).toContain('aria-disabled="true"')
  })

  it('marks the shown picture in the strip with aria-current, and names each by its alt text', () => {
    const strip = /<ol class="pic-strip"[^]*<\/ol>/.exec(draw(THREE, 1))![0]
    const current = [...strip.matchAll(/<button[^>]*>/g)].map(([tag]) => [/aria-label="([^"]*)"/.exec(tag)![1], tag.includes('aria-current="true"')])
    expect(current).toEqual([['chart 1', false], ['chart 2', true], ['chart 3', false]])
  })

  it('opens a single picture, as one outside a chat, with no count, strip, Previous or Next', () => {
    const markup = draw([picture(1)], 0)
    expect(markup).not.toContain('pic-strip')
    expect(markup).not.toContain('1 of 1')
    expect(button(markup, 'Previous image')).toBeNull()
    expect(button(markup, 'Next image')).toBeNull()
    for (const name of ['Save image', 'Copy image']) expect(button(markup, name)).not.toBeNull()
    expect(markup).toMatch(/<button[^>]*class="pic-close"[^>]*>.*Close<\/span><\/button>/)
  })

  it('says Fit on the zoom button until the picture is zoomed', () => {
    expect(draw(THREE, 0)).toMatch(/class="pic-zoom"[^>]*>Fit<\/button>/)
    expect(renderToStaticMarkup(<ViewerBody pictures={THREE} index={0} view={{ k: 'zoomed', scale: 1, pan: { x: 0, y: 0 } }} frame={null} said={{ s: 'idle' }} on={on} />)).toMatch(/class="pic-zoom"[^>]*>100%<\/button>/)
  })

  it.each([
    [{ s: 'saved', name: 'chart-2.png' }, 'Saved chart-2.png'],
    [{ s: 'copied' }, 'Copied'],
    [{ s: 'failed', message: "Highwing couldn't copy this image." }, 'Highwing couldn&#x27;t copy this image.'],
    [{ s: 'idle' }, '']
  ] as const)('says what Save or Copy said in a status line: %j', (said, words) => {
    expect(draw(THREE, 1, said)).toContain(`<p class="pic-said" role="status">${words}</p>`)
  })

  it('turns Save and Copy off while one of them works', () => {
    const markup = draw(THREE, 1, { s: 'busy' })
    expect(button(markup, 'Save image')).toContain('aria-disabled="true"')
    expect(button(markup, 'Copy image')).toContain('aria-disabled="true"')
  })
})

describe('a tool step with an image', () => {
  const step = (image: string | null): StepView => ({ key: 't1/0', title: [{ t: 'text', v: 'Ran ' }, { t: 'code', v: 'screenshot' }], detail: null, state: 'done', stat: null, duration: null, record: null, image, fix: null })
  const draw = (image: string | null, session: SessionId | null) =>
    renderToStaticMarkup(<ImageSessionContext value={session}><Step step={step(image)} live={false} elapsed={null} open={false} onToggle={() => {}} /></ImageSessionContext>)

  it('draws the image under the head row, even though the step has no record', () => {
    const markup = draw('/tmp/shot.png', 's1' as SessionId)
    expect(markup).toMatch(/class="head".*<\/div><div class="step-image"><span class="pic-slot"/)
  })

  it('names a failed image by the file it was', () => {
    expect(draw('/tmp/shot.png', null)).toContain('shot.png')
    expect(draw('/tmp/shot.png', null)).toContain('Couldn&#x27;t load this image.')
  })

  it('draws nothing for a step with no image', () => {
    expect(draw(null, 's1' as SessionId)).not.toContain('step-image')
  })
})
