import type { SessionId } from '@highwing/hermes/domain'
import type { PageView } from '@highwing/thread'
import { isValidElement, type Context, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InlinePageOutcome, InlinePageRequest } from '../src/ipc-contract'

/** Each component's hooks keep their values between draws, keyed by its place in the tree. An effect runs when its inputs change, and a component left out of a draw is unmounted. */
const hooks = vi.hoisted(() => ({
  slots: new Map<string, unknown>(), drawn: new Set<string>(), cleanups: new Map<string, () => void>(), drawing: '', at: 0,
  contexts: new Map<unknown, unknown>()
}))
const slot = <T,>(start: () => T): [T, (next: T | ((held: T) => T)) => void, string] => {
  const key = `${hooks.drawing}#${hooks.at++}`
  hooks.drawn.add(key)
  if (!hooks.slots.has(key)) hooks.slots.set(key, start())
  return [hooks.slots.get(key) as T, next => hooks.slots.set(key, typeof next === 'function' ? (next as (held: T) => T)(hooks.slots.get(key) as T) : next), key]
}

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useState: (start: unknown) => slot(() => start).slice(0, 2),
  useRef: (start: unknown) => slot(() => ({ current: start }))[0],
  useId: () => 'frame-id',
  useContext: (context: Context<unknown>) => hooks.contexts.get(context),
  useEffect: (effect: () => (() => void) | void, inputs: readonly unknown[]) => {
    const [held, keep, key] = slot<readonly unknown[] | null>(() => null)
    if (held !== null && held.length === inputs.length && held.every((input, at) => Object.is(input, inputs[at]))) return
    keep(inputs)
    hooks.cleanups.get(key)?.()
    const cleanup = effect()
    if (cleanup) hooks.cleanups.set(key, cleanup)
  }
}))

const frame = vi.hoisted(() => ({
  asked: [] as InlinePageRequest[], answer: { ok: true, url: 'highwing-inline://t1/w/report.html' } as InlinePageOutcome,
  listeners: new Set<(event: MessageEvent) => void>(), posted: [] as unknown[]
}))
vi.stubGlobal('window', {
  highwing: { inlinePage: async (request: InlinePageRequest) => (frame.asked.push(request), frame.answer) },
  addEventListener: (_type: 'message', listener: (event: MessageEvent) => void) => frame.listeners.add(listener),
  removeEventListener: (_type: 'message', listener: (event: MessageEvent) => void) => frame.listeners.delete(listener)
})

const { FileCallContext } = await import('../src/renderer/chat/FilePath')
const { ImageSessionContext } = await import('../src/renderer/chat/Image')
const { NewestPagesContext, Pages } = await import('../src/renderer/chat/Pages')

interface Props { readonly [key: string]: unknown; readonly children?: ReactNode; readonly onClick?: () => void }
interface Drawn { readonly type: string; readonly props: Props }

function draw(node: ReactNode, found: Drawn[] = [], path = ''): Drawn[] {
  if (Array.isArray(node)) node.forEach((child, at) => draw(child, found, `${path}.${at}`))
  else if (isValidElement(node)) {
    const { type, props } = node as ReactElement<Props>
    if (typeof type === 'function') {
      hooks.drawing = `${path}/${type.name}`
      hooks.at = 0
      draw((type as (props: Props) => ReactNode)(props), found, hooks.drawing)
    } else {
      if (typeof type === 'string') found.push({ type, props })
      draw(props.children, found, `${path}/${typeof type === 'string' ? type : 'fragment'}`)
    }
  }
  return found
}

const PAGE: PageView = { path: '/w/report.html', title: 'Q3 report', version: 't2/1' }
const contentWindow = { postMessage: (data: unknown) => frame.posted.push(data) }

