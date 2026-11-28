import type { AdmissionId, QueuedAction } from '@highwing/hermes/domain'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { marked, pressedOf, unmarked, type MarkEvent } from '../src/renderer/chat/marks'
import { Pending, type OutboxRow } from '../src/renderer/chat/Thread'
import { QueuedStrip, type QueueControls, type QueuedRow } from '../src/renderer/composer/QueuedStrip'

const row = (more: Partial<QueuedRow>): QueuedRow =>
  ({ status: 'queued', key: 'input-1', text: 'Also update the changelog.', attachments: [], admissionId: 'adm-1' as AdmissionId, from: 'here', actions: ['sendNow', 'edit', 'cancel'], ...more }) as QueuedRow
const controls = (more: Partial<QueueControls> = {}): QueueControls => ({ canAct: true, pressed: new Map(), onAct: () => {}, ...more })
const strip = (rows: readonly QueuedRow[], more?: Partial<QueueControls>) => renderToStaticMarkup(<QueuedStrip rows={rows} queue={controls(more)} />)
const draw = (listed: QueuedRow, more?: Partial<QueueControls>) => strip([listed], more)
const buttons = (markup: string) => Array.from(markup.matchAll(/<button([^>]*)>([^<]*)<\/button>/g), ([, attributes, name]) => `${name}${attributes?.includes('disabled') ? ' (disabled)' : ''}`)
const words = (markup: string) => Array.from(markup.matchAll(/<span class="tag">([^<]*)<\/span>/g), ([, text]) => text)
const notices = (markup: string) => Array.from(markup.matchAll(/<p class="notice">([^<]*)<\/p>/g), ([, text]) => text)

function press(node: ReactNode, name: string): void {
  if (Array.isArray(node)) return node.forEach(child => press(child, name))
  if (!isValidElement(node)) return
  const { type, props } = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>
  if (typeof type === 'function') return press((type as (props: object) => ReactNode)(props), name)
  if (type === 'button' && props.children === name) props.onClick?.()
  press(props.children, name)
}

describe('the queued strip over the message box', () => {
  it('heads one queued row with the count, and shows the first line of its words with the whole of them on hover', () => {
    const markup = strip([row({ text: 'Give me a table of the rules\nwith one row per rule' })])
    expect(markup).toContain('Waiting for Hermes · 1')
    expect(markup).toMatch(/<p class="queued-text"[^>]*title="Give me a table of the rules\nwith one row per rule"[^>]*>Give me a table of the rules<\/p>/)
    expect(buttons(markup)).toEqual(['Send now', 'Edit', 'Cancel'])
  })

  it('counts every row Hermes lists, in its order', () => {
    const markup = strip([row({}), row({ key: 'input-2', admissionId: 'adm-2' as AdmissionId, text: 'And tag the release as v2.', from: 'elsewhere' })])
    expect(markup).toContain('Waiting for Hermes · 2')
    expect(words(markup)).toEqual(['Queued', 'Queued', 'From another app'])
  })

  it('is gone when Hermes lists nothing', () => {
    expect(strip([])).toBe('')
  })

  it('says how many files wait with a message', () => {
    const attachments = [{ id: 'f1' }, { id: 'f2' }] as unknown as QueuedRow['attachments']
    expect(draw(row({ attachments, actions: ['cancel'] }))).toContain('2 attachments')
  })

  it('ties each button to the words of its row, so two rows read apart', () => {
    const markup = draw(row({}))
    const textId = /<p class="queued-text" id="([^"]+)"/.exec(markup)?.[1]
    expect(textId).toBeDefined()
    expect(markup.match(new RegExp(`aria-describedby="${textId}"`, 'g'))).toHaveLength(3)
  })
})

