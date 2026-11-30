/**
 * The files of the fake Hermes machine, and Hermes's `GET /api/fs/download` over them (hermes_cli/web_routers/files.py:1533-1557).
 * Their words are their own: a client that read a file at the same path on this computer would get other words.
 */
import type { ServerResponse } from 'node:http'
import { fileNameOf } from '../domain/library'
import { downloadAsk, downloadedOf, type Download } from '../wire/download'
import { MEDIA_PATH, type FAR_IMAGE_ROUTES } from '../wire/far-image'
import { profiled } from '../wire/link'
import type { ChatSeed } from './fixture'

/** Absolute path -> the file's text. */
export type FarFiles = { readonly [path: string]: string }

export const isFarFiles = (value: unknown): value is FarFiles =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.entries(value).every(([path, text]) => path.startsWith('/') && typeof text === 'string')

/** What the route reads: the files, and each profile's chats, which own them. */
export interface Drive { readonly files: FarFiles; readonly chats: { readonly [profile: string]: readonly ChatSeed[] } }

export type DownloadAnswer = { readonly status: 200; readonly name: string; readonly bytes: Buffer } | { readonly status: number; readonly detail: string }

/** The chat must be one of the profile's (`_fs_owned_session`, files.py:1335-1347), and the path one of the machine's files. */
export function downloadAnswer({ files, chats }: Drive, query: URLSearchParams, profile: string): DownloadAnswer {
  const sessionId = query.get('session_id')
  const path = query.get('path') ?? ''
  if (sessionId !== null && !chats[profile]?.some(chat => chat.id === sessionId)) return { status: 404, detail: 'Session not found' }
  const text = Object.hasOwn(files, path) ? files[path] : undefined
  return text === undefined ? { status: 404, detail: 'File not found' } : { status: 200, name: fileNameOf(path), bytes: Buffer.from(text) }
}

/** As FastAPI's `FileResponse` sends a file, and `HTTPException` a refusal. */
export function sendDownload(response: ServerResponse, answer: DownloadAnswer): void {
  if ('detail' in answer) return void response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify({ detail: answer.detail }))
  response.writeHead(200, {
    'content-type': 'application/octet-stream', 'content-length': answer.bytes.byteLength, 'content-disposition': `attachment; filename="${answer.name}"`
  }).end(answer.bytes)
}

/** The route as a fixture run's connection answers it, through the same reading of Hermes's answer as a live route. No `files`: no route. */
export function fixtureDownload(files: FarFiles | undefined, chats: Drive['chats'] = {}): Download {
  return async file => {
    const asked = new URL(profiled(downloadAsk(file)).path, 'http://fixture').searchParams
    const answer = files === undefined ? { status: 404, detail: 'Not Found' } : downloadAnswer({ files, chats }, asked, file.bot)
    const bytes = 'bytes' in answer ? answer.bytes : Buffer.from(JSON.stringify({ detail: answer.detail }))
    const header = (name: string) => (name === 'content-disposition' && 'bytes' in answer ? `attachment; filename="${answer.name}"` : null)
    return downloadedOf({ status: answer.status, header, body: (async function* () { yield bytes })() }, file)
  }
}

/** The fixture header's `media`: absolute path, or web address, -> the bytes in base64. */
export type Media = Readonly<Record<string, string>>

/** The image types `GET /api/media` serves, by suffix (files.py:73-76). */
const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon'
}
const suffixOf = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''

/** The folders `GET /api/media` reads, under the home of the profile the request runs as (files.py:533-544). */
const mediaRoots = (home: string) => ['images', 'screenshots', 'cache'].map(folder => `${home}/${folder}/`)

type JsonAnswer = { readonly status: number; readonly body: unknown }
const detail = (status: number, words: string): JsonAnswer => ({ status, body: { detail: words } })

/**
 * Hermes's two routes that answer a file of its machine as a base64 data URL, over the header's `media`. `home`: the HERMES_HOME
 * of the profile the request runs as. `/api/media` checks the suffix, then the folder, then the file (files.py:555-576).
 * `/api/fs/read-data-url` reads any file there is and names its type by its suffix (files.py:1385-1422).
 */
export function imageAnswer(media: Media, route: (typeof FAR_IMAGE_ROUTES)[number]['path'], query: URLSearchParams, home: string): JsonAnswer {
  const path = query.get('path') ?? ''
  const held = path.startsWith('/') && Object.hasOwn(media, path) ? media[path] : undefined
  const type = MEDIA_TYPES[suffixOf(path)]
  if (route === MEDIA_PATH) {
    if (type === undefined) return detail(415, 'Unsupported media type')
    if (!mediaRoots(home).some(root => path.startsWith(root))) return detail(403, 'Path outside media roots')
    return held === undefined ? detail(404, 'File not found') : { status: 200, body: { data_url: `data:${type};base64,${held}` } }
  }
  return held === undefined ? detail(404, 'File not found') : { status: 200, body: { dataUrl: `data:${type ?? 'application/octet-stream'};base64,${held}` } }
}

export type StoredMessages = { readonly [sessionId: string]: readonly Readonly<Record<string, unknown>>[] }

export const isStoredMessages = (value: unknown): value is StoredMessages =>
  value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.values(value).every(rows => Array.isArray(rows) && rows.every(row => row !== null && typeof row === 'object' && !Array.isArray(row)))

/**
 * `GET /api/sessions/{id}/messages` over the header's `messages` (hermes_cli/web_routers/sessions.py:803-848): a page of at most
 * `limit` rows, 500 by default and at most, `offset` rows back from the newest, oldest first within the page. null: another path.
 * Unlike Hermes, it answers a chat whichever profile asks, and pages from the newest whatever `order` says.
 */
export function messagesAnswer(messages: StoredMessages | undefined, pathname: string, query: URLSearchParams): JsonAnswer | null {
  const sessionId = /^\/api\/sessions\/([^/]+)\/messages$/.exec(pathname)?.[1]
  if (sessionId === undefined) return null
  const id = decodeURIComponent(sessionId)
  const rows = messages !== undefined && Object.hasOwn(messages, id) ? messages[id]! : undefined
  if (rows === undefined) return detail(404, 'Session not found')
  const limit = Math.min(Number(query.get('limit') ?? 500) || 500, 500)
  const offset = Number(query.get('offset') ?? 0) || 0
  const page = rows.slice(Math.max(0, rows.length - offset - limit), Math.max(0, rows.length - offset))
  return { status: 200, body: { session_id: id, profile: 'default', messages: page, pagination: { limit, offset, order: 'latest', returned: page.length } } }
}
