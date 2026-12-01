import { useEffect, useRef } from 'react'
import { useTopic } from '../store'
import { useRoom } from '../beside/room'
import { usePanelTabs } from '../panel/tabs'
import { followScreen } from './computer-model'

/**
 * Opens the screen view when the bot starts using its screen, if the user turned that on. Main counts only live starts, so the
 * count a window first reads is old news and opens nothing, as does a count that fell because the connection changed.
 */
export function ScreenFollower(): null {
  const use = useTopic('screenUse')
  const on = useTopic('followScreen') ?? false
  const { holds, tab } = useRoom()
  const panelUp = usePanelTabs(tab).shown !== null
  const held = holds === 'preview' || (holds === 'panel' && panelUp)
  const view = useTopic('screen')
  const heard = useRef<number | null>(null)
  useEffect(() => {
    if (use === undefined) return
    if (heard.current !== null && use.count > heard.current) followScreen({ on, held, bot: use.bot, view, now: Date.now() })
    heard.current = use.count
  }, [use, on, held, view])
  return null
}
