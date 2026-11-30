import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Notices, Sounds, Toast } from '../src/ipc-contract'
import type { CardSetup } from '../src/renderer/setup/screens'

const topics = vi.hoisted(() => ({ values: {} as { notices?: Notices; sounds?: Sounds; toasts?: readonly Toast[] } }))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async () => ({ ok: true, value: undefined }),
  useTopic: (topic: string | null) => (topic === 'link' ? { state: 'online' } : (topics.values as Record<string, unknown>)[topic ?? ''])
}))

import { live } from './support/live'
const { Settings } = await import('../src/renderer/setup/Settings')
const { besidePage, Toasts } = await import('../src/renderer/chrome/Toasts')

const ON: Notices = { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }
const AT_REST: CardSetup = { at: 'form', live: live({ kind: 'local' }, 1), notice: null }
const render = () => renderToStaticMarkup(<Settings setup={AT_REST} mode="bots" theme="system" accent="bot" onRequestClose={() => {}} />)

/** Each switch row's label, and whether its switch is checked and disabled, in page order. */
const switchesOf = (html: string) => Array.from(
  html.matchAll(/<p class="label" id="([^"]*)">([^<]*)<\/p>(?:(?!<input).)*<input type="checkbox" role="switch"([^>]*)\/>/g),
  ([, , label, attributes]) => `${label}${attributes!.includes('checked=""') ? ' on' : ' off'}${attributes!.includes('disabled=""') ? ' (disabled)' : ''}`
)
const sectionOf = (html: string, heading: string) => new RegExp(`<section class="card-section"[^>]*><h3[^>]*>${heading}</h3>(.*?)</section>`).exec(html)?.[1] ?? ''

beforeEach(() => {
  topics.values = { notices: ON, sounds: { muted: false, cue: 'chime' } }
})

describe('the Notifications page', () => {
  it('lists the master switch, then one switch per kind, then the test button, under Desktop alerts', () => {
    const desktop = sectionOf(render(), 'Desktop alerts')
    expect(switchesOf(desktop)).toEqual([
      'Enable notifications on', 'Approval needed on', 'Input needed on', 'Response ready on', 'Turn failed on', 'Background task finished on', 'Scheduled job finished on', 'Credit alerts on'
    ])
    expect(desktop).toContain('Off silences every desktop alert below.')
    expect(desktop).toMatch(/<p class="desc" id="([^"]*)">Desktop alerts show only while Highwing is in the background\.<\/p>.*<button type="button" class="btn" aria-describedby="\1">Send test notification<\/button>/)
  })

  it('disables each kind while the master switch is off, and keeps the user\'s pick of each', () => {
    topics.values = { ...topics.values, notices: { ...ON, enabled: false, reply: false } }
    expect(switchesOf(sectionOf(render(), 'Desktop alerts'))).toEqual([
      'Enable notifications off', 'Approval needed on (disabled)', 'Input needed on (disabled)', 'Response ready off (disabled)', 'Turn failed on (disabled)',
      'Background task finished on (disabled)', 'Scheduled job finished on (disabled)', 'Credit alerts on (disabled)'
    ])
  })

  it('keeps in-app notifications in a card of their own, which the master switch leaves alone', () => {
    topics.values = { ...topics.values, notices: { ...ON, enabled: false } }
    const inApp = sectionOf(render(), 'In-app notifications')
    expect(switchesOf(inApp)).toEqual(['Show notifications inside Highwing on'])
    expect(inApp).toContain('A toast inside the window when another chat finishes, fails or needs you while Highwing has focus.')
  })

  it('labels and describes every switch by its own row', () => {
    const html = render()
    for (const [, id] of html.matchAll(/<input type="checkbox" role="switch"[^>]*aria-labelledby="([^"]*)"/g)) {
      expect(html, id).toContain(`aria-describedby="${id}-desc"`)
      expect(html, id).toContain(`<p class="desc" id="${id}-desc">`)
    }
  })

  it('draws the switches disabled until main says what they are', () => {
    topics.values = {}
    expect(switchesOf(sectionOf(render(), 'Desktop alerts')).every(row => row.endsWith('(disabled)'))).toBe(true)
  })
})

describe('the Sounds page', () => {
  it('offers a mute switch, and the completion sound as a pick of three with a preview', () => {
    topics.values = { ...topics.values, sounds: { muted: true, cue: 'bell' } }
    const html = render()
    expect(switchesOf(html)).toContain('Mute interface sounds on')
    expect(html).toContain('Silences the completion sound and the sound of desktop alerts. Previews still play.')
    const pick = /<p class="label" id="([^"]*)">Completion sound<\/p><p class="desc" id="\1-desc">Plays when a bot’s turn finishes\.<\/p><\/div><div class="control"><select aria-labelledby="\1" aria-describedby="\1-desc">(.*?)<\/select>(.*?)<\/div>/.exec(html)
    expect(pick).not.toBeNull()
    expect(Array.from(pick![2]!.matchAll(/<option value="(\w+)"( selected="")?>(\w+)<\/option>/g), ([, value, selected, label]) => `${value} ${label}${selected ? ' (picked)' : ''}`))
      .toEqual(['chime Chime', 'bell Bell (picked)', 'blip Blip'])
    expect(pick![3]).toBe('<button type="button" class="btn" aria-label="Preview completion sound">Preview</button>')
  })
})

describe('the toasts', () => {
  it('sit on the wider side a page in the preview leaves uncovered', () => {
    expect(besidePage({ x: 734, y: 56, width: 446, height: 804 }, 1180), 'a page on the right').toEqual({ right: 462, width: 340 })
    expect(besidePage({ x: 288, y: 0, width: 492, height: 860 }, 1180), 'a page on the left, the chat on the right').toEqual({ right: 16, width: 340 })
    expect(besidePage({ x: 0, y: 0, width: 900, height: 860 }, 1180), 'a narrow uncovered strip').toEqual({ right: 16, width: 248 })
  })

  it('draw each toast\'s title and words as a button that opens it, with its own Close, inside one status region', () => {
    topics.values = { toasts: [{ id: 1, title: 'Hermes finished', body: 'Done.', opens: null }, { id: 2, title: 'Scheduled job finished', body: '', opens: null }] }
    const html = renderToStaticMarkup(<Toasts />)
    expect(html.startsWith('<div class="toasts" role="status">')).toBe(true)
    expect(Array.from(html.matchAll(/<button type="button" class="toast-open">(.*?)<\/button>/g), ([, inner]) => inner)).toEqual([
      '<span class="toast-title">Hermes finished</span><span class="toast-body">Done.</span>', '<span class="toast-title">Scheduled job finished</span>'
    ])
    expect(html.match(/aria-label="Close notification"/g)).toHaveLength(2)
  })

  it('leave an empty status region when there are none, so the first toast is announced', () => {
    topics.values = {}
    expect(renderToStaticMarkup(<Toasts />)).toBe('<div class="toasts" role="status"></div>')
  })
})
