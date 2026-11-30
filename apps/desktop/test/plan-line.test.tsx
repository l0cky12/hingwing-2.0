import type { SessionId } from '@highwing/hermes/domain'
import { loadFixture, play, playToEnd } from '@highwing/hermes/testing'
import { threadView, type PlanEntryView, type PlanView } from '@highwing/thread'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LEAVES_AFTER_MS, newestPlan, step, type PlanLine, type PlanSource } from '../src/renderer/composer/plan-line'
import { StatusStack } from '../src/renderer/composer/StatusStack'

const NOW = 1_800_000_000_000
const entry = (id: string, text: string, state: PlanEntryView['state'], depth = 0): PlanEntryView => ({ key: `t0/p/e${id}`, text, state, depth })

function source(entries: readonly PlanEntryView[], running: boolean): PlanSource {
  const cancelled = entries.filter(each => each.state === 'cancelled').length
  const plan: PlanView = { done: entries.filter(each => each.state === 'done').length, total: entries.length - cancelled, cancelled, entries, openByDefault: running }
  return { plan, running }
}

const WORKING = source([entry('1', 'Read the log', 'done'), entry('2', 'Check the disk', 'doing'), entry('3', 'Say the cause', 'todo')], true)
const FINISHED = source([entry('1', 'Read the log', 'done'), entry('2', 'Check the disk', 'done'), entry('3', 'Say the cause', 'cancelled')], true)
const SETTLED = { ...FINISHED, running: false }
const NONE: PlanLine = { is: 'none' }

const seen = (line: PlanLine, ...sources: readonly (PlanSource | null)[]) =>
  sources.reduce((held, each) => step(held, { do: 'see', source: each, now: NOW }), line)

describe('the plan line', () => {
  it('shows a plan with entries, closed, and opens and closes on each press', () => {
    const shown = seen(NONE, WORKING)
    expect(shown).toEqual({ is: 'shown', open: false })
    const open = step(shown, { do: 'toggle' })
    expect(open).toEqual({ is: 'shown', open: true })
    expect(step(open, { do: 'toggle' })).toEqual(shown)
  })

  it('shows no line for no plan and for a plan with no entries', () => {
    expect(seen(NONE, null)).toEqual(NONE)
    expect(seen(NONE, source([], true))).toEqual(NONE)
  })

  it('keeps a finished plan while its turn runs, and lets it leave one minute after the turn settles', () => {
    const settled = seen(NONE, WORKING, FINISHED, SETTLED)
    expect(settled).toEqual({ is: 'leaving', open: false, at: NOW + LEAVES_AFTER_MS })
    expect(step(settled, { do: 'see', source: SETTLED, now: NOW + LEAVES_AFTER_MS - 1 })).toBe(settled)
    expect(step(settled, { do: 'see', source: SETTLED, now: NOW + LEAVES_AFTER_MS })).toEqual(NONE)
  })

  it('keeps a plan with work left after its turn settles', () => {
    expect(seen(NONE, WORKING, { ...WORKING, running: false })).toEqual({ is: 'shown', open: false })
  })

  it('shows no line for a finished plan whose turn had settled when the chat was read', () => {
    expect(seen(NONE, SETTLED)).toEqual(NONE)
  })

  it('goes at once for an empty plan, even while it leaves or is open', () => {
    const empty = source([], false)
    expect(seen(step(seen(NONE, WORKING), { do: 'toggle' }), empty)).toEqual(NONE)
    expect(seen(NONE, WORKING, SETTLED, empty)).toEqual(NONE)
  })

  it('stays hidden while only the states move on, and shows again for a plan with other entries', () => {
    const hidden = step(seen(NONE, WORKING), { do: 'hide', source: WORKING })
    expect(seen(hidden, FINISHED)).toBe(hidden)
    const other = source([entry('4', 'Free some space', 'doing')], true)
    expect(seen(hidden, other)).toEqual({ is: 'shown', open: false })
  })

  it('closes when the window shows another chat, and keeps its place in the minute', () => {
    const open = step(seen(NONE, WORKING), { do: 'toggle' })
    expect(step(open, { do: 'leave' })).toEqual({ is: 'shown', open: false })
    const leaving = step(seen(open, SETTLED), { do: 'leave' })
    expect(leaving).toEqual({ is: 'leaving', open: false, at: NOW + LEAVES_AFTER_MS })
  })
})

describe('the plan of fixtures/delegate.jsonl, through the client', () => {
  it('follows each todo.updated and leaves once the plan is done and its turn settled', async () => {
    const lines: PlanLine[] = []
    const words: string[] = []
    let line: PlanLine = NONE
    for await (const { session } of play(loadFixture('fixtures/delegate.jsonl'))) {
      const newest = newestPlan(threadView(session, { now: NOW, timeZone: 'UTC' }))
      if (newest === undefined) continue
      line = step(line, { do: 'see', source: newest, now: NOW })
      if (lines.at(-1) !== line) lines.push(line)
      if (newest !== null) words.push(`${newest.plan.done} of ${newest.plan.total} ${newest.plan.entries.find(each => each.state === 'doing')?.text ?? ''}`.trim())
    }
    expect([...new Set(words)]).toEqual([
      '0 of 3 Read cron.txt and backup.log for the failure',
      '1 of 3 Delegate space check: du -sh backups and df -h .',
      '3 of 3'
    ])
    expect(lines.map(each => each.is)).toEqual(['none', 'shown', 'leaving'])
    expect(step(line, { do: 'see', source: newestPlan(threadView(await playToEnd(loadFixture('fixtures/delegate.jsonl')), { now: NOW, timeZone: 'UTC' })) ?? null, now: NOW + LEAVES_AFTER_MS })).toEqual(NONE)
  })

  it('shows no line for the finished plan Hermes keeps when the chat is read again', async () => {
    const newest = newestPlan(threadView(await playToEnd(loadFixture('fixtures/delegate-reopened.jsonl')), { now: NOW, timeZone: 'UTC' }))
    expect(newest?.plan.done).toBe(3)
    expect(newest?.running).toBe(false)
    expect(step(NONE, { do: 'see', source: newest ?? null, now: NOW })).toEqual(NONE)
  })
})

describe('the plan line in the status stack', () => {
  const draw = (plan: PlanSource | null | undefined) => renderToStaticMarkup((
    <StatusStack
      chat={'s-plan' as SessionId} plan={plan} processes={[]} control={null} disabled={false}
      onKill={() => new Promise(() => {})} onControl={() => new Promise(() => {})} returnFocus={() => {}}
    />
  ))

  it('reads Plan, the count and the entry in progress, closed, with a Hide button beside it', () => {
    const markup = draw(WORKING)
    const head = markup.match(/<button type="button" class="head" aria-expanded="false">(.*?)<\/button>/)?.[1]?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
    expect(head).toBe('Plan 1 of 3 Check the disk')
    expect(markup).toContain('<span class="plan-line-bar" aria-hidden="true"><span style="width:33%"></span></span>')
    expect(markup).toContain('<button type="button" class="plan-line-hide" aria-label="Hide plan">Hide</button>')
    expect(markup).not.toContain('Plan entries')
  })

  it('draws nothing for the plan until the thread is read, and for no plan', () => {
    expect(draw(undefined)).not.toContain('Plan')
    expect(draw(null)).not.toContain('Plan')
  })
})
