import { shownChat, type BusyMode } from '@highwing/hermes/domain'
import { useId } from 'react'
import { oppositeOf } from '../composer/busy'
import { useOppositeChord } from '../keys'
import { run, useTopic } from '../store'
import { RowText } from './AppearanceRows'
import type { RowId } from './settings-view'

const MODES: readonly { readonly value: BusyMode; readonly label: string }[] = [
  { value: 'queue', label: 'Queue' },
  { value: 'steer', label: 'Steer' },
  { value: 'interrupt', label: 'Interrupt' }
]

/** What the composer takes a chat to do while Hermes hasn't said, and what Reset sets. */
const DEFAULT: BusyMode = 'queue'

const DOES: { readonly [M in BusyMode]: string } = {
  queue: 'A message you send while the bot works waits for its turn to end.',
  steer: 'A message you send while the bot works is read after its current step.',
  interrupt: 'A message you send while the bot works stops its current step to be read.'
}

const LABEL = 'Follow-up behavior'

/** The open chat's busy mode, the same one `/busy` sets. Hermes keeps it for that chat alone. */
export function FollowUpRow({ off }: { readonly off: (row: RowId) => boolean }) {
  const id = useId()
  const sessionId = shownChat(useTopic('open'))?.sessionId ?? null
  const session = useTopic(sessionId === null ? null : `session:${sessionId}`)
  const opposite = useOppositeChord(useTopic('sendKey') ?? 'enter')
  if (sessionId === null) {
    return (
      <div className="row" hidden={off('follow-up')}>
        <RowText id={id} label={LABEL} desc="Open a chat to choose what it does with a message you send while its bot works." reset={null} />
      </div>
    )
  }
  const busy = session?.tuning.busy ?? DEFAULT
  const live = session?.sync.state === 'live'
  const set = (to: BusyMode) => void run({ do: 'tune', sessionId, set: 'busy', to })
  const instead = oppositeOf(busy) === 'steer' ? 'steer with' : 'queue'
  const desc = `${DOES[busy]}${opposite === null ? '' : ` Press ${opposite.shown} to ${instead} one message instead.`} Changes the open chat only.`
  return (
    <div className="row" hidden={off('follow-up')}>
      <RowText id={id} label={LABEL} desc={desc} reset={live && busy !== DEFAULT ? () => set(DEFAULT) : null} />
      <div className="control">
        <select
          aria-labelledby={id} aria-describedby={`${id}-desc`} value={busy} disabled={!live}
          onChange={event => set(MODES.find(mode => mode.value === event.target.value)!.value)}
        >
          {MODES.map(mode => <option key={mode.value} value={mode.value}>{mode.label}</option>)}
        </select>
      </div>
    </div>
  )
}
