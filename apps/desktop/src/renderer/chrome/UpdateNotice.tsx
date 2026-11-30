import { useState } from 'react'
import { Markdown } from '../chat/text'
import { noticeOf } from '../setup/update-view'
import { useTopic } from '../store'

/** Under the top bar when a newer release is out. Putting it away holds for that version only, so a newer one shows again. */
export function UpdateNotice() {
  const check = useTopic('update')?.check
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const release = noticeOf(check, dismissed)
  if (release === null) return null
  return (
    <div className="update-notice" role="status" aria-label="Update">
      <div className="update-line">
        <p>
          <strong>Highwing {release.version} is available.</strong> Run <code>sudo pacman -Syu</code> to install it, then restart Highwing.
        </p>
        <div className="update-actions">
          {release.notes.trim() !== '' && <button type="button" aria-expanded={reading} onClick={() => setReading(open => !open)}>{reading ? 'Hide what changed' : 'What changed'}</button>}
          <a href={release.url} target="_blank" rel="noreferrer">Release page</a>
          <button type="button" onClick={() => setDismissed(release.version)}>Dismiss</button>
        </div>
      </div>
      {reading && <div className="update-notes prose"><Markdown source={release.notes} caret={false} nodeKey="update-notes" /></div>}
    </div>
  )
}
