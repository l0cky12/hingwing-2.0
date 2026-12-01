import { shownChat, type BotId, type SessionId } from '@highwing/hermes/domain'
import { useMemo, type ComponentType } from 'react'
import { useTopic } from '../store'

/** The open chat, as a tab of the side panel sees it. `cwd`: its working folder, null for none. */
export interface PanelChat { readonly bot: BotId | null; readonly sessionId: SessionId | null; readonly cwd: string | null }

/** One tab of the side panel. Each is a file of its own under `tabs/` that exports it as `tab`, and nothing else lists it. */
export interface PanelTab {
  /** Remembered as the tab used last in the window, so it never changes. */
  readonly id: string
  readonly label: string
  /** Its place in the strip, lowest first. */
  readonly order: number
  /** Whether it shows for this chat. A chat no tab applies to has no Side panel button. */
  readonly applies: (chat: PanelChat) => boolean
  readonly View: ComponentType<{ readonly chat: PanelChat }>
}

/** Every tab, in strip order. */
export const TABS: readonly PanelTab[] = Object.values(import.meta.glob<PanelTab>('./tabs/*.tsx', { eager: true, import: 'tab' }))
  .toSorted((a, b) => a.order - b.order)

/** The open chat, or null while a group chat or nothing is open. */
export function usePanelChat(): PanelChat | null {
  const shown = shownChat(useTopic('open'))
  const open = shown !== null
  const bot = shown?.bot ?? null
  const sessionId = shown?.sessionId ?? null
  const cwd = useTopic(sessionId === null ? null : `session:${sessionId}`)?.cwd ?? null
  return useMemo(() => (open ? { bot, sessionId, cwd } : null), [open, bot, sessionId, cwd])
}

/** The tabs that apply to the open chat, and the one the panel shows: the tab used last when it applies, else the first. */
export function usePanelTabs(last: string | null) {
  const chat = usePanelChat()
  const tabs = useMemo(() => (chat === null ? [] : TABS.filter(tab => tab.applies(chat))), [chat])
  return { chat, tabs, shown: tabs.find(tab => tab.id === last) ?? tabs[0] ?? null }
}
