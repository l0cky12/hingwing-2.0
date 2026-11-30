import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { isShortcut, titled, useChord } from '../keys'
import { inFront, modalOpen } from '../shortcuts'
import { run, useTopic } from '../store'
import { ICON } from '../chrome/icons'
import type { ChatList, Mode } from '../../ipc-contract'

const PanelIcon = () => <svg {...ICON}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" /></svg>

const setList = (list: ChatList) => void run({ do: 'setChatList', list })

/** True only in chat mode, which is the only mode that has a chat list to hide. */
export function useChatListHidden(mode: Mode): boolean {
  const list = useTopic('chatList')
  return mode === 'chats' && list === 'hidden'
}

/** The column is drawn, so pressing the key shows or hides something. It is not under 680 px or beside a page, where the layout leaves it out. */
const listDrawn = () => document.querySelector('.chats')?.checkVisibility() === true

const lost = (element: Element | null) => element === null || element === document.body || element.closest('[inert]') !== null

/**
 * Ctrl+B in chat mode, and the focus after the list hides or shows by any means. A click on a button that then leaves the page and a
 * key pressed with focus in the list both drop focus, so focus goes to the button that takes the other part. A key pressed with focus
 * elsewhere keeps it, except that showing the list moves it to the open chat's row.
 */
export function useChatListKey(mode: Mode, hidden: boolean, root: RefObject<HTMLElement | null>) {
  const first = useRef(true)
  useEffect(() => {
    if (mode !== 'chats') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isShortcut(event, 'compactSidebar') || event.defaultPrevented || event.isComposing || modalOpen() || !inFront(root.current) || !listDrawn()) return
      event.preventDefault()
      if (!event.repeat) setList(hidden ? 'shown' : 'hidden')
    }
    globalThis.addEventListener('keydown', onKeyDown)
    return () => globalThis.removeEventListener('keydown', onKeyDown)
  }, [mode, hidden, root])
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const element = root.current
    if (element === null || mode !== 'chats') return
    const { activeElement } = document
    const target = hidden
      ? lost(activeElement) && element.querySelector<HTMLElement>('[data-show-chat-list]')
      : element.querySelector<HTMLElement>(lost(activeElement) ? '[data-hide-chat-list]' : '.chat-row[aria-current]')
    if (target) target.focus()
  }, [hidden])
}

export function HideChatListButton() {
  const keys = useChord('compactSidebar')
  return (
    <button type="button" className="list-toggle" data-hide-chat-list aria-label="Hide chat list" title={titled('Hide chat list', keys)} aria-keyshortcuts={keys?.aria} onClick={() => setList('hidden')}>
      <PanelIcon />
    </button>
  )
}

export function ShowChatListButton() {
  const keys = useChord('compactSidebar')
  const list = useTopic('chatList')
  const mode = useTopic('mode')
  if (mode !== 'chats' || list !== 'hidden') return null
  return (
    <button type="button" className="list-toggle" data-show-chat-list aria-label="Show chat list" title={titled('Show chat list', keys)} aria-keyshortcuts={keys?.aria} onClick={() => setList('shown')}>
      <PanelIcon />
    </button>
  )
}
