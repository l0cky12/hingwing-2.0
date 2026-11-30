import { isShotPath, readFarImage, readMediaImage, savedShots, type CallHermes, type FarBytes, type FarImage, type StoredChat } from '@highwing/hermes'
import type { BotId, Session, SessionId } from '@highwing/hermes/domain'
import { parseMarkdown } from '@highwing/thread'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, win32 } from 'node:path'
import type { ImageOutcome, ImageRequest, ImageType } from '../ipc-contract'
import { itemsOf } from './files'
import { perKey } from './inline-page'

export const IMAGE_CAP = 10 * 1024 * 1024
const WEB_TIMEOUT_MS = 15_000
export const FAR_READS_AT_ONCE = 4

export interface ImageDeps {
  fetchWeb(url: string, signal: AbortSignal): Promise<Response>
  readLocal(path: string, cap: number): Promise<Uint8Array | 'too-big' | 'missing'>
  readFar(call: CallHermes, file: FarImage, cap: number): Promise<FarBytes>
  savedShots(call: CallHermes, chat: StoredChat): Promise<ReadonlySet<string>>
  /** Hermes's `/api/media` alone, wherever Hermes runs: it serves an image only from the bot's own media folders. */
  readMedia(call: CallHermes, file: FarImage, cap: number): Promise<FarBytes>
  readonly cap: number
  readonly timeoutMs: number
}

/**
 * The machine a session's Hermes runs on, which is where a path it names is read. `bot`: whose files Hermes is asked for.
 * `call`: the route of the connection that served the session, so a read never reaches a server the window moved to meanwhile.
 * null on this computer when that connection has no route to ask.
 */
export type Host =
  | { readonly at: 'here'; readonly bot: BotId | null; readonly call: CallHermes | null }
  | { readonly at: 'far'; readonly bot: BotId | null; readonly call: CallHermes }

/**
 * What a request is judged against: the session the window watches, and its Hermes's machine. `host` null: the live connection
 * does not serve the session. `watch`: the window's watch of the session, which belongs to one connection and one chat, so what
 * the chat's stored steps saved is read once while it lasts.
 */
export interface ImageContext { readonly session: Session | undefined; readonly host: Host | null; readonly watch: object | null }

/** An attachment's image is read from the attachment store, not here. */
export interface ImageLoader { load(request: Exclude<ImageRequest, { kind: 'attachment' }>, context: ImageContext): Promise<ImageOutcome> }

const REFUSED: ImageOutcome = { ok: false }

const startsWith = (bytes: Uint8Array, at: number, ascii: string) => [...ascii].every((char, index) => bytes[at + index] === char.charCodeAt(0))

/** The type comes from the bytes alone: a server's Content-Type and a file's extension are claims. SVG is not here on purpose, it can hold script. */
export function sniff(bytes: Uint8Array): ImageType | null {
  if (bytes[0] === 0x89 && startsWith(bytes, 1, 'PNG\r\n') && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (startsWith(bytes, 0, 'GIF87a') || startsWith(bytes, 0, 'GIF89a')) return 'image/gif'
  if (startsWith(bytes, 0, 'RIFF') && startsWith(bytes, 8, 'WEBP')) return 'image/webp'
  if (startsWith(bytes, 4, 'ftyp') && ftypBrands(bytes).some(brand => brand === 'avif' || brand === 'avis')) return 'image/avif'
  return null
}

/** The major brand, then the compatible brands, read only inside the `ftyp` box. An AVIF may name `mif1` first and `avif` after. */
function ftypBrands(bytes: Uint8Array): string[] {
  const end = Math.min(bytes.length, ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0)
  const brand = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  const brands = end >= 12 ? [brand(8)] : []
  for (let at = 16; at + 4 <= end; at += 4) brands.push(brand(at))
  return brands
}

const outcomeOf = (bytes: Uint8Array): ImageOutcome => {
  const type = sniff(bytes)
  return type === null ? REFUSED : { ok: true, type, bytes }
}

function isTooBig(response: Response, cap: number): boolean {
  const length = response.headers.get('content-length')
  return length !== null && Number(length) > cap
}

async function readBody(response: Response, cap: number): Promise<Uint8Array | null> {
  if (response.body === null) return null
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    if (size > cap) return null
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

async function loadWeb(url: string, deps: ImageDeps): Promise<ImageOutcome> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs)
  try {
    const response = await deps.fetchWeb(url, controller.signal)
    const final = URL.parse(response.url || url)?.protocol
    if (!response.ok || (final !== 'http:' && final !== 'https:') || isTooBig(response, deps.cap)) return REFUSED
    const bytes = await readBody(response, deps.cap)
    return bytes === null ? REFUSED : outcomeOf(bytes)
  } catch {
    return REFUSED
  } finally {
    clearTimeout(timer)
    // Whatever the verdict, stop the transfer: a refused or finished body must not keep its connection open.
    controller.abort()
  }
}

