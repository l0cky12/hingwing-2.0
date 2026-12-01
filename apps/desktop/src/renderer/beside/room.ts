import { useSyncExternalStore } from 'react'
import type { Beside } from '../../ipc-contract'
import { run } from '../store'

/** The room beside the chat: what holds it, and the side panel's tab used last in this window. It stays across chats. */
export interface Room { readonly holds: Beside | null; readonly tab: string | null }

let room: Room = { holds: null, tab: null }
const listeners = new Set<() => void>()

function set(next: Room) {
  if (next.holds === room.holds && next.tab === room.tab) return
  room = next
  for (const listener of listeners) listener()
}

/** Gives the room to `next`, or back to the chat. A page that leaves the room closes in main, so it never waits hidden behind another. */
export function holdBeside(next: Beside | null) {
  if (room.holds === 'preview' && next !== 'preview') void run({ do: 'closePreview' })
  set({ ...room, holds: next })
}

/** Gives the room back to the chat, if `beside` holds it. */
export function leaveBeside(beside: Beside) {
  if (room.holds === beside) holdBeside(null)
}

/** Opens the side panel on `tab`, which it remembers as the tab used last. */
export function showTab(tab: string) {
  holdBeside('panel')
  set({ ...room, tab })
}

/** Main opened a page (an address), which takes the room, or closed it (null), which gives the room back when the page held it. */
export function pagePreviewed(address: string | null) {
  if (address !== null) set({ ...room, holds: 'preview' })
  else if (room.holds === 'preview') set({ ...room, holds: null })
}

export const roomNow = (): Room => room

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export const useRoom = (): Room => useSyncExternalStore(subscribe, roomNow)
