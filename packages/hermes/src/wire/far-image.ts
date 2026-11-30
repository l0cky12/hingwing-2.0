/**
 * One image of the Hermes machine, read through Hermes's own routes when Highwing runs elsewhere
 * (hermes_cli/web_routers/files.py:555-576 and :1385-1422). Both answer JSON that holds the file as a base64 data URL, so a
 * route's `CallHermes` carries the read with the credential its kind of connection holds.
 */
import type { BotId } from '../domain/bots'
import type { CallHermes } from './link'

/** A file of the Hermes machine, asked as `bot`. null: the profile the route's own credential belongs to. */
export interface FarImage { readonly path: string; readonly bot: BotId | null }

/** The file's bytes, which the caller reads the type from. `too-big`: over the caller's cap, or over Hermes's own. */
export type FarBytes = Uint8Array | 'too-big' | 'missing'

export const MEDIA_PATH = '/api/media'
export const DATA_URL_PATH = '/api/fs/read-data-url'
export const FAR_IMAGE_MS = 30_000

/**
 * The routes in the order asked, each with the key its answer holds the data URL under. `/api/media` serves only an image under
 * the `images`, `screenshots` and `cache` folders of the profile it is asked as, which is where a tool's screenshot lands.
 * `/api/fs/read-data-url` reads any file Hermes does not hold back, so it is asked only for a path the first route passes on.
 */
export const FAR_IMAGE_ROUTES = [{ path: MEDIA_PATH, key: 'data_url' }, { path: DATA_URL_PATH, key: 'dataUrl' }] as const

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * A refusal that is the route's own rule and says nothing of the file: a path outside its folders (403), a type it does not
 * serve (415), or a Hermes with no such route, which the dashboard's catch-all answers (hermes_cli/web_server_dashboard.py:302).
 */
const passesOn = (status: number, body: unknown) =>
  status === 403 || status === 415 || (status === 404 && isObject(body) && typeof body.detail === 'string' && body.detail.startsWith('No such API endpoint:'))

const DATA_URL = /^data:[^;,]*;base64,/
const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4
/** Room for the JSON and the data URL's head around a file's base64, so a body past it is cut off before it is all read. */
const JSON_ROOM = 1024

function bytesOf(dataUrl: unknown, cap: number): FarBytes {
  if (typeof dataUrl !== 'string') return 'missing'
  const head = DATA_URL.exec(dataUrl)?.[0]
  if (head === undefined) return 'missing'
  if (dataUrl.length - head.length > base64Length(cap)) return 'too-big'
  const bytes = Buffer.from(dataUrl.slice(head.length), 'base64')
  return bytes.byteLength > cap ? 'too-big' : bytes
}

async function readThrough(routes: readonly (typeof FAR_IMAGE_ROUTES)[number][], call: CallHermes, { path, bot }: FarImage, cap: number): Promise<FarBytes> {
  for (const route of routes) {
    const { status, body } = await call({ method: 'GET', path: `${route.path}?${new URLSearchParams({ path })}`, profile: bot, ms: FAR_IMAGE_MS, maxBytes: base64Length(cap) + JSON_ROOM })
    if (status === 200) return bytesOf(isObject(body) ? body[route.key] : null, cap)
    if (status === 413) return 'too-big'
    if (!passesOn(status, body)) return 'missing'
  }
  return 'missing'
}

/** Rejects when a route cannot be asked at all, as `call` does. */
export const readFarImage = (call: CallHermes, file: FarImage, cap: number) => readThrough(FAR_IMAGE_ROUTES, call, file, cap)

/** `/api/media` alone, which serves only the bot's media folders, for a path no step named as its image. */
export const readMediaImage = (call: CallHermes, file: FarImage, cap: number) => readThrough([FAR_IMAGE_ROUTES[0]], call, file, cap)