/** Authorization as `openablePath` does it: a path is served only when a finished step of the watched session named it as its image. */
const stepNamed = (session: Session, path: string) => {
  for (const item of itemsOf(session)) {
    if (item.kind === 'tool' && item.status.s === 'done' && item.status.image === path) return true
  }
  return false
}

/** A far path is absolute by that machine's rules, which may be Windows's. */
const isAbsoluteOn = (host: Host, path: string) => (host.at === 'here' ? isAbsolute : win32.isAbsolute)(path)

async function loadHosted(path: string, host: Host, deps: ImageDeps): Promise<ImageOutcome> {
  if (!isAbsoluteOn(host, path)) return REFUSED
  try {
    const bytes = await (host.at === 'here' ? deps.readLocal(path, deps.cap) : deps.readFar(host.call, { path, bot: host.bot }, deps.cap))
    return typeof bytes === 'string' ? REFUSED : outcomeOf(bytes)
  } catch {
    return REFUSED
  }
}

const loadTool = async (path: string, { session, host }: ImageContext, deps: ImageDeps): Promise<ImageOutcome> =>
  (host === null || session === undefined || !stepNamed(session, path) ? REFUSED : loadHosted(path, host, deps))

const replyNamed = (session: Session, path: string) => {
  for (const item of itemsOf(session)) {
    if (item.kind === 'text' && item.markdown.includes(path) && parseMarkdown(item.markdown).some(block => block.kind === 'media' && block.path === path)) return true
  }
  return false
}

type SavedShots = (watch: object | null, call: CallHermes, chat: StoredChat) => Promise<ReadonlySet<string>>
const NONE_SAVED: ReadonlySet<string> = new Set()

async function loadIfStepMade(sessionId: SessionId, path: string, { session, host, watch }: ImageContext, deps: ImageDeps, saved: SavedShots): Promise<ImageOutcome> {
  if (host === null || session === undefined) return REFUSED
  if (stepNamed(session, path)) return loadHosted(path, host, deps)
  const { call, bot } = host
  if (call === null || !isShotPath(path) || !replyNamed(session, path)) return REFUSED
  if (!(await saved(watch, call, { sessionId, bot }).catch(() => NONE_SAVED)).has(path)) return REFUSED
  try {
    const bytes = await deps.readMedia(call, { path, bot }, deps.cap)
    return typeof bytes === 'string' ? REFUSED : outcomeOf(bytes)
  } catch {
    return REFUSED
  }
}

export function imageLoader(deps: ImageDeps): ImageLoader {
  const walks = new WeakMap<object, Promise<ReadonlySet<string>>>()
  /** One walk per watch, shared by every image of the chat. A failed walk is dropped, so the next image asks again. */
  const saved: SavedShots = (watch, call, chat) => {
    const held = watch === null ? undefined : walks.get(watch)
    if (held !== undefined) return held
    const walk = deps.savedShots(call, chat)
    if (watch !== null) {
      walks.set(watch, walk)
      walk.catch(() => (walks.get(watch) === walk ? walks.delete(watch) : undefined))
    }
    return walk
  }
  return {
    load: (request, context) => {
      switch (request.kind) {
        case 'web': return loadWeb(request.url, deps)
        case 'tool': return loadTool(request.path, context, deps)
        case 'media': return loadIfStepMade(request.sessionId, request.path, context, deps, saved)
      }
    }
  }
}

export async function readLocalFile(path: string, cap: number): Promise<Uint8Array | 'too-big' | 'missing'> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return 'missing'
    if (info.size > cap) return 'too-big'
    const bytes = await readFile(path)
    return bytes.byteLength > cap ? 'too-big' : bytes
  } catch {
    return 'missing'
  }
}

