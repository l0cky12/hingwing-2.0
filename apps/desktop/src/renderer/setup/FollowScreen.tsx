import { useId } from 'react'
import { Switch } from '../chrome/Switch'
import { run, useTopic } from '../store'

/** Whether Highwing opens the screen view when the bot starts using its screen. It belongs to this computer, so each window reads the same answer. */
export function FollowScreen() {
  const id = useId()
  const on = useTopic('followScreen') ?? false
  return (
    <div className="card rows">
      <div className="row">
        <div className="text">
          <p className="label" id={id}>Open the screen when the bot starts using it</p>
          <p className="desc" id={`${id}-desc`}>
            The view opens beside the chat when the bot of the open chat starts using its screen or a browser, at most once every 30 seconds. It stays shut for 30 seconds after you close it, and it never covers a preview. Off, you open it with Bot screen.
          </p>
        </div>
        <div className="control">
          <Switch aria-labelledby={id} aria-describedby={`${id}-desc`} checked={on} onChange={event => void run({ do: 'setFollowScreen', followScreen: event.target.checked })} />
        </div>
      </div>
    </div>
  )
}
