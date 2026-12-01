import { useId, useState, type KeyboardEvent } from 'react'
import type { QuickEntry, QuickEntryShown } from '../../ipc-contract'
import { Switch } from '../chrome/Switch'
import { MAC } from '../keys'
import { run, useTopic } from '../store'
import { recordQuickKeys, shownKeys } from './quick-keys'
import type { RowId } from './settings-view'

const set = (quickEntry: QuickEntry) => void run({ do: 'setQuickEntry', quickEntry })

/** Whether the desktop took the shortcut, in words. */
export function holdWords({ shortcut, hold }: QuickEntryShown, mac: boolean): string {
  if (shortcut === null) return 'No shortcut is set.'
  const keys = shownKeys(shortcut, mac)
  return hold === 'held'
    ? `Press ${keys} in any app to open it.`
    : `The desktop didn’t let Highwing use ${keys}. Another app may hold it, or this desktop doesn’t let apps set shortcuts.`
}

/** Quick entry's switch, its shortcut, and the command a person can bind to a key where the desktop takes no shortcut from an app. */
export function QuickEntryRows({ off }: { readonly off: (row: RowId) => boolean }) {
  const ids = useId()
  const shown = useTopic('quickEntry')
  const [recording, setRecording] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (shown === undefined) return null
  const { on, shortcut } = shown
  const stop = () => {
    setRecording(false)
    setProblem(null)
  }
  const record = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Tab') return stop()
    event.preventDefault()
    if (event.repeat) return
    const recorded = recordQuickKeys(event, MAC)
    if (recorded.kind === 'wait') return
    if (recorded.kind === 'reject') return setProblem(recorded.reason)
    if (recorded.kind === 'take') set({ on, shortcut: recorded.accelerator })
    stop()
  }
  return (
    <>
      <div className="row" hidden={off('quick-entry')}>
        <div className="text">
          <p className="label" id={`${ids}-on`}>Quick entry</p>
          <p className="desc" id={`${ids}-on-desc`}>A small box over any app that sends a task to a bot in a new chat. Escape closes it and keeps what you typed.</p>
        </div>
        <div className="control">
          <Switch aria-labelledby={`${ids}-on`} aria-describedby={`${ids}-on-desc`} checked={on} onChange={event => set({ on: event.target.checked, shortcut })} />
        </div>
      </div>
      <div className="row wrapped" hidden={off('quick-shortcut') || !on}>
        <div className="text">
          <p className="label" id={`${ids}-keys`}>Quick entry shortcut</p>
          <p className="desc" id={`${ids}-keys-desc`}>{holdWords(shown, MAC)} You can also bind this command to a key in your desktop’s settings: <code>{shown.command}</code></p>
          {problem !== null && <p className="desc" role="status">{problem}</p>}
        </div>
        <div className="control keys">
          {recording
            ? (
              <button type="button" className="rebind" data-listening autoFocus aria-describedby={`${ids}-keys-desc`} onKeyDown={record} onBlur={stop}>
                Press the new shortcut…<span className="hint">Esc to cancel</span>
              </button>
            )
            : <button type="button" className="btn" aria-describedby={`${ids}-keys-desc`} onClick={() => setRecording(true)}>{shortcut === null ? 'Set shortcut' : `Change ${shownKeys(shortcut, MAC)}`}</button>}
          {shortcut !== null && !recording && <button type="button" className="btn" onClick={() => set({ on, shortcut: null })}>Remove</button>}
        </div>
      </div>
    </>
  )
}
