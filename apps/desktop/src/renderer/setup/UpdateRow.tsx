import { useId } from 'react'
import { Switch } from '../chrome/Switch'
import { run, useTopic } from '../store'
import { updateWords } from './update-view'

/** Whether Highwing looks for a newer release, the version running, what the last look found, and a button to look now. */
export function UpdateRow() {
  const id = useId()
  const status = useTopic('update')
  const check = status?.check
  const on = check !== undefined && check.state !== 'off'
  return (
    <div className="row">
      <div className="text">
        <p className="label" id={id}>Check for updates</p>
        <p className="desc" id={`${id}-desc`}>
          Highwing asks GitHub at launch and every few hours whether a newer version is out. It never installs anything itself.
        </p>
        <p className="desc update-result" role="status">{status === undefined ? '' : `Running ${status.running}. ${updateWords(check)}`}</p>
      </div>
      <div className="control update-control">
        {on && <button type="button" className="btn" disabled={check.state === 'checking'} onClick={() => void run({ do: 'checkUpdate' })}>Check now</button>}
        <Switch aria-labelledby={id} aria-describedby={`${id}-desc`} checked={on} onChange={event => void run({ do: 'setUpdateCheck', updateCheck: event.target.checked })} />
      </div>
    </div>
  )
}
