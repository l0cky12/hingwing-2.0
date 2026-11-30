import type { BotId, Command, Control, InstallFailure, Screen, ScreenSetup, ScreenView } from '@highwing/hermes/domain'
import { useSyncExternalStore } from 'react'

/** Who has the screen, as the view's header says it. */
export const CONTROL_WORDS: { readonly [C in Control]: string } = { agent: 'Hermes has control', you: 'You have control', someone: 'Someone else has control' }

/** What the card in the chat says under the picture. */
export const CARD_WORDS: { readonly [C in Control]: string } = { agent: 'Hermes is using its screen', you: 'You have control', someone: 'Someone else has control' }

/** The view's one button: take the screen from whoever has it, or give it back to Hermes. */
export const pressOf = (control: Control): { readonly label: string; readonly take: boolean } =>
  control === 'you' ? { label: 'Hand back', take: false } : { label: 'Take control', take: true }

/** What fills the view while Highwing waits: for Hermes's first word of the screen, for it to start, or for an install to end. */
export const WAIT_WORDS: { readonly [S in Exclude<Screen['state'], 'on' | 'off'>]: string } = {
  asking: "Checking Hermes's screen",
  unavailable: "This Hermes can't show its screen.",
  starting: 'Starting the screen',
  installing: "Installing the screen's programs"
}

type ScreenPress = Extract<Command, { do: 'startScreen' | 'installScreen' }>['do']

/** A stopped screen in the view: what it says, what it adds under that, and the one thing it offers. `command` is shown as Hermes would run it. */
export interface StoppedWords {
  readonly words: string
  readonly detail: string
  readonly command: string | null
  readonly press: { readonly label: string; readonly do: ScreenPress } | null
}

const MISSING = "The machine Hermes runs on is missing the programs its screen needs."

export function stoppedWords(setup: ScreenSetup): StoppedWords {
  switch (setup.needs) {
    case 'start': return {
      words: "Hermes's screen is off.",
      detail: 'A bot needs it to take screenshots, click and type. It runs on the machine Hermes runs on.',
      command: null,
      press: { label: 'Start screen', do: 'startScreen' }
    }
    case 'install': return {
      words: MISSING,
      detail: "Hermes can install them with this command. It asks for that machine's sudo password if it needs one.",
      command: setup.command,
      press: { label: 'Install', do: 'installScreen' }
    }
    case 'packages': return { words: MISSING, detail: 'Hermes found no package manager it can use there. Install TigerVNC and Xfce on that machine yourself.', command: null, press: null }
    case 'host': return { words: "This Hermes can't run a screen.", detail: 'Its screen runs only where Hermes runs on Linux.', command: null, press: null }
    case 'blocked': return { words: "Hermes can't start its screen right now.", detail: setup.why, command: null, press: null }
  }
}

/** How the last install failed, in words. Hermes shows the command above them, so each says what to do with it. */
export function failedWords(failed: InstallFailure): string {
  switch (failed.why) {
    case 'no-password': return 'Hermes got no password, so it stopped the install. You can run the command yourself on that machine.'
    case 'no-sudo': return "That machine has no sudo, so Hermes can't install there. Run the command on it as root, without the sudo."
    case 'missing': return 'The install finished, but the programs are still missing.'
    case 'error': return `The install failed with code ${failed.code}. Its last lines are below.`
  }
}

/**
 * What a `computer_use` step that found no display says, and the one thing it offers. `start` starts the screen from the step.
 * `open` opens the view, which holds what a screen that cannot simply start needs.
 */
export interface StepFix { readonly words: string; readonly press: { readonly label: string; readonly act: 'start' | 'open' } | null }

const NO_DISPLAY = 'The machine Hermes runs on has no display, so the bot had no screen to use.'

export function stepFixOf(screen: Screen | undefined): StepFix {
  switch (screen?.state) {
    case 'on': return { words: `${NO_DISPLAY} The screen is running now, so ask again.`, press: null }
    case 'starting': return { words: `${NO_DISPLAY} Highwing is starting one.`, press: null }
    case 'off': return screen.setup.needs === 'start'
      ? { words: `${NO_DISPLAY} Start one, then ask again.`, press: { label: 'Start screen', act: 'start' } }
      : { words: NO_DISPLAY, press: { label: 'Set up the screen', act: 'open' } }
    case 'installing': return { words: NO_DISPLAY, press: { label: 'Set up the screen', act: 'open' } }
    default: return { words: NO_DISPLAY, press: null }
  }
}

/** Why a live view closed, by the close code of its socket (hermes_cli/web_routers/display.py). 4000: a person took control, so the view watches again. */
export function closedWords(code: number): { readonly words: string; readonly again: boolean } {
  if (code === 4000) return { words: 'Someone else took control.', again: true }
  if (code === 4001) return { words: 'The screen stopped.', again: false }
  if (code === 1000 || code === 1001) return { words: 'The live view closed.', again: false }
  return { words: "Highwing couldn't reach the screen.", again: false }
}

let shown = false
const listeners = new Set<() => void>()

/** Whether the view is open beside the chat. It stays open across chats and shows each one's screen. */
export function showComputer(next: boolean) {
  if (next === shown) return
  shown = next
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const useComputerShown = (): boolean => useSyncExternalStore(subscribe, () => shown)

/** How long the view stays shut after the bot opened it or the user closed it, as Hermes's own app waits (screen-autoraise.ts). */
export const FOLLOW_COOLDOWN_MS = 30_000

/** When the view last opened because the bot began to use its screen, and when the user last closed it. null: never. */
export interface Follow { readonly raisedAt: number | null; readonly closedAt: number | null }

export const NEVER_FOLLOWED: Follow = { raisedAt: null, closedAt: null }

/** What the window knows when a screen tool starts. `held`: another pane has the column. `bot`: who started it. `view`: the `screen` topic as the window holds it. */
export interface FollowMoment { readonly on: boolean; readonly shown: boolean; readonly held: boolean; readonly bot: BotId | null; readonly view: ScreenView | null | undefined; readonly now: number; readonly follow: Follow }

const quiet = (since: number | null, now: number) => since === null || now - since >= FOLLOW_COOLDOWN_MS

/** A close the user made holds for one cooldown, so a bot that goes on clicking does not reopen what they shut. */
export function followsScreen({ on, shown, held, bot, view, now, follow }: FollowMoment): boolean {
  if (!on || shown || held) return false
  if (!view || view.bot !== bot || view.screen.state === 'asking' || view.screen.state === 'unavailable') return false
  return quiet(follow.closedAt, now) && quiet(follow.raisedAt, now)
}

let followed: Follow = NEVER_FOLLOWED

/** The user closed the view. The bot's next screen tool within a cooldown does not reopen it. */
export function closeComputer(now = Date.now()) {
  followed = { ...followed, closedAt: now }
  showComputer(false)
}

/** A screen tool started: opens the view when `followsScreen` says to. Answers whether it opened. */
export function followScreen(moment: Omit<FollowMoment, 'shown' | 'follow'>): boolean {
  if (!followsScreen({ ...moment, shown, follow: followed })) return false
  followed = { ...followed, raisedAt: moment.now }
  showComputer(true)
  return true
}

export function forgetFollow() {
  followed = NEVER_FOLLOWED
  showComputer(false)
}
