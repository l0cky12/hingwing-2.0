import type { BotId } from './bots'
import type { RequestId } from './session'

/** Who drives a bot's screen. `you`: this Highwing took control. `someone`: a person in another window or app did. */
export type Control = 'agent' | 'you' | 'someone'

/**
 * What stands between a screen that is off and one that runs, as `display.status` says it. `start`: nothing but the ask.
 * `install`: the machine lacks the screen's programs, and Hermes can install them with `command`. `packages`: it lacks them
 * and Hermes found no package manager. `host`: Hermes shows a screen only on Linux. `blocked`: Hermes will not start it
 * now, and `why` is its own reason, such as too little free memory.
 */
export type ScreenSetup =
  | { readonly needs: 'start' }
  | { readonly needs: 'install'; readonly command: string }
  | { readonly needs: 'packages' }
  | { readonly needs: 'host' }
  | { readonly needs: 'blocked'; readonly why: string }

/**
 * How an install of a screen's programs failed, by the code `display.install.done` carries (tui_gateway/contracts/display.py:204-205).
 * `no-password`: Hermes got no sudo password. `no-sudo`: the machine has no sudo. `error`: the package manager ended with `code`.
 * `missing`: it ended well and the programs are still not there.
 */
export type InstallFailure = { readonly why: 'no-password' | 'no-sudo' | 'missing' } | { readonly why: 'error'; readonly code: number }

/**
 * A bot's screen, as the window draws it. `asking`: Hermes has not answered yet. `unavailable`: this Hermes can't show
 * its screen. `off`: no screen runs, `setup` is what one needs, and `failed` is how the last install ended when it failed, with its
 * last lines in `log`. `starting`: Hermes was asked to start it. `installing`: Hermes installs its programs, and `log` holds the
 * package manager's latest lines. `on`: it runs. `thumbnail` is its latest frame as a JPEG data URL, null before the first and
 * while a person has control, since the frame may show what they type.
 */
export type Screen =
  | { readonly state: 'asking' }
  | { readonly state: 'unavailable' }
  | { readonly state: 'off'; readonly setup: ScreenSetup; readonly failed: InstallFailure | null; readonly log: readonly string[] }
  | { readonly state: 'starting' }
  | { readonly state: 'installing'; readonly log: readonly string[] }
  | { readonly state: 'on'; readonly control: Control; readonly thumbnail: string | null }

/** The screen of the open chat's bot. `bot` null: the profile the connection itself uses. */
export interface ScreenView { readonly bot: BotId | null; readonly screen: Screen }

/** The tools whose start means the bot is using its screen: `computer_use`, and the browser tools, whose Chromium opens on that screen. Hermes's own app raises the screen for the same names. */
const SCREEN_TOOL_PREFIXES = ['computer_use', 'browser_'] as const

export const usesScreen = (tool: string): boolean => SCREEN_TOOL_PREFIXES.some(prefix => tool.startsWith(prefix))

/**
 * The newest live start of a screen tool in a chat of the open chat's bot. `count` goes up for each, so a window that reads it
 * again can tell a new start from the one it already saw. `bot` is the bot that started it, which the window checks against the
 * bot of the `screen` topic it holds, because the two topics reach a window separately. null: the profile the connection itself uses.
 */
export interface ScreenUse { readonly bot: BotId | null; readonly count: number }

export const NO_SCREEN_USE: ScreenUse = { bot: null, count: 0 }

/** Hermes's takeover lease. `viewerHash` names the person who holds it, so the holder can tell it is them. A higher `epoch` is newer. */
export interface Lease { readonly holder: 'agent' | 'human'; readonly viewerHash: string | null; readonly epoch: number }

/** What Hermes says of a profile's screen. `key` is the profile's home, the name its events give it. */
export interface ScreenFacts { readonly key: string; readonly running: boolean; readonly setup: ScreenSetup; readonly lease: Lease }

/**
 * Hermes waits for the sudo password of the machine it runs on, to install a screen's programs there. It asks the connection
 * that started the install, whatever chat is open. `command`: what the password lets it run, or null when Hermes names none.
 */
export interface ScreenAsk { readonly requestId: RequestId; readonly command: string | null }

/** Where the profile's config is read and saved (hermes_cli/web_routers/config_env.py). */
export const AUTO_START_PATH = '/api/config'

/**
 * `bot_desktop.auto_start` of the config `GET /api/config` answers: whether Hermes starts the screen by itself the first time a tool
 * needs a display its machine lacks (hermes_cli/config_defaults.py `bot_desktop`, tools/bot_desktop/runtime.py `_should_auto_start`).
 * null: the reply holds no such setting, as a Hermes without the screen holds none.
 */
export function parseAutoStart(body: unknown): boolean | null {
  const screen = typeof body === 'object' && body !== null && 'bot_desktop' in body ? body.bot_desktop : null
  const on = typeof screen === 'object' && screen !== null && 'auto_start' in screen ? screen.auto_start : null
  return typeof on === 'boolean' ? on : null
}

/** The partial config a PUT sends: Hermes merges dicts, so the screen's other settings stay as they are. */
export const autoStartPatch = (on: boolean) => ({ bot_desktop: { auto_start: on } })

/** A reply can be overtaken by an event about a newer lease, so the lease with the higher epoch wins, and a tie keeps the newest word. */
export const newerLease = (held: Lease | null, next: Lease): Lease => (held !== null && held.epoch > next.epoch ? held : next)

/** `mine`: the hashes of the viewer ids Hermes minted for this Highwing. */
export const controlOf = (lease: Lease, mine: { has(hash: string): boolean }): Control =>
  lease.holder === 'agent' ? 'agent' : lease.viewerHash !== null && mine.has(lease.viewerHash) ? 'you' : 'someone'
