import { useEffect, useRef, useState, type ElementType, type KeyboardEvent } from 'react'
import type { Binding, ShortcutId } from '../../ipc-contract'
import { KeyCaps } from '../chrome/ShortcutSheet'
import { MAC, useKeyBindings } from '../keys'
import { clashes, rebound, recordPress, refusal, withBinding } from '../rebind'
import { chordOf, rowOf, SECTIONS, WHEN, type Shortcut } from '../shortcuts'
import { run } from '../store'
import type { RowId } from './settings-view'

/** One shortcut records at a time. `conflict`: the keys `next` would take already belong to `others`, and the page asks first. */
type Recording =
  | { readonly at: 'idle' }
  | { readonly at: 'listening'; readonly id: ShortcutId; readonly problem: string | null }
  | { readonly at: 'conflict'; readonly id: ShortcutId; readonly next: Binding | 'default'; readonly others: readonly ShortcutId[] }

const IDLE: Recording = { at: 'idle' }

/** A chord held past its recording repeats, and a key without Ctrl, Alt or ⌘ is never a shortcut. The repeats would reach the window and set off the shortcut just bound, or the one it clashes with. */
const swallowRepeat = (event: KeyboardEvent) => {
  if (!event.repeat || !(event.ctrlKey || event.altKey || event.metaKey)) return false
  event.preventDefault()
  event.stopPropagation()
  return true
}

const andJoined = (words: readonly string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

interface KeysPageProps {
  readonly ids: string
  readonly Heading: ElementType
  readonly off: (row: RowId) => boolean
}

/** Each shortcut, grouped by section. Its keys are a button: pressed, it records the next chord as the shortcut's new keys. */
export function KeysPage({ ids, Heading, off }: KeysPageProps) {
  const { bindings, table } = useKeyBindings()
  const [recording, setRecording] = useState<Recording>(IDLE)
  const replace = useRef<HTMLButtonElement>(null)
  const conflicted = recording.at === 'conflict' ? recording.id : null
  useEffect(() => {
    if (conflicted !== null) replace.current?.focus()
  }, [conflicted])
  // A refused reset listens for other keys, and its Reset button is gone, so the row's keys take focus.
  const listening = recording.at === 'listening' ? recording.id : null
  useEffect(() => {
    if (listening !== null) document.querySelector<HTMLButtonElement>(`button.rebind[data-shortcut="${listening}"]`)?.focus()
  }, [listening])

  // The row whose keys just recorded a chord that may still be held down, until its keys come up.
  const held = useRef<ShortcutId | null>(null)
  const keep = (id: ShortcutId, next: Binding | 'default', replacing: readonly ShortcutId[]) => {
    setRecording(IDLE)
    void run({ do: 'setKeyBindings', keyBindings: rebound(bindings, id, next, replacing, MAC) })
  }
  const offer = (id: ShortcutId, next: Binding | 'default') => {
    const candidate = withBinding(id, next, MAC)
    const refused = refusal(id, candidate, table, MAC)
    if (refused !== undefined) return setRecording({ at: 'listening', id, problem: refused })
    const others = clashes(id, candidate, table, MAC)
    if (others.length === 0) keep(id, next, [])
    else setRecording({ at: 'conflict', id, next, others })
  }
  // Every key goes to the recording, so no window shortcut fires and Escape leaves Settings open. Tab still moves on, which cancels.
  const listen = (id: ShortcutId) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (held.current === id && swallowRepeat(event)) return
    if (recording.at !== 'listening' || recording.id !== id || (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.nativeEvent.isComposing) return
    const pressed = recordPress(id, event.nativeEvent, table, MAC)
    if (pressed.kind === 'conflict' || pressed.kind === 'bind') held.current = id
    switch (pressed.kind) {
      case 'wait': return
      case 'cancel': return setRecording(IDLE)
      case 'reject': return setRecording({ at: 'listening', id, problem: pressed.reason })
      case 'conflict': return setRecording({ at: 'conflict', id, next: pressed.binding, others: pressed.others })
      case 'bind': return keep(id, pressed.binding, [])
    }
  }

  const control = (shortcut: Shortcut) => {
    const { id, label } = shortcut
    const listening = recording.at === 'listening' && recording.id === id
    const chord = chordOf(shortcut, MAC)
    return (
      <div className="control keys">
        <button
          type="button" className="rebind" data-shortcut={id} data-listening={listening || undefined}
          aria-label={listening ? `${label}. Press the new shortcut, or Escape to cancel.` : `${label}, ${chord?.shown ?? 'not set'}. Change`}
          onClick={() => { if (!listening) setRecording({ at: 'listening', id, problem: null }) }}
          onKeyDown={listen(id)} onKeyUp={event => { held.current = null; if (listening) event.preventDefault() }}
          onBlur={() => { held.current = null; if (listening) setRecording(IDLE) }}
        >
          {listening ? <>Press the new shortcut…<span className="hint">Esc to cancel</span></> : <KeyCaps row={shortcut} />}
        </button>
        {Object.hasOwn(bindings, id) && recording.at === 'idle' && <button type="button" className="btn" aria-label={`Reset ${label}`} onClick={() => offer(id, 'default')}>Reset</button>}
      </div>
    )
  }
  const note = (id: ShortcutId) => {
    if (recording.at === 'idle' || recording.id !== id) return null
    if (recording.at === 'listening') return <p className="keys-note" role="status">{recording.problem}</p>
    const shown = chordOf(withBinding(id, recording.next, MAC), MAC)?.shown
    return (
      <div className="keys-note conflict" role="alert" onKeyDown={event => { if (swallowRepeat(event)) return; if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRecording(IDLE) } }}>
        <p>{shown} is already {andJoined(recording.others.map(other => rowOf(table, other).label))}.</p>
        <button ref={replace} type="button" className="btn" onClick={() => keep(id, recording.next, recording.others)}>Replace</button>
        <button type="button" className="btn" onClick={() => setRecording(IDLE)}>Cancel</button>
      </div>
    )
  }

  return (
    <>
      {SECTIONS.map((section, at) => {
        const rows = table.filter(shortcut => shortcut.section === section)
        return (
          <section key={section} className="card-section" hidden={rows.every(({ id }) => off(`key:${id}`))} aria-labelledby={`${ids}-keys-${at}`}>
            <Heading id={`${ids}-keys-${at}`}>{section}</Heading>
            <div className="card rows">
              {rows.map(shortcut => (
                <div key={shortcut.id} className="row rebindable" hidden={off(`key:${shortcut.id}`)}>
                  <div className="text"><p className="label">{shortcut.label}</p><p className="desc">{WHEN[shortcut.when]}</p></div>
                  {control(shortcut)}
                  {note(shortcut.id)}
                </div>
              ))}
            </div>
          </section>
        )
      })}
      <div className="keys-reset" hidden={table.every(({ id }) => off(`key:${id}`))}>
        <button type="button" className="btn" disabled={Object.keys(bindings).length === 0 || recording.at !== 'idle'} onClick={() => void run({ do: 'setKeyBindings', keyBindings: {} })}>Reset all shortcuts</button>
      </div>
    </>
  )
}
