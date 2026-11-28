/**
 * The fixture's profile REST routes (hermes_cli/web_routers/profiles.py:760-762, :906-924): the list the app finds the delete
 * route by, and the delete. Both read and change the rows the gateway's `profiles.list` answers, so a deleted bot leaves the roster.
 */
import { PROFILES_PATH } from '../domain/bots'
import { systemClock, type HermesAsk, type HttpAnswer } from '../wire/link'

/**
 * `settled`: a delete answers `ok`. `pending`: it answers `ok` with `settlement_pending` and the retry command, as Hermes does when the folder is
 * gone and the bot's identity is not cleared. `ms`: how long a delete runs before Hermes answers it, as while it stops the bot's gateway.
 */
export interface DeleteBots { readonly answer: 'settled' | 'pending'; readonly ms: number }

/** The gateway's live profile rows. `home`: the name of the default profile, which Hermes never deletes. */
export interface ProfileRegistry {
  rows(): readonly Readonly<Record<string, unknown>>[]
  home(): string
  remove(name: string): void
}

/** A Hermes without the routes: its catch-all GET answers the list (hermes_cli/web_server_dashboard.py `serve_spa`), and no route takes a DELETE. */
const NO_LIST: HttpAnswer = { status: 404, body: { detail: 'No such API endpoint' } }
const NO_DELETE: HttpAnswer = { status: 405, body: { detail: 'Method Not Allowed' } }

function nameIn(path: string): string | null {
  try {
    return decodeURIComponent(path.slice(PROFILES_PATH.length + 1)).trim().toLowerCase()
  } catch {
    return null
  }
}

/** null: another path, for the other routes to answer. */
export async function profileRestCall({ method, path }: HermesAsk, deletes: DeleteBots | undefined, registry: ProfileRegistry | undefined): Promise<HttpAnswer | null> {
  if (path !== PROFILES_PATH && !path.startsWith(`${PROFILES_PATH}/`)) return null
  const served = deletes === undefined || registry === undefined ? null : { deletes, registry }
  if (path === PROFILES_PATH) {
    if (method !== 'GET') return NO_DELETE
    return served === null ? NO_LIST : { status: 200, body: { profiles: served.registry.rows().map(({ name, path: home, is_default }) => ({ name, path: home, is_default })) } }
  }
  if (method !== 'DELETE' || served === null) return method === 'GET' ? NO_LIST : NO_DELETE
  const name = nameIn(path)
  const row = name === null ? undefined : served.registry.rows().find(held => held.name === name)
  // hermes_cli/profiles.py:1699-1704, :338-340.
  if (name === served.registry.home()) return { status: 400, body: { detail: 'Cannot delete the default profile (~/.hermes).\nTo remove everything, use: hermes uninstall' } }
  if (name === null || row === undefined) return { status: 404, body: { detail: `No profile named '${name ?? ''}'. See your profiles with: hermes profile list` } }
  await new Promise<void>(resolve => systemClock.setTimeout(resolve, served.deletes.ms))
  served.registry.remove(name)
  const done = { ok: true, path: row.path ?? null }
  return { status: 200, body: served.deletes.answer === 'pending' ? { ...done, identity_settled: false, settlement_pending: true, retry_command: `hermes profile purge-identity ${name}` } : done }
}