/** Draws the cards, unmounts what left the tree, and gives the frame its window as React would on mount. */
const drawCards = (page: PageView = PAGE) => {
  hooks.drawn.clear()
  const drawn = draw(Pages({ pages: [page] }))
  for (const [key, cleanup] of hooks.cleanups) {
    if (!hooks.drawn.has(key)) {
      cleanup()
      hooks.cleanups.delete(key)
      hooks.slots.delete(key)
    }
  }
  for (const key of [...hooks.slots.keys()]) if (!hooks.drawn.has(key)) hooks.slots.delete(key)
  const iframe = drawn.find(({ type }) => type === 'iframe')
  if (iframe !== undefined) (iframe.props.ref as { current: unknown }).current = { contentWindow }
  return drawn
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const report = (data: unknown, source: unknown = contentWindow) => frame.listeners.forEach(listener => listener({ data, source } as MessageEvent))
const button = (drawn: Drawn[], words: string) => drawn.find(({ type, props }) => type === 'button' && props.children === words)

beforeEach(() => {
  hooks.slots.clear()
  hooks.cleanups.clear()
  frame.asked = []
  frame.posted = []
  frame.listeners.clear()
  frame.answer = { ok: true, url: 'highwing-inline://t1/w/report.html' }
  hooks.contexts = new Map<unknown, unknown>([[FileCallContext, async () => ({ ok: true })], [ImageSessionContext, 's1' as SessionId], [NewestPagesContext, new Map([[PAGE.path, PAGE.version]])]])
})

describe('the newest card of a page', () => {
  it("asks main for the page and draws it in a frame that runs the page's script and nothing more", async () => {
    drawCards()
    await settle()
    const iframe = drawCards().find(({ type }) => type === 'iframe')
    expect(frame.asked).toEqual([{ sessionId: 's1', path: PAGE.path }])
    expect(iframe?.props).toMatchObject({ src: 'highwing-inline://t1/w/report.html', sandbox: 'allow-scripts', title: 'Q3 report', referrerPolicy: 'no-referrer' })
    expect(iframe?.props).not.toHaveProperty('allow')
  })

  it("says why when main can't show the page", async () => {
    frame.answer = { ok: false, reason: "This file isn't there any more." }
    drawCards()
    await settle()
    const drawn = drawCards()
    expect(drawn.some(({ type }) => type === 'iframe')).toBe(false)
    expect(drawn.find(({ props }) => props.className === 'file-note')?.props.children).toBe("This file isn't there any more.")
  })

  it('sizes the frame by its report, offers Scroll to end while the page is not at its end, and ignores a report from elsewhere', async () => {
    drawCards()
    await settle()
    expect(button(drawCards(), 'Scroll to end')).toBeUndefined()
    report({ highwing: 'inline-page', height: 2400, atEnd: false }, {})
    expect(button(drawCards(), 'Scroll to end')).toBeUndefined()
    report({ highwing: 'inline-page', height: 200, atEnd: false })
    const drawn = drawCards()
    expect(drawn.find(({ type }) => type === 'iframe')?.props.style).toEqual({ height: 200 })
    button(drawn, 'Scroll to end')!.props.onClick!()
    expect(frame.posted).toEqual([{ highwing: 'inline-page', do: 'end' }])
    report({ highwing: 'inline-page', height: 200, atEnd: true })
    expect(button(drawCards(), 'Scroll to end')).toBeUndefined()
  })

  it('loads the next version afresh, and takes a reader who was at the end to the end of it', async () => {
    drawCards()
    await settle()
    drawCards()
    report({ highwing: 'inline-page', height: 900, atEnd: true })
    frame.answer = { ok: true, url: 'highwing-inline://t2/w/report.html' }
    hooks.contexts.set(NewestPagesContext, new Map([[PAGE.path, 't3/0']]))
    drawCards({ ...PAGE, version: 't3/0' })
    report({ highwing: 'inline-page', height: 900, atEnd: true })
    expect(frame.posted).toEqual([])
    await settle()
    expect(drawCards({ ...PAGE, version: 't3/0' }).find(({ type }) => type === 'iframe')?.props.src).toBe('highwing-inline://t2/w/report.html')
    expect(frame.posted).toEqual([])
    report({ highwing: 'inline-page', height: 1800, atEnd: false })
    expect(frame.posted).toEqual([{ highwing: 'inline-page', do: 'end' }])
  })

  it('hides the page, says so, and shows it again', async () => {
    drawCards()
    await settle()
    button(drawCards(), 'Hide')!.props.onClick!()
    const hidden = drawCards()
    expect(hidden.some(({ type }) => type === 'iframe')).toBe(false)
    expect(frame.listeners.size).toBe(0)
    expect(button(hidden, 'Show')?.props).toMatchObject({ 'aria-expanded': false, 'aria-controls': 'frame-id' })
    expect(hidden.find(({ props }) => props.className === 'page-hidden')?.props.children).toBe('Page hidden')
    button(hidden, 'Show')!.props.onClick!()
    drawCards()
    await settle()
    expect(drawCards().some(({ type }) => type === 'iframe')).toBe(true)
  })
})

describe('an older card of a page', () => {
  it('draws no frame and asks for nothing, since the file on disk is the newest version', async () => {
    hooks.contexts.set(NewestPagesContext, new Map([[PAGE.path, 't9/0']]))
    const drawn = drawCards()
    await settle()
    expect(drawn.some(({ type }) => type === 'iframe')).toBe(false)
    expect(button(drawn, 'Hide')).toBeUndefined()
    expect(frame.asked).toEqual([])
  })
})
