import type { CommandOutcome } from '@highwing/hermes/domain'
import { describe, expect, it, vi } from 'vitest'
import type { ImageFile } from '../src/ipc-contract'
import { copyPicture, savePicture } from '../src/renderer/chat/gallery-actions'
import type { Picture, PictureId } from '../src/renderer/chat/gallery-model'

const BYTES = Uint8Array.from([1, 2, 3, 4])
const DRAWN = Uint8Array.from([9, 9])
const picture = (type: string): Picture => ({ id: 'p1' as PictureId, url: 'blob:app://x/1', blob: new Blob([BYTES], { type }), alt: 'a chart', name: 'chart.png' })
const answering = <T>(outcome: CommandOutcome<T> | Error) => vi.fn<(file: ImageFile) => Promise<CommandOutcome<T>>>(async () => {
  if (outcome instanceof Error) throw outcome
  return outcome
})
const drawing = () => vi.fn<(blob: Blob) => Promise<Blob>>(async () => new Blob([DRAWN], { type: 'image/png' }))

describe('Save', () => {
  it("sends the picture's name and bytes, and says the file name main saved to", async () => {
    const saveImage = answering<string | null>({ ok: true, value: '/home/u/Downloads/chart.png' })
    await expect(savePicture(picture('image/png'), { saveImage })).resolves.toEqual({ s: 'saved', name: 'chart.png' })
    expect(saveImage).toHaveBeenCalledWith({ name: 'chart.png', bytes: BYTES })
  })

  it('says nothing when the user cancels', async () => {
    await expect(savePicture(picture('image/png'), { saveImage: answering<string | null>({ ok: true, value: null }) })).resolves.toEqual({ s: 'idle' })
  })

  it("shows main's words when main refuses", async () => {
    const saveImage = answering<string | null>({ ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't write the file." } })
    await expect(savePicture(picture('image/png'), { saveImage })).resolves.toEqual({ s: 'failed', message: "Highwing couldn't write the file." })
  })

  it('says Save failed when the bridge throws', async () => {
    await expect(savePicture(picture('image/png'), { saveImage: answering<string | null>(new Error('gone')) })).resolves.toMatchObject({ s: 'failed' })
  })
})

describe('Copy', () => {
  it.each(['image/png', 'image/jpeg'])('sends %s bytes as they are', async type => {
    const copyImage = answering<void>({ ok: true, value: undefined })
    const draw = drawing()
    await expect(copyPicture(picture(type), { copyImage }, draw)).resolves.toEqual({ s: 'copied' })
    expect(copyImage).toHaveBeenCalledWith({ name: 'chart.png', bytes: BYTES })
    expect(draw).not.toHaveBeenCalled()
  })

  it.each(['image/webp', 'image/gif', 'image/avif'])('draws %s to PNG first', async type => {
    const copyImage = answering<void>({ ok: true, value: undefined })
    await expect(copyPicture(picture(type), { copyImage }, drawing())).resolves.toEqual({ s: 'copied' })
    expect(copyImage).toHaveBeenCalledWith({ name: 'chart.png', bytes: DRAWN })
  })

  it('says Copy failed for a picture that cannot be drawn, with nothing sent', async () => {
    const copyImage = answering<void>({ ok: true, value: undefined })
    const said = await copyPicture(picture('image/webp'), { copyImage }, async () => { throw new Error('undecodable') })
    expect(said).toEqual({ s: 'failed', message: "Highwing couldn't copy this image." })
    expect(copyImage).not.toHaveBeenCalled()
  })

  it("shows main's words when main refuses", async () => {
    const copyImage = answering<void>({ ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't copy this image." } })
    await expect(copyPicture(picture('image/png'), { copyImage }, drawing())).resolves.toEqual({ s: 'failed', message: "Highwing couldn't copy this image." })
  })
})