/** `net.fetch` goes through Chromium's network stack, so it honours the system proxy and certificate store as the user's browser does. The global fetch does neither. */
export const webFetch = (net: Pick<Electron.Net, 'fetch'>) => (url: string, signal: AbortSignal) => net.fetch(url, { signal, credentials: 'omit', redirect: 'follow' })

const EXTENSION: { readonly [T in ImageType]: string } = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' }

export const CLIPBOARD_CAP = 64 * 1024 * 1024
const NAME_MAX = 80

export interface KeptImage { readonly type: ImageType; readonly bytes: Uint8Array; readonly filename: string }

/** The last part of a path, without the characters Windows, macOS or Linux refuse in a name, the dots and spaces Windows drops, or an extension. */
function baseOf(name: string): string {
  const part = name.split(/[\\/]/).at(-1)!.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^[.\s]+|[.\s]+$/g, '')
  return part.replace(/\.(png|jpe?g|gif|webp|avif)$/i, '').trim().slice(0, NAME_MAX).trim() || 'image'
}

export function keptImage(raw: unknown, cap: number): KeptImage | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { name, bytes } = raw as Record<string, unknown>
  if (typeof name !== 'string' || !(bytes instanceof Uint8Array) || bytes.byteLength > cap) return null
  const type = sniff(bytes)
  return type === null ? null : { type, bytes, filename: `${baseOf(name)}.${EXTENSION[type]}` }
}

export interface ImageClipboard { write(image: KeptImage): Promise<boolean> }

interface ClipboardElectron {
  readonly clipboard: Pick<Electron.Clipboard, 'write'>
  readonly nativeImage: Pick<typeof Electron.nativeImage, 'createFromBuffer'>
  readonly ClipboardItem: typeof Electron.ClipboardItem
}

/**
 * Electron decodes the bytes and puts them on the clipboard as PNG, the one image type every app reads from it. false when
 * it decodes them to an empty image, as it does for bytes it can't read.
 */
export function desktopImageClipboard(electron: ClipboardElectron): ImageClipboard {
  return {
    async write({ bytes }) {
      const image = electron.nativeImage.createFromBuffer(Buffer.from(bytes))
      if (image.isEmpty()) return false
      try {
        await electron.clipboard.write([new electron.ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })])
        return true
      } catch {
        return false
      }
    }
  }
}

export function desktopImageDeps(net: Pick<Electron.Net, 'fetch'>): ImageDeps {
  const inTurn = perKey<'far'>(FAR_READS_AT_ONCE)
  return {
    fetchWeb: webFetch(net),
    readLocal: readLocalFile,
    readFar: (call, file, cap) => inTurn('far', () => readFarImage(call, file, cap)),
    savedShots: (call, chat) => inTurn('far', () => savedShots(call, chat)),
    readMedia: (call, file, cap) => inTurn('far', () => readMediaImage(call, file, cap)),
    cap: IMAGE_CAP,
    timeoutMs: WEB_TIMEOUT_MS
  }
}

const NO_FAR_MACHINE: ImageDeps['readFar'] = async () => 'missing'

/** A fixture run answers from the header's `media` and touches neither the network nor the disk. Sniffing and the cap still apply to these bytes. */
export function fixtureImageDeps(media: Readonly<Record<string, string>> | undefined): ImageDeps {
  const held = (key: string) => (media !== undefined && Object.hasOwn(media, key) ? Buffer.from(media[key]!, 'base64') : null)
  return {
    async fetchWeb(url) {
      const bytes = held(url)
      return bytes === null ? new Response(null, { status: 404 }) : new Response(bytes, { headers: { 'content-length': String(bytes.byteLength) } })
    },
    async readLocal(path, cap) {
      const bytes = held(path)
      return bytes === null ? 'missing' : bytes.byteLength > cap ? 'too-big' : bytes
    },
    readFar: NO_FAR_MACHINE,
    savedShots: async () => NONE_SAVED,
    readMedia: NO_FAR_MACHINE,
    cap: IMAGE_CAP,
    timeoutMs: WEB_TIMEOUT_MS
  }
}
