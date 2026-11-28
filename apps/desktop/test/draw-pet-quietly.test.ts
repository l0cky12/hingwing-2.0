import type { BotId, CommandOutcome, PetDrawn } from '@highwing/hermes/domain'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({
  picture: '',
  reads: [] as string[],
  effects: new Map<string, readonly unknown[]>()
}))

vi.mock('react', async original => ({
  ...(await original<typeof import('react')>()),
  useContext: () => 7,
  useSyncExternalStore: () => 0,
  useEffect: (effect: () => void, deps: readonly unknown[]) => {
    const key = String(deps[0])
    const last = host.effects.get(key)
    if (last !== undefined && last.every((dep, at) => dep === deps[at])) return
    host.effects.set(key, deps)
    effect()
  }
}))

vi.mock('../src/renderer/store', () => ({
  Epoch: {},
  run: async ({ bot }: { bot: string }) => {
    host.reads.push(bot)
    return { ok: true, value: host.picture }
  }
}))

const { useDrawPetQuietly, usePicture } = await import('../src/renderer/bots/pictures')

const png = (tail: number) => `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tail]).toString('base64')}`
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

async function shown(bot: BotId) {
  usePicture(bot)
  await settle()
  return usePicture(bot)
}

describe('a pet drawn after a bot is made', () => {
  beforeEach(() => {
    host.reads = []
    host.effects.clear()
  })

  it("replaces the window's copy of the face once Hermes keeps it", async () => {
    const bot = 'kept-bot' as BotId
    host.picture = png(1)
    const face = await shown(bot)
    expect(face).toMatch(/^blob:/)

    host.picture = png(2)
    useDrawPetQuietly(async () => ({ ok: true, value: 'kept' }))(bot)
    await settle()
    expect(await shown(bot), 'the pet, read again').not.toBe(face)
    expect(host.reads).toEqual([bot, bot])
  })

  it.each([
    ['thrown away for a picture changed meanwhile', { ok: true, value: 'dropped' }],
    ['refused', { ok: false, refusal: { kind: 'rejected', message: "Hermes couldn't draw a pet: no backend." } }]
  ] satisfies [string, CommandOutcome<PetDrawn>][])('leaves the face as it was when %s', async (_, outcome) => {
    const bot = `quiet-${outcome.ok}` as BotId
    host.picture = png(1)
    const face = await shown(bot)
    const asked: BotId[] = []
    const epochs: number[] = []
    useDrawPetQuietly(async (held, epoch) => {
      asked.push(held)
      epochs.push(epoch)
      return outcome
    })(bot)
    await settle()
    expect(asked).toEqual([bot])
    expect(epochs, 'sent on the connection the form was opened on').toEqual([7])
    expect(await shown(bot)).toBe(face)
    expect(host.reads).toEqual([bot])
  })
})
