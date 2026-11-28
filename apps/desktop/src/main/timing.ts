import type { Feed, Hermes } from '@highwing/hermes'
import type { Bots } from '@highwing/hermes/domain'

export const MARKS = ['window', 'link', 'bots'] as const
export type Mark = typeof MARKS[number]

/** Takes each mark the first time it comes, and writes one line of the ms from `now()`'s zero to each once all of them are in. */
export function startupTiming(now: () => number, write: (line: string) => void): (mark: Mark) => void {
  const at: Partial<Record<Mark, number>> = {}
  return mark => {
    if (at[mark] !== undefined) return
    at[mark] = Math.round(now())
    if (MARKS.every(each => at[each] !== undefined)) write(`highwing timing: ${MARKS.map(each => `${each} ${at[each]} ms`).join(', ')}`)
  }
}

const whenFirst = <T>(feed: Feed<T>, hit: (value: T) => boolean, then: () => void) => {
  if (hit(feed.get())) return then()
  const stop = feed.subscribe(value => {
    if (!hit(value)) return
    stop()
    then()
  })
}

const ANSWERED: { readonly [S in Bots['state']]: boolean } = { loading: false, offline: false, unsupported: true, refused: true, listed: true }

/** Marks `link` when `hermes` is first online and `bots` when it first answers for its bots, so the sidebar has them or says why not. */
export function timeHermes(hermes: Pick<Hermes, 'link' | 'bots'>, mark: (mark: Mark) => void): void {
  whenFirst(hermes.link, link => link.state === 'online', () => mark('link'))
  whenFirst(hermes.bots, bots => ANSWERED[bots.state], () => mark('bots'))
}
