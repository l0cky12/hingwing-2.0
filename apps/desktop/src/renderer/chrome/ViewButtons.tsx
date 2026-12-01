import { NO_ATTENTION, waitingIn } from '@highwing/hermes/domain'
import type { AsideView } from '../aside'
import { titled, useChord } from '../keys'
import { badgeOf, needsYouLabel } from '../needs-you/needs-you-view'
import { useTopic } from '../store'
import { Icon } from './icons'

interface ViewButtonsProps {
  readonly shown: AsideView | null
  readonly onToggle: (view: AsideView) => void
}

export function ViewButtons({ shown, onToggle }: ViewButtonsProps) {
  const waiting = waitingIn(useTopic('attention') ?? NO_ATTENTION).length
  const badge = badgeOf(waiting)
  const needsYou = useChord('needsYou')
  const tasks = useChord('tasks')
  return (
    <div className="view-buttons">
      <button type="button" className="view-button" aria-label={needsYouLabel(waiting)} title={titled('Needs you', needsYou)} aria-keyshortcuts={needsYou?.aria} aria-pressed={shown === 'needs-you'} onClick={() => onToggle('needs-you')}>
        <Icon name="needsYou" />
        <span className="view-button-name" aria-hidden="true">Needs you</span>
        {badge !== null && <span className="view-button-badge" aria-hidden="true">{badge}</span>}
      </button>
      <button type="button" className="view-button" aria-label="Tasks" title={titled('Tasks', tasks)} aria-keyshortcuts={tasks?.aria} aria-pressed={shown === 'tasks'} onClick={() => onToggle('tasks')}>
        <Icon name="tasks" />
        <span className="view-button-name" aria-hidden="true">Tasks</span>
      </button>
    </div>
  )
}
