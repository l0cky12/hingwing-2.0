import type { Feed } from '@highwing/hermes'
import { botsIn, type BotId } from '@highwing/hermes/domain'
import type { IpcMain, IpcMainEvent } from 'electron'
import { CHANNEL, quickEntryEventOf, type QuickEntry, type QuickEntryShown, type ShortcutHold } from '../ipc-contract'
import { feed, type ConnectionOwner } from './connection'
import type { Notifier } from './notify'
import type { PreferenceStore } from './preferences'

/** The switch a second launch passes to open the box in the running instance, so a desktop with no shortcut API can bind it to a key. */
export const QUICK_FLAG = '--quick'
export const asksQuickEntry = (argv: readonly string[]): boolean => argv.includes(QUICK_FLAG)

export interface QuickWindow {
  readonly webContents: { readonly id: number }
  isDestroyed(): boolean
  show(): void
  focus(): void
  hide(): void
  close(): void
  once(event: 'closed', listener: () => void): unknown
}

/** Electron's `globalShortcut`. `register` throws on a chord it cannot parse. */
export interface GlobalKeys {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
}

export interface QuickEntryDeps {
  readonly store: Pick<PreferenceStore<QuickEntry>, 'get' | 'subscribe' | 'set'>
  readonly keys: GlobalKeys
  /** What a person binds to a key where Highwing holds no shortcut. */
  readonly command: string
  /** Makes, shows and loads the box. */
  build(): QuickWindow
  /** A task the box sent started a chat from this draft. */
  sent(bot: BotId, draftId: string): void
}

export interface QuickEntryOwner extends Feed<QuickEntryShown> {
  set(next: QuickEntry): void
  /** Shows the box over every other app. false: quick entry is off, so nothing opened. */
  open(): boolean
  /** Takes the box's events on `ipc`, from the box alone. */
  serve(ipc: Pick<IpcMain, 'on' | 'removeListener'>): () => void
  /** Closes the box and lets go of the shortcut. */
  close(): void
}

function tryRegister(keys: GlobalKeys, accelerator: string, run: () => void): boolean {
  try {
    return keys.register(accelerator, run)
  } catch {
    return false
  }
}

/**
 * The quick entry box and its shortcut. The box is made the first time it opens and hidden, not closed, by Escape or a send, so the
 * next open shows it at once with what was typed still there.
 */
export function quickEntry({ store, keys, command, build, sent }: QuickEntryDeps): QuickEntryOwner {
  let window: QuickWindow | null = null
  let held: string | null = null
  let asked: string | null = null
  const hold = feed<ShortcutHold>('none')
  const shownNow = (): QuickEntryShown => ({ ...store.get(), hold: hold.get(), command })

  const open = () => {
    if (!store.get().on) return false
    if (window === null || window.isDestroyed()) {
      const made = build()
      window = made
      made.once('closed', () => {
        if (window === made) window = null
      })
    } else {
      window.show()
      window.focus()
    }
    return true
  }
  const hide = () => {
    if (window !== null && !window.isDestroyed()) window.hide()
  }

  const apply = ({ on, shortcut }: QuickEntry) => {
    if (!on) hide()
    const wanted = on ? shortcut : null
    if (wanted === asked && hold.get() !== 'refused') return
    asked = wanted
    if (held !== null) keys.unregister(held)
    held = wanted !== null && tryRegister(keys, wanted, () => void open()) ? wanted : null
    hold.set(wanted === null ? 'none' : held === null ? 'refused' : 'held')
  }
  apply(store.get())
  const shown = feed(shownNow())
  const stopStore = store.subscribe(next => {
    apply(next)
    shown.set(shownNow())
  })
  const stopHold = hold.subscribe(() => shown.set(shownNow()))

  return {
    get: shown.get,
    subscribe: shown.subscribe,
    set: next => store.set(next),
    open,
    serve: ipc => {
      const listener = (event: IpcMainEvent, raw: unknown) => {
        if (window === null || window.isDestroyed() || event.sender.id !== window.webContents.id || event.senderFrame?.parent !== null) return
        const told = quickEntryEventOf(raw)
        if (told === null) return
        hide()
        if (told.do === 'sent') sent(told.bot, told.draftId)
      }
      ipc.on(CHANNEL.quickEntry, listener)
      return () => void ipc.removeListener(CHANNEL.quickEntry, listener)
    },
    close: () => {
      stopStore()
      stopHold()
      if (held !== null) keys.unregister(held)
      held = null
      if (window !== null && !window.isDestroyed()) window.close()
      window = null
    }
  }
}

export interface OfferDeps {
  readonly owner: Pick<ConnectionOwner, 'hermes' | 'run'>
  readonly notifier: Notifier
  /** Brings the main window forward. */
  raise(): void
}

/** Tells the person where the task went once the box has closed. A click opens that chat in the main window. */
export const offerChat = ({ owner, notifier, raise }: OfferDeps) => (bot: BotId, draftId: string): void => {
  const bots = owner.hermes?.bots.get()
  const name = bots?.state === 'listed' ? botsIn(bots.roster).find(listed => listed.id === bot)?.name ?? bot : bot
  notifier.show(
    { kind: 'quick', key: `quick:${draftId}`, opens: null, title: `Sent to ${name}`, body: 'Click to open the chat.', buttons: [] },
    {
      click: () => {
        raise()
        void owner.run({ do: 'open', ref: { kind: 'new', bot, draftId } })
      },
      press: () => {}
    }
  )
}

/** The Arch package puts `highwing` on the PATH. Windows has no such name, so the command names the installed program. */
export const quickCommand = (platform: NodeJS.Platform, execPath: string): string => (platform === 'win32' ? `"${execPath}" ${QUICK_FLAG}` : `highwing ${QUICK_FLAG}`)
