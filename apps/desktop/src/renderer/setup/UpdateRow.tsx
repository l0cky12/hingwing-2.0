import { useId } from 'react'
import { Switch } from '../chrome/Switch'
import { run, useTopic } from '../store'
import { updateWords, WAY_WORDS } from './update-view'

export function UpdateRow() {
  const id = useId()
  const status = useTopic('update')
  const check = status?.check
  const on = check !== undefined && check.state !== 'off'
  return (
    <div className="row">
      <div className="text">
        <p className="label" id={id}>Check for updates</p>
        <p className="desc" id={`${id}-desc`}>{WAY_WORDS[status?.way ?? 'pacman']}</p>
        <p className="desc" role="status">{status === undefined ? '' : `Running ${status.running}. ${updateWords(check, status.way)}`}</p>
      </div>
      <div className="control">
        {check?.state === 'ready'
          ? <button type="button" className="btn" onClick={() => void run({ do: 'installUpdate' })}>Restart to update</button>
          : on && <button type="button" className="btn" disabled={check.state === 'checking'} onClick={() => void run({ do: 'checkUpdate' })}>Check now</button>}
        <Switch aria-labelledby={id} aria-describedby={`${id}-desc`} checked={on} onChange={event => void run({ do: 'setUpdateCheck', updateCheck: event.target.checked })} />
      </div>
    </div>
  )
}
