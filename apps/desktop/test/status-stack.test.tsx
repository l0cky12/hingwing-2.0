import type { BackgroundProcess, Goal, Heartbeat, Loop, ProcessId, SessionId } from '@highwing/hermes/domain'
import { loadFixture, playToEnd } from '@highwing/hermes/testing'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { countsDown, every, goalParts, heartbeatParts, lastLines, loopParts, pressesOf, processChip, processesParts, processesWords, tookWords } from '../src/renderer/composer/stack'
import { StatusStack } from '../src/renderer/composer/StatusStack'

const process = (state: BackgroundProcess['state']): BackgroundProcess => ({ id: 'proc_1' as ProcessId, command: 'npm run dev', state, startedAt: null, tail: '' })
const RUNNING = process({ s: 'running' })
const ended = (code: number | null, why: string | null) => process({ s: 'exited', code, why, at: null })

const GOAL: Goal = {
  title: 'Ship the release notes', status: 'active', turns: { used: 3, max: 20 },
  contract: { outcome: null, verification: null, constraints: null, boundaries: null, stopWhen: null },
  subgoals: [], gates: [], pausedWhy: null, verdict: null, waiting: null
}
const LOOP: Loop = { prompt: 'Check the build', status: 'active', mode: 'interval', everyS: 300, ticks: { fired: 2, max: 0 }, nextAt: null, heldByGoal: false, awaiting: false, pausedWhy: null, stoppedWhy: null }
const HEARTBEAT: Heartbeat = { prompt: 'Any news?', status: 'active', everyS: 1800, fired: 0, lastAt: null }
const NOW = 1_800_000_000_000

const draw = (more: Partial<Parameters<typeof StatusStack>[0]>) => renderToStaticMarkup((
  <StatusStack
    chat={'s-stack' as SessionId} plan={null} processes={[]} control={null} disabled={false}
    onKill={() => new Promise(() => {})} onControl={() => new Promise(() => {})} returnFocus={() => {}} {...more}
  />
))

