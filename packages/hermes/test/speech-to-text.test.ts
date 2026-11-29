import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import { openHermes } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Fixture } from '../src/testing/fixture'
import { BOUND, callsIn, WITH_BOTS } from './support/errand'

const RESEARCHER = 'research' as BotId

async function launched(more: Partial<Fixture['header']>, fixture: Fixture = WITH_BOTS) {
  const clock = manualClock()
  const script = scriptedDialer({ ...fixture, header: { ...fixture.header, ...more } }, { clock })
  const hermes = openHermes({ call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const asked = hermes.run({ do: 'speechToText', bot: RESEARCHER })
  await clock.advance(5_000)
  return { answer: await asked, calls: callsIn(script.received).filter(call => call.method === 'voice.toggle') }
}

describe('whether a bot can dictate', () => {
  it("asks voice.toggle's status in the bot's profile", async () => {
    const { answer, calls } = await launched({ speechToText: true })
    expect(answer).toEqual({ ok: true, value: 'ready' })
    expect(calls).toEqual([{ method: 'voice.toggle', params: { action: 'status', profile: RESEARCHER } }])
  })

  it('reads stt_available false as no speech-to-text set up on that Hermes', async () => {
    expect((await launched({ speechToText: false })).answer).toEqual({ ok: true, value: 'unset' })
  })

  it("can't tell for a Hermes without the call, or a socket that can't reach it, so the recording finds out", async () => {
    expect((await launched({})).answer).toEqual({ ok: true, value: 'unknown' })
    expect((await launched({ speechToText: false }, BOUND)).answer).toEqual({ ok: true, value: 'unknown' })
  })
})
