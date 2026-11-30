import type { CommandOutcome } from '@highwing/hermes/domain'
import { CLIPBOARD_TYPES, type Bridge, type ImageFile } from '../../ipc-contract'
import type { Picture } from './gallery-model'

export type Said = { readonly s: 'idle' } | { readonly s: 'busy' } | { readonly s: 'saved'; readonly name: string } | { readonly s: 'copied' } | { readonly s: 'failed'; readonly message: string }

export const IDLE: Said = { s: 'idle' }
const NOT_SAVED: Said = { s: 'failed', message: "Highwing couldn't save this image." }
const NOT_COPIED: Said = { s: 'failed', message: "Highwing couldn't copy this image." }

const fileOf = async (name: string, blob: Blob): Promise<ImageFile> => ({ name, bytes: new Uint8Array(await blob.arrayBuffer()) })

async function asked<T>(call: () => Promise<CommandOutcome<T>>, failed: Said, said: (value: T) => Said): Promise<Said> {
  try {
    const outcome = await call()
    return outcome.ok ? said(outcome.value) : { s: 'failed', message: outcome.refusal.message }
  } catch {
    return failed
  }
}

export async function savePicture(picture: Picture, bridge: Pick<Bridge, 'saveImage'>): Promise<Said> {
  const file = await fileOf(picture.name, picture.blob)
  return asked(() => bridge.saveImage(file), NOT_SAVED, path => (path === null ? IDLE : { s: 'saved', name: path.split(/[\\/]/).at(-1) ?? path }))
}

export async function copyPicture(picture: Picture, bridge: Pick<Bridge, 'copyImage'>, draw = drawnAsPng): Promise<Said> {
  const blob = CLIPBOARD_TYPES.has(picture.blob.type) ? picture.blob : await draw(picture.blob).catch(() => null)
  if (blob === null) return NOT_COPIED
  const file = await fileOf(picture.name, blob)
  return asked(() => bridge.copyImage(file), NOT_COPIED, () => ({ s: 'copied' }))
}

/** An animated GIF gives its first frame. */
async function drawnAsPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    return await canvas.convertToBlob({ type: 'image/png' })
  } finally {
    bitmap.close()
  }
}
