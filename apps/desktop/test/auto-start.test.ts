import type { CallHermes, HermesAsk, HttpAnswer } from '@highwing/hermes'
import type { BotId } from '@highwing/hermes/domain'
import { configCall, RuleBook } from '@highwing/hermes/testing'
import { describe, expect, it } from 'vitest'
import { readAutoStart, setAutoStart } from '../src/main/auto-start'

const ADA = 'ada' as BotId

function hermes(locked = false) {
  const book = new RuleBook({ locked }, 'default')
  const asked: HermesAsk[] = []
  const call: CallHermes = async ask => {
    asked.push(ask)
    return configCall(book, { method: ask.method, path: ask.path, profile: ask.profile, json: 'json' in ask ? ask.json : undefined })!
  }
  return { call, asked, book }
}

const answers = (...replies: readonly (HttpAnswer | Error)[]): CallHermes => {
  const left = [...replies]
  return async () => {
    const reply = left.shift()!
    if (reply instanceof Error) throw reply
    return reply
  }
}

describe("whether a bot's Hermes starts its screen by itself", () => {
  it('reads bot_desktop.auto_start of the profile, which is off until someone turns it on', async () => {
    const { call, asked } = hermes()
    expect(await readAutoStart(call, ADA)).toEqual({ ok: true, value: false })
    expect(asked).toEqual([{ method: 'GET', path: '/api/config', profile: 'ada' }])
  })

  it('saves only that key for that profile, and answers what Hermes then holds', async () => {
    const { call, asked, book } = hermes()
    expect(await setAutoStart(call, ADA, true)).toEqual({ ok: true, value: true })
    expect(asked[0]).toEqual({ method: 'PUT', path: '/api/config', profile: 'ada', json: { config: { bot_desktop: { auto_start: true } } } })
    expect(book.config('ada').bot_desktop, "the screen's other settings stay").toEqual({ geometry: '1440x900', auto_start: true })
    expect(book.config('default').bot_desktop, 'another profile keeps its own').toMatchObject({ auto_start: false })
    expect(await readAutoStart(call, ADA)).toEqual({ ok: true, value: true })
  })

  it('says the change was not saved when Hermes drops it, as a managed install does', async () => {
    expect(await setAutoStart(hermes(true).call, ADA, true)).toEqual({ ok: false, refusal: { kind: 'rejected', message: "Hermes didn't save that change. An administrator may manage this setting." } })
  })

  it('does not call a save that got no answer, or could not be read back, a change that failed', async () => {
    const unsure = { ok: false, refusal: { kind: 'offline', message: "Highwing couldn't tell whether Hermes saved that change." } }
    expect(await setAutoStart(answers(new Error('socket hang up')), ADA, true)).toEqual(unsure)
    expect(await setAutoStart(answers({ status: 200, body: { ok: true } }, new Error('socket hang up')), ADA, true)).toEqual(unsure)
  })

  it('says a Hermes whose config holds no such setting cannot start a screen by itself', async () => {
    const unsupported = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't start a screen by itself. Update Hermes, then try again." } }
    expect(await readAutoStart(answers({ status: 200, body: { approvals: { mode: 'manual' } } }), null)).toEqual(unsupported)
    expect(await readAutoStart(answers({ status: 404, body: { detail: 'Not Found' } }), null)).toEqual(unsupported)
  })
})
