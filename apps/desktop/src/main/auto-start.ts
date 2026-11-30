import type { CallHermes } from '@highwing/hermes'
import { AUTO_START_PATH, autoStartPatch, parseAutoStart, type BotId, type CommandOutcome, type Refusal } from '@highwing/hermes/domain'
import { asked, NO_ROUTE } from './permissions'

const refused = (kind: Refusal['kind'], message: string): CommandOutcome<never> => ({ ok: false, refusal: { kind, message } })
const UNSUPPORTED = refused('unsupported', "This Hermes can't start a screen by itself. Update Hermes, then try again.")
const UNREACHABLE = refused('offline', "Highwing couldn't reach Hermes to read this setting.")
const UNSURE = refused('offline', "Highwing couldn't tell whether Hermes saved that change.")
const NOT_SAVED = refused('rejected', "Hermes didn't save that change. An administrator may manage this setting.")

/** Whether the bot's Hermes starts its screen by itself when a tool needs one. `bot` null: the profile the connection's own ticket belongs to. */
export async function readAutoStart(call: CallHermes, bot: BotId | null, unreached = UNREACHABLE): Promise<CommandOutcome<boolean>> {
  const answer = await asked(call, { method: 'GET', path: AUTO_START_PATH, profile: bot })
  if (answer === 'unsupported') return UNSUPPORTED
  if (answer === null) return unreached
  if (NO_ROUTE.has(answer.status) || answer.status === 403) return UNSUPPORTED
  if (answer.status !== 200) return unreached
  const on = parseAutoStart(answer.body)
  return on === null ? UNSUPPORTED : { ok: true, value: on }
}

/**
 * Saves the setting and reads it back, so the answer is what Hermes holds: a managed install drops a save without an error.
 * A save that got no answer, or whose read after it failed, may have landed, so it is not reported as changing nothing.
 */
export async function setAutoStart(call: CallHermes, bot: BotId | null, on: boolean): Promise<CommandOutcome<boolean>> {
  const saved = await asked(call, { method: 'PUT', path: AUTO_START_PATH, profile: bot, json: { config: autoStartPatch(on) } })
  if (saved === 'unsupported') return UNSUPPORTED
  if (saved === null) return UNSURE
  if (NO_ROUTE.has(saved.status)) return UNSUPPORTED
  if (saved.status !== 200) return NOT_SAVED
  const after = await readAutoStart(call, bot, UNSURE)
  if (!after.ok) return after
  return after.value === on ? after : NOT_SAVED
}
