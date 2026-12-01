import type { Report } from '@highwing/hermes/domain'
import type { TurnView } from './thread-view'

/** A message another bot sent, as Hermes signs it. `message`: the words without the signature. */
export interface BotMessage { readonly name: string; readonly handle: string; readonly message: string }

/**
 * Hermes signs a bot's message "Message from 🤖 <name> (@<handle>): " (tools/bot_mode_dm.py:302). A relay rewrites the
 * handle to a form the receiving gateway can answer, at most `handle@connection` (tools/bot_relay.py:224-240).
 */
const SIGNATURE = /^Message from 🤖 ([^\n]+?) \(@([A-Za-z0-9][A-Za-z0-9_-]*(?:@[A-Za-z0-9][A-Za-z0-9_-]*)?)\): /
/** The sender asked for no answer (tools/bot_mode_probe.py:28). */
const NO_REPLY = '[no reply needed] '

export function signedByBot(text: string): BotMessage | null {
  const signed = SIGNATURE.exec(text)
  if (signed === null) return null
  const rest = text.slice(signed[0].length)
  return { name: signed[1]!, handle: signed[2]!, message: rest.startsWith(NO_REPLY) ? rest.slice(NO_REPLY.length) : rest }
}

export type TaskOutcome = 'completed' | 'incomplete' | 'stopped' | 'failed'

export interface ReportTask {
  readonly goal: string
  readonly outcome: TaskOutcome
  readonly seconds: number | null
  /** The agent's answer, Markdown. null when Hermes gave none. */
  readonly result: string | null
}

const DONE = new Set(['completed', 'success'])
const STOPPED = new Set(['interrupted', 'cancelled'])

const outcomeOf = (status: string, truncated: boolean): TaskOutcome =>
  DONE.has(status) ? (truncated ? 'incomplete' : 'completed') : STOPPED.has(status) ? 'stopped' : 'failed'

/** What Hermes appends for the model, not for a person (gateway/run_notifications.py:93-96, tools/process_registry_notifications.py:337). */
const TRAILER = /\n+\[INTERNAL NOTIFICATION — [\s\S]*$/
const TRANSCRIPT_LINE = /^Full live transcript \(complete tool\/assistant trace\): .*$/gm

function resultOf(text: string): string | null {
  const result = text.replace(TRANSCRIPT_LINE, '').trim()
  return result === '' ? null : result
}

const secondsOf = (given: string | undefined) => (given === undefined ? null : Number(given))

/** One task of a fan-out unit (`_format_batch_delegation`, tools/process_registry_notifications.py:288-340). */
const BATCH_TASK = /^--- ([✓✗⚠]) TASK \d+\/\d+(?:: ([\s\S]*?))?  \(status=(\w+)(?:, api_calls=\d+)?(?:, (\d+(?:\.\d+)?)s)?(, TRUNCATED[^)\n]*)?\) ---$/gm
/** A single background agent (`_format_async_delegation`, tools/process_registry_notifications.py:361-399). */
const SINGLE = /^\[ASYNC DELEGATION COMPLETE — [^\]\n]*\]\n/
const SINGLE_GOAL = /^Original goal: ([\s\S]*?)\n(?:Context you provided: |Toolsets: |Role: )/m
const SINGLE_STATUS = /^Status: (\w+)(?: {3}API calls: \d+)? {3}Duration: (\d+(?:\.\d+)?|\?)s( \[TRUNCATED)?.*\n--- RESULT ---\n/m

const TASK_NUMBER = /TASK (\d+)\/(\d+)/

/** A task header's place in the whole delegate_task call: its number, and how many tasks the call held. */
const placeOf = (header: RegExpMatchArray) => {
  const [, number, of] = TASK_NUMBER.exec(header[0])!
  return { number: Number(number), of: Number(of) }
}

/** A result is the agent's own Markdown, so a task header quoted in a fenced block is not one of Hermes's. */
function fencedRanges(text: string): readonly (readonly [number, number])[] {
  const ranges: [number, number][] = []
  let opened: number | null = null
  let at = 0
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (opened === null) opened = at
      else {
        ranges.push([opened, at + line.length])
        opened = null
      }
    }
    at += line.length + 1
  }
  return opened === null ? ranges : [...ranges, [opened, text.length]]
}

/** The tasks of a report Hermes wrote, in its order. Empty when the body is not in a form Hermes writes. */
export function reportTasks({ body }: Report): readonly ReportTask[] {
  const text = body.replace(TRAILER, '')
  if (SINGLE.test(text)) {
    const status = SINGLE_STATUS.exec(text)
    if (status === null) return []
    return [{
      goal: SINGLE_GOAL.exec(text)?.[1]?.trim() ?? '',
      outcome: outcomeOf(status[1]!, status[3] !== undefined),
      seconds: status[2] === '?' ? null : secondsOf(status[2]),
      result: resultOf(text.slice(status.index + status[0].length))
    }]
  }
  const fences = fencedRanges(text)
  const found = [...text.matchAll(BATCH_TASK)].filter(header => !fences.some(([from, to]) => header.index >= from && header.index < to))
  const headers = found.filter((header, at) => {
    const place = placeOf(header)
    return place.of === placeOf(found[0]!).of && (at === 0 || place.number > placeOf(found[at - 1]!).number)
  })
  return headers.map((header, index) => ({
    goal: header[2]?.trim() ?? '',
    outcome: outcomeOf(header[3]!, header[1] === '⚠' || header[5] !== undefined),
    seconds: secondsOf(header[4]),
    result: resultOf(text.slice(header.index + header[0].length, headers[index + 1]?.index ?? text.length))
  }))
}

/** The fold that holds a bot's message, closed until pressed. */
export const messageFold = (turnKey: string) => `${turnKey} message`
/** The fold that holds one agent's result in a report. */
export const taskFold = (turnKey: string, index: number) => `${turnKey} task ${index}`
/** The fold the answer to a bot's message closes into once the turn is done. null: the answer shows as usual, as while it streams. */
export const replyFold = (turn: TurnView): string | null => (turn.from?.kind === 'bot' && turn.end.kind === 'done' ? `${turn.key} reply` : null)
