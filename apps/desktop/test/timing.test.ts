import { rosterOf, type Bots, type Link } from '@highwing/hermes/domain'
import { describe, expect, it } from 'vitest'
import { feed } from '../src/main/connection'
import { startupTiming, timeHermes } from '../src/main/timing'

const clock = () => {
  let ms = 0
  return { now: () => ms, at: (next: number) => void (ms = next) }
}

describe('startupTiming', () => {
  it('writes one line once every mark is in, each at the first time it came', () => {
    const { now, at } = clock()
    const lines: string[] = []
    const mark = startupTiming(now, line => lines.push(line))
    at(4200.4)
    mark('link')
    at(610.6)
    mark('window')
    at(9000)
    mark('link')
    expect(lines).toEqual([])
    at(4380)
    mark('bots')
    at(9999)
    mark('bots')
    mark('window')
    expect(lines).toEqual(['highwing timing: window 611 ms, link 4200 ms, bots 4380 ms'])
  })
})

describe('timeHermes', () => {
  it('marks the link when it first goes online and the bots when Hermes first answers for them', () => {
    const link = feed<Link>({ state: 'connecting', attempt: 1 })
    const bots = feed<Bots>({ state: 'loading' })
    const marks: string[] = []
    timeHermes({ link, bots }, mark => marks.push(mark))
    bots.set({ state: 'offline' })
    expect(marks).toEqual([])
    link.set({ state: 'online' })
    bots.set({ state: 'listed', roster: rosterOf([]), edition: 1 })
    link.set({ state: 'connecting', attempt: 2 })
    link.set({ state: 'online' })
    expect(marks).toEqual(['link', 'bots'])
  })

  it.each<Bots>([{ state: 'unsupported' }, { state: 'refused' }])('marks the bots on an answer of $state, which the sidebar shows in place of a list', answer => {
    const bots = feed<Bots>({ state: 'loading' })
    const marks: string[] = []
    timeHermes({ link: feed<Link>({ state: 'connecting', attempt: 1 }), bots }, mark => marks.push(mark))
    bots.set(answer)
    expect(marks).toEqual(['bots'])
  })

  it('marks at once what is already there', () => {
    const marks: string[] = []
    timeHermes({ link: feed<Link>({ state: 'online' }), bots: feed<Bots>({ state: 'loading' }) }, mark => marks.push(mark))
    expect(marks).toEqual(['link'])
  })
})