describe('the status stack', () => {
  it('draws no row for a chat with no process, goal, loop or heartbeat, and keeps its status line', () => {
    expect(draw({})).toBe('<p class="stack-said" role="status"></p>')
  })

  it('draws a closed row for each thing Hermes holds, processes first', () => {
    const markup = draw({ processes: [RUNNING], control: { goal: GOAL, loop: LOOP, heartbeat: HEARTBEAT } })
    const rows = [...markup.matchAll(/<button type="button" class="head" aria-expanded="false">(.*?)<span class="chev"/g)].map(match => match[1]?.replace(/<[^>]*>/g, ''))
    expect(rows).toEqual(['1 running in the background', 'Goal Turn 3 of 20 Working', 'Loop Every 5 min', 'Heartbeat Every 30 min'])
  })

  it('counts the processes running and the ones that finished, and names how many failed', () => {
    expect(processesWords([RUNNING, RUNNING])).toBe('2 running in the background')
    expect(processesWords([RUNNING, ended(0, 'exited')])).toBe('1 running, 1 finished in the background')
    expect(processesWords([ended(0, 'exited'), ended(-15, 'killed')])).toBe('2 finished in the background')
    expect(processesParts([RUNNING, ended(0, 'exited')])).toEqual([])
    expect(processesParts([ended(1, 'exited'), ended(2, 'exited'), ended(-15, 'killed')])).toEqual(['2 failed'])
  })

  it('says whether a process succeeded, failed with its code, or ended another way', () => {
    const words = (process: BackgroundProcess) => processChip(process).words
    expect(words(RUNNING)).toBe('Running')
    expect(words(ended(0, 'exited'))).toBe('Done')
    expect(words(ended(1, 'exited'))).toBe('Failed (exit 1)')
    expect(words(ended(-15, 'killed'))).toBe('Stopped')
    expect(words(ended(null, 'lost'))).toBe('Lost')
    expect(words(ended(null, null))).toBe('Ended')
  })

  it('says how long an ended process ran, in seconds under a minute and whole minutes above', () => {
    const ran = (ms: number) => tookWords({ ...process({ s: 'exited', code: 0, why: 'exited', at: NOW + ms }), startedAt: NOW })
    expect([12_400, 137_000, 5_400_000].map(ran)).toEqual(['12 s', '2 min', '1 h 30 min'])
    expect(tookWords({ ...RUNNING, startedAt: NOW })).toBeNull()
    expect(tookWords(ended(0, 'exited'))).toBeNull()
  })

  it('keeps the last lines of a long output and counts the ones it cut', () => {
    expect(lastLines('one\ntwo\n', 8)).toEqual({ shown: 'one\ntwo', cut: 0 })
    expect(lastLines('a\nb\nc\nd\n', 2)).toEqual({ shown: 'c\nd', cut: 2 })
  })

  it('marks the processes row live only while one runs', () => {
    expect(draw({ processes: [RUNNING, ended(1, 'exited')] })).toContain('<span class="live" aria-hidden="true"></span><span class="title">1 running, 1 finished in the background</span><span class="count"> 1 failed</span>')
    expect(draw({ processes: [ended(0, 'exited')] })).not.toContain('class="live"')
  })

  it('names the goal\'s turn and its state, a blocked check over the status', () => {
    expect(goalParts({ ...GOAL, status: 'paused' })).toEqual(['Turn 3 of 20', 'Paused'])
    expect(goalParts({ ...GOAL, verdict: { is: 'blocked', why: 'tests fail' } })).toEqual(['Turn 3 of 20', 'Blocked'])
    expect(goalParts({ ...GOAL, turns: { used: 3, max: 0 }, status: 'done' })).toEqual(['Turn 3', 'Done'])
  })

  it('counts a loop down to Hermes\'s next time on this clock', () => {
    expect(loopParts({ ...LOOP, nextAt: NOW + 245_000 }, NOW)).toEqual(['Every 5 min', 'Next in 4:05'])
    expect(loopParts({ ...LOOP, nextAt: NOW + 3_725_000 }, NOW)).toEqual(['Every 5 min', 'Next in 1:02:05'])
    expect(loopParts({ ...LOOP, nextAt: NOW - 1 }, NOW)).toEqual(['Every 5 min', 'Due'])
    expect(loopParts({ ...LOOP, nextAt: NOW + 245_000, heldByGoal: true }, NOW)).toEqual(['Every 5 min', 'Waiting for the goal'])
    expect(loopParts({ ...LOOP, nextAt: NOW + 245_000, awaiting: true }, NOW)).toEqual(['Every 5 min', 'Awaiting response'])
    expect(countsDown({ ...LOOP, nextAt: NOW + 245_000, awaiting: true })).toBe(false)
    expect(loopParts({ ...LOOP, mode: 'self-paced' }, NOW)).toEqual(['Self-paced'])
    expect(heartbeatParts({ ...HEARTBEAT, status: 'paused' })).toEqual(['Every 30 min', 'Paused'])
    expect([30, 3600, 5400].map(every)).toEqual(['30 s', '1 h', '1 h 30 min'])
  })

  it('offers Pause or Resume as the card stands, and a Clear or Stop that asks first', () => {
    const offered = (...args: Parameters<typeof pressesOf>) => pressesOf(...args).map(({ act, ask }) => [act, ask !== null])
    expect(offered('goal', 'active')).toEqual([['goal.pause', false], ['goal.clear', true]])
    expect(offered('goal', 'paused')).toEqual([['goal.resume', false], ['goal.clear', true]])
    expect(offered('goal', 'done')).toEqual([['goal.clear', true]])
    expect(offered('goal', 'active', true)).toEqual([['goal.unwait', false], ['goal.pause', false], ['goal.clear', true]])
    expect(offered('loop', 'active')).toEqual([['loop.pause', false], ['loop.stop', true]])
    expect(offered('heartbeat', 'paused')).toEqual([['heartbeat.resume', false], ['heartbeat.clear', true]])
  })
})

describe('the processes of fixtures/processes.jsonl, through the client', () => {
  const fixture = loadFixture('fixtures/processes.jsonl')
  const sent = JSON.stringify(fixture.steps.flatMap(step => ('reads' in step ? [step.reads] : [])))

  it('shows and copies each output without the lines Hermes\'s shell wrapper added to it', async () => {
    expect(sent.match(/__HERMES_(?:PIPE|CWD)_/g), 'Hermes sent two wrapper lines of two marks for each of 3 processes').toHaveLength(12)
    const session = await playToEnd(fixture)
    const processes = session.processes ?? []
    expect(processes).toHaveLength(5)
    for (const { tail } of processes) {
      expect(tail).not.toContain('__HERMES_')
      expect(lastLines(tail).shown).not.toContain('__HERMES_')
    }
    expect(processes.find(process => process.command === 'pnpm test')?.tail).toBe(' Test Files  14 passed (14)\n      Tests  212 passed (212)\n   Duration  12.31s\n')
    expect(draw({ processes })).not.toContain('__HERMES_')
  })
})
