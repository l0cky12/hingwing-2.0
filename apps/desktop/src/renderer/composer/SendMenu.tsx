import type { BusyMode } from '@highwing/hermes/domain'
import { useId } from 'react'
import { oppositeOf, type Plan } from './busy'
import type { Chord } from '../shortcuts'
import { usePopover } from './popover'

const CHOICES = [
  { mode: 'queue', label: 'Queue after this turn', plan: 'submit' },
  { mode: 'steer', label: 'Steer: read after this step', plan: 'steer' },
  { mode: 'interrupt', label: 'Interrupt: stop this step', plan: 'redirect' }
] as const satisfies readonly { mode: BusyMode; label: string; plan: Plan }[]

interface SendMenuProps {
  /** What a plain Send does in this chat, which the menu marks. */
  readonly chat: BusyMode
  /** The chord that sends this message the other way from the chat's mode, which the menu shows by that choice. Null with no send shortcut. */
  readonly opposite: Chord | null
  readonly disabled: boolean
  /** How this message would go if sent as `mode`. A choice that would not go as it says is off. */
  readonly planAs: (mode: BusyMode) => Plan
  readonly onPick: (mode: BusyMode) => void
  /** Whether the focus is inside the menu, so the composer can take it back if the menu goes. */
  readonly onFocusIn: (held: boolean) => void
}

/** Sends one message as a queue, a steer or an interrupt while Hermes works, and leaves the chat's own mode as it is. */
export function SendMenu({ chat, opposite, disabled, planAs, onPick, onFocusIn }: SendMenuProps) {
  const { shown, setOpen, anchor, button } = usePopover(!disabled)
  const popId = useId()
  const markId = useId()
  const offered = CHOICES.map(choice => ({ ...choice, on: planAs(choice.mode) === choice.plan }))
  const other = oppositeOf(chat)
  const first = (offered.find(choice => choice.mode === chat && choice.on) ?? offered.find(choice => choice.on))?.mode
  const pick = (mode: BusyMode) => {
    setOpen(false)
    onPick(mode)
  }
  return (
    <div className="send-menu" ref={anchor} onFocus={() => onFocusIn(true)} onBlur={() => onFocusIn(false)}>
      <button
        ref={button} type="button" className="send-more" aria-label="Send options" disabled={disabled}
        aria-haspopup="dialog" aria-expanded={shown} aria-controls={shown ? popId : undefined} onClick={() => setOpen(!shown)}
      >
        <svg aria-hidden="true" viewBox="0 0 10 10" width="10" height="10"><path d="M2 3.5 5 6.5l3-3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {shown && (
        <div className="pop" id={popId} role="dialog" aria-label="Send this message">
          <span id={markId} hidden>This chat's setting</span>
          {offered.map(({ mode, label, on }) => (
            <button
              key={mode} type="button" className="choice" disabled={!on} autoFocus={mode === first}
              aria-describedby={mode === chat ? markId : undefined} aria-keyshortcuts={mode === other ? opposite?.aria : undefined} onClick={() => pick(mode)}
            >
              <span>{label}</span>
              {mode === other && opposite !== null && <kbd aria-hidden="true">{opposite.shown}</kbd>}
              {mode === chat && <span className="mark" aria-hidden="true">✓</span>}
            </button>
          ))}
          {offered.some(choice => !choice.on) && <p>This message can only wait its turn now.</p>}
        </div>
      )}
    </div>
  )
}
