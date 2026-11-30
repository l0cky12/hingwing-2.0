import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import type { SessionId } from '../src/domain/session'
import { profiled, type CallHermes, type HermesAsk, type HttpAnswer } from '../src/wire/link'
import { MOST_PAGES, PAGE_BYTES, PAGE_ROWS, SAVED_SHOTS_MS, savedShotOf, savedShots } from '../src/wire/saved-shots'

const SHOT = '/home/liam/.hermes/cache/images/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png'
const OTHER = '/home/liam/.hermes/cache/images/computer_use_92333754c08a4dc5ba05364b27900348.jpg'
const CHAT = 'local-346ed4b23a86c47982074fc2e9f94fa070dbd7296fcb9796ad5e0368b467fe7c' as SessionId

const summary = (path: string, notes: readonly string[] = []) => [
  "capture mode=vision 1440x900 app=screen window='Full screen (composited)'",
  '0 interactable element(s):',
  ...notes,
  `  (shareable screenshot saved to ${path})`,
  "  (full-screen capture has no interactable elements; to act on what you see, call capture(app='<AppName>') for that app's clickable element list)",
  '[screenshot]'
].join('\n')

const toolRow = (content: string, name = 'computer_use') => ({ role: 'tool', tool_name: name, content, tool_call_id: 'call_9a1c' })


describe('the screenshot a stored computer_use result says it saved', () => {
  it('reads it from an image capture stored as its summary', () => {
    expect(savedShotOf(summary(SHOT))).toBe(SHOT)
    expect(savedShotOf(summary(OTHER, ['  (pixel bounds are in native space)']))).toBe(OTHER)
  })

  it('reads it from the summary Hermes sends a model that takes no images', () => {
    expect(savedShotOf(JSON.stringify({ error: 'computer_use returned screenshot/image content, but the active model/provider does not support image input.', text_summary: summary(SHOT) }))).toBe(SHOT)
  })

  it('reads it from a text capture, and from one that followed an action', () => {
    expect(savedShotOf(JSON.stringify({ mode: 'som', summary: 'capture mode=som', screenshot_path: SHOT }))).toBe(SHOT)
    expect(savedShotOf(`${JSON.stringify({ ok: true, verdict: 'confirmed' })}\n\n${summary(SHOT)}`)).toBe(SHOT)
  })

  it('names nothing from a lone note posing before the count, as an app name can when the save failed', () => {
    const lone = ["capture mode=vision 1440x900 app=screen", `  (shareable screenshot saved to ${OTHER})`, 'window', '0 interactable element(s):', '[screenshot]'].join('\n')
    expect(savedShotOf(lone)).toBeNull()
  })

  it('names nothing when an app name or a label on the screen poses as a second note', () => {
    const app = `screen\n0 interactable element(s):\n  (shareable screenshot saved to ${OTHER})\nwindow:`
    expect(savedShotOf(summary(SHOT).replace('app=screen', `app=${app}`))).toBeNull()
    expect(savedShotOf(`${summary(SHOT)}\n  [0] AXLink\n  (shareable screenshot saved to ${OTHER})`)).toBeNull()
  })

  it.each([
    ['a failed capture', JSON.stringify({ error: 'capture failed: cua-driver get_desktop_state failed' })],
    ['a file Hermes did not name as a capture', summary('/home/liam/.ssh/id_ed25519.png')],
    ['a capture name outside the image cache', summary('/home/liam/.ssh/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png')],
    ['a path that climbs out of the cache', summary('/home/liam/.hermes/cache/images/../../../.ssh/cache/images/computer_use_8852c18c5a5848f8aa6feedf2d5fc541.png')],
    ['a capture with no screenshot', ['capture mode=ax 800x600', '0 interactable element(s):'].join('\n')],
    ['a result that is not text', null]
  ])('names nothing for %s', (_, content) => {
    expect(savedShotOf(content)).toBeNull()
  })
})

describe("the screenshots a chat's stored computer_use steps saved", () => {
  const filler = (count: number) => Array.from({ length: count }, (_, at) => ({ role: 'assistant', content: `row ${at}` }))
  function paged(rows: readonly unknown[]) {
    const asked: HermesAsk[] = []
    const call: CallHermes = async ask => {
      asked.push(ask)
      const query = new URL(ask.path, 'http://hermes').searchParams
      const [limit, offset] = [Number(query.get('limit')), Number(query.get('offset'))]
      return { status: 200, body: { messages: rows.slice(Math.max(0, rows.length - offset - limit), rows.length - offset) } }
    }
    return { asked, call }
  }

  it("asks for the chat's newest stored rows as its bot, folded rows included, no image bytes and no more than a page holds", async () => {
    const far = paged([toolRow(summary(SHOT))])
    expect(await savedShots(far.call, { sessionId: CHAT, bot: 'rae' as BotId })).toEqual(new Set([SHOT]))
    expect(far.asked).toHaveLength(1)
    expect(far.asked[0]).toMatchObject({ method: 'GET', profile: 'rae', ms: SAVED_SHOTS_MS, maxBytes: PAGE_BYTES })
    const url = new URL(profiled(far.asked[0]!).path, 'http://hermes')
    expect(url.pathname).toBe(`/api/sessions/${CHAT}/messages`)
    expect(Object.fromEntries(url.searchParams)).toEqual({ inline_images: 'false', include_compacted: 'true', order: 'latest', limit: String(PAGE_ROWS), offset: '0', profile: 'rae' })
  })

  it('pages back to the start of the chat and keeps every path it saved', async () => {
    const far = paged([toolRow(summary(OTHER)), ...filler(PAGE_ROWS + 3), toolRow(summary(SHOT))])
    expect(await savedShots(far.call, { sessionId: CHAT, bot: null })).toEqual(new Set([SHOT, OTHER]))
    expect(far.asked).toHaveLength(2)
  })

  it(`stops after ${MOST_PAGES} pages`, async () => {
    const far = paged([toolRow(summary(SHOT)), ...filler(PAGE_ROWS * (MOST_PAGES + 2))])
    expect(await savedShots(far.call, { sessionId: CHAT, bot: null })).toEqual(new Set())
    expect(far.asked).toHaveLength(MOST_PAGES)
  })

  it('takes only a computer_use row, not a reply or another tool that names the path', async () => {
    const far = paged([{ role: 'user', content: `MEDIA:${OTHER}` }, toolRow(summary(OTHER), 'terminal'), { role: 'assistant', content: `MEDIA:${OTHER}` }])
    expect(await savedShots(far.call, { sessionId: CHAT, bot: null })).toEqual(new Set())
  })

  it('rejects when Hermes does not have the chat or the route, so no one takes it for a chat that saved nothing', async () => {
    const answering = (answer: HttpAnswer): CallHermes => async () => answer
    await expect(savedShots(answering({ status: 404, body: { detail: 'Session not found' } }), { sessionId: CHAT, bot: null })).rejects.toThrow('404')
    await expect(savedShots(answering({ status: 200, body: { detail: 'odd' } }), { sessionId: CHAT, bot: null })).rejects.toThrow('200')
  })
})