describe('a queued row', () => {
  it('says it is queued and offers Send now, Edit and Cancel in that order', () => {
    const markup = draw(row({}))
    expect(words(markup)).toEqual(['Queued'])
    expect(buttons(markup)).toEqual(['Send now', 'Edit', 'Cancel'])
  })

  it('says when another app queued it, and offers only what Hermes allows', () => {
    const markup = draw(row({ from: 'elsewhere', actions: ['cancel'] }))
    expect(words(markup)).toEqual(['Queued', 'From another app'])
    expect(buttons(markup)).toEqual(['Cancel'])
  })

  it('says a row on its way into the turn is, and offers nothing', () => {
    const markup = draw(row({ status: 'steering', actions: [] }))
    expect(words(markup)).toEqual(['On its way into this turn'])
    expect(buttons(markup)).toEqual([])
  })

  it('explains a lost row and offers to discard it, without naming the app that sent it', () => {
    const markup = draw(row({ status: 'lost', from: 'elsewhere', actions: ['release'] }))
    expect(words(markup)).toEqual(["Hermes restarted during this message and can&#x27;t finish it. Messages behind it wait until you discard it."])
    expect(buttons(markup)).toEqual(['Discard'])
  })

  it('keeps every button of a pressed row disabled, the pressed one saying what it does, until Hermes lists the row differently', () => {
    const pressed = new Map<AdmissionId, QueuedAction>([['adm-1' as AdmissionId, 'cancel']])
    expect(buttons(draw(row({}), { pressed }))).toEqual(['Send now (disabled)', 'Edit (disabled)', 'Cancelling… (disabled)'])
    expect(buttons(draw(row({ actions: ['sendNow'] }), { pressed: new Map([['adm-1' as AdmissionId, 'sendNow']]) }))).toEqual(['Sending… (disabled)'])
    expect(buttons(draw(row({ status: 'lost', actions: ['release'] }), { pressed: new Map([['adm-1' as AdmissionId, 'release']]) }))).toEqual(['Discarding… (disabled)'])
  })

  it('disables its buttons while the chat is not live', () => {
    expect(buttons(draw(row({}), { canAct: false }))).toEqual(['Send now (disabled)', 'Edit (disabled)', 'Cancel (disabled)'])
  })

  it('hands the pressed action and its own row to the chat, once', () => {
    const acted: [string, QueuedAction][] = []
    const other = row({ key: 'input-2', admissionId: 'adm-2' as AdmissionId, text: 'And tag the release as v2.', actions: ['cancel'] })
    press(<QueuedStrip rows={[row({}), other]} queue={controls({ onAct: (pressedRow, action) => acted.push([pressedRow.text, action]) })} />, 'Send now')
    expect(acted).toEqual([['Also update the changelog.', 'sendNow']])
  })
})

describe('a press on a queued row', () => {
  const queued = row({})
  const listing = (...rows: QueuedRow[]): MarkEvent => ({ kind: 'listed', listed: new Map(rows.map(listed => [listed.admissionId, listed])) })
  const after = (...events: MarkEvent[]) => pressedOf(events.reduce(marked, unmarked(new Map([[queued.admissionId, queued]]))))

  it('holds while Hermes lists the row unchanged', () => {
    expect(after({ kind: 'pressed', row: queued, action: 'sendNow' }, listing(queued))).toEqual(new Map([[queued.admissionId, 'sendNow']]))
  })

  it('ends for good once Hermes lists the row differently, even when the row later reads as it did', () => {
    const steering = row({ status: 'steering', actions: [] })
    expect(after({ kind: 'pressed', row: queued, action: 'sendNow' }, listing(steering), listing(queued))).toEqual(new Map())
  })

  it('ends for good once Hermes stops listing the row, even when the row comes back', () => {
    expect(after({ kind: 'pressed', row: queued, action: 'cancel' }, listing(), listing(queued))).toEqual(new Map())
  })

  it('ends when Hermes refuses it', () => {
    expect(after({ kind: 'pressed', row: queued, action: 'cancel' }, { kind: 'refused', row: queued })).toEqual(new Map())
  })
})

describe('a message Hermes has not listed', () => {
  const sending = (pending: OutboxRow) => renderToStaticMarkup(<Pending row={pending} />)

  it('stays in the thread, reading Sending with no buttons, and a refused one shows why', () => {
    expect(notices(sending({ status: 'sending', key: 'k', text: 'Hi', attachments: [] }))).toEqual(['Sending'])
    expect(buttons(sending({ status: 'sending', key: 'k', text: 'Hi', attachments: [] }))).toEqual([])
    expect(sending({ status: 'failed', key: 'k', text: 'Hi', attachments: [], detail: 'Hermes refused it.' })).toMatch(/<p class="err"[^>]*>Hermes refused it\.<\/p>/)
  })
})
