/**
 * Speech to text through Hermes's own upload route (hermes_cli/web_routers/audio.py:89-150). The
 * gateway's socket carries no transcription, so each route posts the recording to the gateway's
 * HTTP listener with the credential its kind of connection holds.
 */
import type { Outcome, Recording, SpeechToText } from '../domain/command'
import type { Connection } from './link'

/** Turns one recording into text. A refusal's message is plain words for the composer to show. */
export type Transcribe = (recording: Recording, signal?: AbortSignal) => Promise<Outcome<string>>

export const TRANSCRIBE_PATH = '/api/audio/transcribe'
/** Hermes answers only once the text is ready, and a local model on a slow machine takes its time. */
export const TRANSCRIBE_MS = 120_000

type Obj = Readonly<Record<string, unknown>>
const isObject = (value: unknown): value is Obj => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The JSON body the route reads: the recording as a base64 data URL, and its type. */
export const transcribeBody = ({ mime, audio }: Recording): Obj =>
  ({ data_url: `data:${mime};base64,${Buffer.from(audio).toString('base64')}`, mime_type: mime })

export const CANT_REACH: Outcome<never> = { ok: false, refusal: { kind: 'offline', message: "Highwing can't reach Hermes, so it couldn't turn that into text." } }
export const CANT_TRANSCRIBE: Outcome<never> = {
  ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't turn speech into text for Highwing. Update Hermes, then try again." }
}

export const sentence = (words: string) => (/[.!?]$/.test(words) ? words : `${words}.`)

/** How Hermes's refusal starts when its machine has no speech-to-text provider (tools/transcription_tools.py `_no_provider_error`). */
const NO_PROVIDER = 'No STT provider available'
export const NO_SPEECH_TO_TEXT = "Dictation isn't set up on this Hermes."

/** What Hermes's answer means. An empty transcript is a success: Hermes heard no words. */
export function transcriptOf(status: number, body: unknown): Outcome<string> {
  if (status === 200 && isObject(body) && body.ok === true && typeof body.transcript === 'string') return { ok: true, value: body.transcript.trim() }
  if (status === 404 || status === 405) return CANT_TRANSCRIBE
  const detail = isObject(body) && typeof body.detail === 'string' && body.detail.trim() !== '' ? sentence(body.detail.trim()) : null
  if (detail?.startsWith(NO_PROVIDER)) return { ok: false, refusal: { kind: 'unset', message: NO_SPEECH_TO_TEXT, detail } }
  return { ok: false, refusal: { kind: 'rejected', message: `Hermes couldn't turn that into text.${detail === null ? '' : ` ${detail}`}` } }
}

/**
 * What `voice.toggle`'s status says of speech-to-text (tui_gateway/methods_voice.py `_voice_toggle_status`), which resolves
 * the provider as a transcription would. It names no profile, as the upload names none, so both run in the connection's own
 * profile. A Hermes without the call, or without `stt_available` in its answer, or one that can't be asked now, is
 * `unknown`, and the recording itself finds out.
 */
export async function speechToText(conn: Pick<Connection, 'call'>): Promise<SpeechToText> {
  const status = await conn.call('voice.toggle', { action: 'status' }).catch(() => null)
  return typeof status?.stt_available !== 'boolean' ? 'unknown' : status.stt_available ? 'ready' : 'unset'
}
