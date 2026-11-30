import { useState } from 'react'
import { Markdown } from '../chat/text'
import { type Dismissed, noticeOf, type Noticed } from '../setup/update-view'
import { run, useTopic } from '../store'
import type { UpdateWay } from '../../ipc-contract'

function Words({ release, way }: { readonly release: Noticed; readonly way: UpdateWay }) {
  if (release.state === 'ready') return <><strong>Highwing {release.version} is ready.</strong> It installs the next time you quit Highwing.</>
  if (way === 'installer') return <><strong>Highwing {release.version} is available.</strong> Highwing is downloading it.</>
  return <><strong>Highwing {release.version} is available.</strong> Run <code>sudo pacman -Syu</code> to install it, then restart Highwing.</>
}

export function UpdateNotice() {
  const status = useTopic('update')
  const [dismissed, setDismissed] = useState<Dismissed | null>(null)
  const [reading, setReading] = useState(false)
  const release = noticeOf(status?.check, dismissed)
  if (status === undefined || release === null) return null
  return (
    <div className="update-notice" role="status" aria-label="Update">
      <div className="update-line">
        <p><Words release={release} way={status.way} /></p>
        <div className="update-actions">
          {release.state === 'ready' && <button type="button" onClick={() => void run({ do: 'installUpdate' })}>Restart to update</button>}
          {release.notes.trim() !== '' && <button type="button" aria-expanded={reading} onClick={() => setReading(open => !open)}>{reading ? 'Hide what changed' : 'What changed'}</button>}
          <a href={release.url} target="_blank" rel="noreferrer">Release page</a>
          <button type="button" onClick={() => setDismissed({ state: release.state, version: release.version })}>Dismiss</button>
        </div>
      </div>
      {reading && <div className="update-notes prose"><Markdown source={release.notes} caret={false} nodeKey="update-notes" /></div>}
    </div>
  )
}
