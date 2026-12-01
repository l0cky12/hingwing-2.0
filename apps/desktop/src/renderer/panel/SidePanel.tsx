import { useEffect, type KeyboardEvent, type RefObject } from 'react'
import { holdBeside, leaveBeside, roomNow, showTab, useRoom } from '../beside/room'
import { isShortcut, titled, useChord } from '../keys'
import { inFront, modalOpen } from '../shortcuts'
import { usePanelTabs, type PanelChat, type PanelTab } from './tabs'

const close = () => leaveBeside('panel')
const PANEL_ID = 'side-panel'
const tabIdOf = (tab: PanelTab) => `side-tab-${tab.id}`

/** Where an arrow key, Home or End moves the selected tab, as a tablist does. */
const STEPS: { readonly [key: string]: (at: number, count: number) => number } = {
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  ArrowRight: (at, count) => (at + 1) % count,
  Home: () => 0,
  End: (_at, count) => count - 1
}

interface SidePanelProps { readonly chat: PanelChat; readonly tabs: readonly PanelTab[]; readonly shown: PanelTab }

/** The side panel: a strip of the tabs that apply to the open chat, and the shown tab's view. */
export function SidePanel({ chat, tabs, shown }: SidePanelProps) {
  const onKeyDown = (event: KeyboardEvent) => {
    const step = STEPS[event.key]
    if (step === undefined) return
    event.preventDefault()
    const next = tabs[step(tabs.indexOf(shown), tabs.length)]
    if (next === undefined) return
    showTab(next.id)
    document.getElementById(tabIdOf(next))?.focus()
  }
  return (
    <section className="preview" role="region" aria-label="Side panel">
      <header className="preview-head">
        <button type="button" className="preview-back" onClick={close}>Back to chat</button>
        <div className="side-tabs" role="tablist" aria-label="Side panel" onKeyDown={onKeyDown}>
          {tabs.map(tab => (
            <button
              key={tab.id} type="button" role="tab" id={tabIdOf(tab)} aria-selected={tab === shown} aria-controls={PANEL_ID}
              tabIndex={tab === shown ? 0 : -1} onClick={() => showTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <button type="button" className="preview-close" aria-label="Close side panel" title="Close side panel" onClick={close}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
      </header>
      <div className="side-body" role="tabpanel" id={PANEL_ID} aria-labelledby={tabIdOf(shown)}>
        <shown.View key={`${shown.id}:${chat.sessionId ?? ''}`} chat={chat} />
      </div>
    </section>
  )
}

const toggle = () => holdBeside(roomNow().holds === 'panel' ? null : 'panel')

function useSidePanelKey(bar: RefObject<HTMLElement | null>, applies: boolean) {
  useEffect(() => {
    if (!applies) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !isShortcut(event, 'sidePanel') || modalOpen()) return
      // Under 900 px the room covers the chat, bar included, and the key still hides the panel or moves the room to it.
      if (!inFront(bar.current) && !inFront(document.querySelector('.beside'))) return
      event.preventDefault()
      if (!event.repeat) toggle()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [bar, applies])
}

/** The top bar's button that shows the side panel, or hides it when it is up. A chat no tab applies to has none. */
export function SidePanelButton({ bar }: { readonly bar: RefObject<HTMLElement | null> }) {
  const room = useRoom()
  const { tabs } = usePanelTabs(room.tab)
  const keys = useChord('sidePanel')
  const applies = tabs.length > 0
  useSidePanelKey(bar, applies)
  if (!applies) return null
  return (
    <button type="button" className="pop-out side-panel-open" aria-label="Side panel" aria-pressed={room.holds === 'panel'} aria-keyshortcuts={keys?.aria} title={titled('Side panel', keys)} onClick={toggle}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M14.5 4.5v15" /></svg>
    </button>
  )
}
