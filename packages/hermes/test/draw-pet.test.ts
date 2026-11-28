import { describe, expect, it } from 'vitest'
import gallery from '../../../fixtures/pets/gallery.json' with { type: 'json' }
import type { BotDraft, BotId } from '../src/domain/bots'
import { openHermes } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Fixture, type Images } from '../src/testing/fixture'
import type { Dialer, WireSocket } from '../src/wire/link'
import { callsIn, WITH_BOTS } from './support/errand'

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const png = (...more: readonly number[]) => `data:image/png;base64,${Buffer.from([...PNG, ...more]).toString('base64')}`
const PET = png(1, 2, 3, 4)
const UPLOAD = png(9, 9, 9)
const RAE = 'rae' as BotId
const DRAFT: BotDraft = { name: 'Rae', description: 'Writes the weekly report', model: null, persona: 'You keep every secret plan to yourself.' }
const DRAWN: Images = { available: true, picture: PET, delay_ms: 1200 }
const NO_BACKEND = 'Pet generation needs an image backend that supports reference images. Open `hermes tools` → Image Generation and configure Nous Portal, OpenRouter, or OpenAI (gpt-image-2) with an API key.'

async function launched(header: Partial<Fixture['header']>) {
  const clock = manualClock()
  const script = scriptedDialer({ ...WITH_BOTS, header: { ...WITH_BOTS.header, ...header } }, { clock })
  let socket: WireSocket | null = null
  const dial: Dialer = async request => (socket = await script(request))
  const hermes = openHermes({ call: noCall, dial, clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const calls = (method: string) => callsIn(script.received).filter(call => call.method === method)
  const picture = async (bot: BotId) => {
    const read = hermes.run({ do: 'botPicture', bot })
    await clock.advance(0)
    return read
  }
  const listedWithPicture = (bot: BotId) => {
    const bots = hermes.bots.get()
    return bots.state === 'listed' ? [bots.roster.featured, ...bots.roster.sections.flatMap(section => section.bots)].find(held => held?.id === bot)?.picture : undefined
  }
  const make = async () => {
    const made = hermes.run({ do: 'createBot', draft: DRAFT, picture: null })
    await clock.advance(0)
    expect(await made).toMatchObject({ ok: true, value: { bot: RAE } })
  }
  return { clock, hermes, calls, picture, listedWithPicture, make, drop: () => socket?.onClose?.(1006, 'dropped') }
}

const withPets = (images?: Images) => launched({ pets: gallery, ...(images === undefined ? {} : { images }) })

describe('drawing a bot a pet', () => {
  it("asks Hermes for one draft from the bot's name and description, keeps it as the bot's picture and lists the bot with it", async () => {
    const { clock, hermes, calls, picture, listedWithPicture, make } = await withPets(DRAWN)
    await make()
    expect(calls('pet.generate'), 'making a bot draws no pet by itself').toEqual([])

    const drawn = hermes.run({ do: 'drawBotPicture', bot: RAE })
    await clock.advance(1200)
    expect(await drawn).toEqual({ ok: true, value: 'kept' })

    const [asked, ...more] = calls('pet.generate')
    expect(more).toEqual([])
    expect(asked?.params?.count).toBe(1)
    expect(Object.keys(asked?.params ?? {}).sort()).toEqual(['count', 'prompt'])
    expect(asked?.params?.prompt, 'the name Hermes shows').toMatch(/\brae\b/i)
    expect(asked?.params?.prompt).toContain('Writes the weekly report')
    expect(asked?.params?.prompt, 'the persona stays on the Hermes machine').not.toContain('secret plan')
    expect(await picture(RAE)).toEqual({ ok: true, value: PET })
    await clock.advance(0)
    expect(listedWithPicture(RAE)).toBe(true)
  })

  it('draws the default bot one too, from its name alone', async () => {
    const { clock, hermes, calls, picture, listedWithPicture } = await withPets(DRAWN)
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'default' as BotId })
    await clock.advance(1200)
    expect(await drawn).toEqual({ ok: true, value: 'kept' })
    expect(calls('pet.generate')[0]?.params?.prompt).toContain('Emu')
    expect(await picture('default' as BotId)).toEqual({ ok: true, value: PET })
    await clock.advance(0)
    expect(listedWithPicture('default' as BotId)).toBe(true)
  })

  it.each([
    ['no image backend', { available: false }, `Hermes couldn't draw a pet: ${NO_BACKEND}`],
    ['a provider that fails', { available: true, error: 'The image provider is out of credit.', delay_ms: 300 }, "Hermes couldn't draw a pet: The image provider is out of credit."],
    ['no usable draft', { available: true }, "Hermes couldn't draw a pet: generation produced no usable drafts"]
  ] satisfies [string, Images, string][])("refuses in Hermes's words with %s, and leaves the bot's picture as it was", async (_, images, words) => {
    const { clock, hermes, calls, picture, make } = await withPets(images)
    await make()
    const drawn = hermes.run({ do: 'drawBotPicture', bot: RAE })
    await clock.advance(1_000)
    expect(await drawn).toEqual({ ok: false, refusal: { kind: 'rejected', message: words } })
    expect(calls('profiles.set_asset')).toEqual([])
    expect(await picture(RAE)).toEqual({ ok: true, value: null })
  })

  it('says a Hermes without pets cannot draw one', async () => {
    const { clock, hermes } = await launched({ images: DRAWN })
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(0)
    expect(await drawn).toEqual({ ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't draw pets." } })
  })

  it('draws nothing for a bot Hermes no longer has', async () => {
    const { clock, hermes, calls } = await withPets(DRAWN)
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'gone' as BotId })
    await clock.advance(1200)
    expect(await drawn).toMatchObject({ ok: false })
    expect(calls('pet.generate')).toEqual([])
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it.each([
    ['no PNG, JPEG or WebP', `data:image/gif;base64,${Buffer.from('GIF89a......').toString('base64')}`],
    ['over 2 MB', `data:image/png;base64,${Buffer.concat([Buffer.from(PNG), Buffer.alloc(2_000_000)]).toString('base64')}`]
  ])('refuses a draft that is %s, and stores nothing', async (_, draft) => {
    const { clock, hermes, calls, make } = await withPets({ available: true, picture: draft })
    await make()
    const drawn = hermes.run({ do: 'drawBotPicture', bot: RAE })
    await clock.advance(0)
    expect(await drawn).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes drew a pet that is not a PNG, JPEG or WebP of 2 MB or less.' } })
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it('throws the pet away when a picture is uploaded while Hermes draws, and keeps the upload', async () => {
    const { clock, hermes, picture, make } = await withPets(DRAWN)
    await make()
    const drawn = hermes.run({ do: 'drawBotPicture', bot: RAE })
    await clock.advance(100)
    const uploaded = hermes.run({ do: 'setBotPicture', bot: RAE, data: UPLOAD })
    await clock.advance(1200)
    expect(await uploaded).toEqual({ ok: true, value: undefined })
    expect(await drawn).toEqual({ ok: true, value: 'dropped' })
    expect(await picture(RAE)).toEqual({ ok: true, value: UPLOAD })
  })

  it('throws the pet away when the picture is removed while Hermes draws, and the bot stays with none', async () => {
    const { clock, hermes, picture, listedWithPicture } = await withPets(DRAWN)
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(100)
    const removed = hermes.run({ do: 'removeBotPicture', bot: 'research' as BotId })
    await clock.advance(1200)
    expect(await removed).toEqual({ ok: true, value: undefined })
    expect(await drawn).toEqual({ ok: true, value: 'dropped' })
    expect(await picture('research' as BotId)).toEqual({ ok: true, value: null })
    await clock.advance(0)
    expect(listedWithPicture('research' as BotId)).toBe(false)
  })

  it('starts a new draw when asked again after a removal threw the running one away, and keeps that pet', async () => {
    const { clock, hermes, calls, picture } = await withPets(DRAWN)
    const thrown = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(100)
    const removed = hermes.run({ do: 'removeBotPicture', bot: 'research' as BotId })
    await clock.advance(0)
    expect(await removed).toEqual({ ok: true, value: undefined })
    const asked = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(1200)
    expect(await thrown).toEqual({ ok: true, value: 'dropped' })
    await clock.advance(1200)
    expect(await asked).toEqual({ ok: true, value: 'kept' })
    expect(calls('pet.generate')).toHaveLength(2)
    expect(await picture('research' as BotId)).toEqual({ ok: true, value: PET })
  })

  it('asks Hermes for no draft when the picture is removed before the draw reaches pet.generate', async () => {
    const { clock, hermes, calls } = await withPets(DRAWN)
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    const removed = hermes.run({ do: 'removeBotPicture', bot: 'research' as BotId })
    await clock.advance(1200)
    expect(await removed).toEqual({ ok: true, value: undefined })
    expect(await drawn).toEqual({ ok: true, value: 'dropped' })
    expect(calls('pet.generate')).toHaveLength(0)
  })

  it('pays for one draw when asked twice while Hermes draws, and answers both', async () => {
    const { clock, hermes, calls } = await withPets(DRAWN)
    const first = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(100)
    const second = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(1200)
    expect(await Promise.all([first, second])).toEqual([{ ok: true, value: 'kept' }, { ok: true, value: 'kept' }])
    expect(calls('pet.generate')).toHaveLength(1)

    const again = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(1200)
    expect(await again).toEqual({ ok: true, value: 'kept' })
    expect(calls('pet.generate'), 'a later ask draws again').toHaveLength(2)
  })

  it('stores nothing when the link drops while Hermes draws', async () => {
    const { clock, hermes, calls, drop } = await withPets(DRAWN)
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(100)
    drop()
    await clock.advance(1200)
    expect(await drawn).toEqual({ ok: false, refusal: { kind: 'offline', message: "Highwing isn't connected to Hermes right now." } })
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it('gives up on a draw that takes longer than three minutes', async () => {
    const { clock, hermes, calls } = await withPets({ ...DRAWN, delay_ms: 240_000 })
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(180_000)
    expect(await drawn).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes took too long to draw a pet.' } })
    await clock.advance(60_000)
    expect(calls('profiles.set_asset')).toEqual([])
  })

  it("refuses as a picture is refused when Hermes can't keep it, and reads the roster again all the same", async () => {
    const { clock, hermes, calls } = await launched({ pets: gallery, images: { ...DRAWN, delay_ms: 0 }, assetFails: '[Errno 28] No space left on device' })
    const rosterReads = () => calls('profiles.list').filter(call => call.params?.include_sessions === true).length
    const reads = rosterReads()
    const drawn = hermes.run({ do: 'drawBotPicture', bot: 'research' as BotId })
    await clock.advance(0)
    expect(await drawn).toMatchObject({ ok: false, refusal: { message: expect.stringContaining('No space left on device') } })
    await clock.advance(0)
    expect(rosterReads()).toBe(reads + 1)
  })
})
