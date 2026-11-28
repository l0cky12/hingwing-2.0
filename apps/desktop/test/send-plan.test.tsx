import { offeredBy, sendPlan, type AdmissionId, type Generation, type SendPlan, type SlashCatalog, type TurnId } from '@highwing/hermes/domain'
import type { ThreadNode } from '@highwing/thread'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NONE_OPEN } from '../src/renderer/chat/open'
import { Node } from '../src/renderer/chat/Thread'
import { busyHint } from '../src/renderer/composer/busy'
import type { Editing } from '../src/renderer/composer/edit'

describe('the composer and queue rows, read from the domain', () => {
  it('steer a message into a running turn when the chat says steer', () => {
    const plan: SendPlan = sendPlan({
      run: { state: 'running', generation: 4 as Generation, stop: 'none', turn: { id: 't1' as TurnId, request: null, began: null, items: [], announced: null } },
      requests: [],
      tuning: { reasoning: null, busy: 'steer', effort: null, fast: null, yolo: null, approvals: null }
    }, [])
    expect(plan).toEqual({ by: 'steer', during: 4 })
  })

  it('offer a queued row what Hermes lets it do, and a lost row only its release', () => {
    expect(offeredBy({ s: 'queued', can: ['sendNow'] })).toEqual(['cancel', 'sendNow'])
    expect(offeredBy({ s: 'lost', generation: 7 as Generation })).toEqual(['release'])
  })
})

describe('the line under the composer while Hermes works', () => {
  const catalog: SlashCatalog = [{ kind: 'command', name: 'busy', description: 'Control how messages behave while Hermes is working' }]

  it('says a steered send is read after the current step, and a redirect stops it', () => {
    expect(busyHint('steer', 'Use ISO dates.', catalog, null)).toBe('Hermes is working. It reads this after its current step.')
    expect(busyHint('redirect', '', catalog, null)).toBe('Hermes is working. It stops this step to read this.')
  })

  it('says a queued send waits for the turn to finish', () => {
    expect(busyHint('submit', 'Now draft the release notes.', catalog, null)).toBe('Hermes is working. This waits until it finishes.')
  })

  it('says nothing when no turn runs, or when the line runs a command', () => {
    expect(busyHint('idle', 'Use ISO dates.', catalog, null)).toBeNull()
    expect(busyHint('submit', '/busy steer', catalog, null)).toBeNull()
    expect(busyHint('steer', '/busy queue', catalog, null)).toBeNull()
    expect(busyHint('steer', '/unlisted words', catalog, null)).toBe('Hermes is working. It reads this after its current step.')
  })

  it('says nothing while a queued message is being edited, since Send moves it to the back of the queue', () => {
    const editing: Editing = { kind: 'queued', press: 1, admissionId: 'adm-1' as AdmissionId, text: 'Also update the changelog.' }
    expect(busyHint('steer', 'Also update the changelog, under Unreleased.', catalog, editing)).toBeNull()
    expect(busyHint('redirect', 'Also update the changelog, under Unreleased.', catalog, editing)).toBeNull()
    expect(busyHint('submit', 'Also update the changelog, under Unreleased.', catalog, editing)).toBeNull()
  })
})

describe('words handed to a running turn', () => {
  const draw = (by: 'steer' | 'redirect' | null) => {
    const node: ThreadNode = { kind: 'steer', key: 't1/3', text: 'Use ISO dates in the changelog.', by }
    return renderToStaticMarkup(<Node node={node} endTone="live" elapsed={null} open={NONE_OPEN} onToggle={() => {}} onAnswer={async () => undefined} onAskAgain={async () => false} helpers={null} />)
  }
  const said = (markup: string) => Array.from(markup.matchAll(/<p class="notice steered">([^<]*)<\/p>/g), ([, text]) => text)

  it('say a steer was sent and is read after the current step', () => {
    expect(said(draw('steer'))).toEqual(['Sent. Hermes reads it after its current step.'])
  })

  it('say a redirect stopped the step to read them', () => {
    expect(said(draw('redirect'))).toEqual(['Hermes stopped its step to read this.'])
  })

  it('say nothing more when this window did not hand them over', () => {
    expect(said(draw(null))).toEqual([])
    expect(draw(null)).toContain('Use ISO dates in the changelog.')
  })
})
