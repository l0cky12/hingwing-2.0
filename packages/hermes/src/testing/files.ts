/**
 * The files of the fake Hermes machine, and Hermes's `GET /api/fs/download` over them (hermes_cli/web_routers/files.py:1533-1557).
 * Their words are their own: a client that read a file at the same path on this computer would get other words.
 */
import type { ServerResponse } from 'node:http'
import { fileNameOf } from '../domain/library'
import { downloadAsk, downloadedOf, type Download } from '../wire/download'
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
