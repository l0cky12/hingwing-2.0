import { isRemovable, type BotId, type CatalogPlugin, type Plugin, type PluginUpdated, type ScanFinding, type UpdateAllowance } from '@highwing/hermes/domain'
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { run } from '../store'
import { afterChange, blockedWords, consentWords, installedKind, pluginFacts, pluginNotes, removedWords, removeWords, scanLine, updatedWords } from './plugins-view'

/** What an installed plugin's card holds for the user to read or answer. Nothing here is a plugin Hermes changed: each is a question or a refusal. */
export type Change =
  | { readonly at: 'asking-remove' }
  | { readonly at: 'consent'; readonly gains: readonly string[] }
  | { readonly at: 'blocked'; readonly verdict: 'caution' | 'dangerous'; readonly findings: readonly ScanFinding[]; readonly words: string }
  | { readonly at: 'refused'; readonly words: string }

type Doing = { readonly key: string; readonly at: 'updating' | 'removing' } | null
type Said = { readonly ok: boolean; readonly words: string }

interface ChangeDeps {
  readonly bot: BotId | null
  readonly open: { readonly current: boolean }
  /** The plugins as Hermes lists them after the change. */
  readonly listed: (plugins: readonly Plugin[]) => void
  readonly restart: (key: string) => void
  readonly said: (said: Said) => void
}

/** Updating and removing the plugins the tab shows. One runs at a time, and a Hermes that answers either as unknown loses its button, with the reason kept once. */
export function usePluginChanges({ bot, open, listed, restart, said }: ChangeDeps) {
  const [changes, setChanges] = useState<ReadonlyMap<string, Change>>(new Map())
  const [doing, setDoing] = useState<Doing>(null)
  const [lacks, setLacks] = useState<{ readonly update: string | null; readonly remove: string | null }>({ update: null, remove: null })
  const running = useRef(false)

  useEffect(() => setChanges(new Map()), [bot])

  const put = (key: string, change: Change | null) => setChanges(before => {
    const next = new Map(before)
    if (change === null) next.delete(key)
    else next.set(key, change)
    return next
  })

  /** Every update and removal lists the plugins again, refused ones too, as an install does. */
  async function settle<T>(plugin: Plugin, at: 'updating' | 'removing', ask: () => Promise<T>) {
    if (running.current) return null
    running.current = true
    setDoing({ key: plugin.key, at })
    put(plugin.key, null)
    const outcome = await ask()
    const next = await run({ do: 'plugins', bot })
    running.current = false
    if (!open.current) return null
    if (next.ok) listed(next.value)
    setDoing(null)
    return { outcome, next }
  }

  const refuse = (plugin: Plugin, kind: 'update' | 'remove', refusal: { readonly kind: string; readonly message: string }) => {
    if (refusal.kind === 'unsupported') setLacks(before => ({ ...before, [kind]: refusal.message }))
    else put(plugin.key, { at: 'refused', words: refusal.message })
  }

  const update = async (plugin: Plugin, allow: UpdateAllowance | null) => {
    const settled = await settle(plugin, 'updating', () => run({ do: 'updatePlugin', bot, key: plugin.key, allow }))
    if (settled === null) return
    const { outcome, next } = settled
    if (!outcome.ok) return refuse(plugin, 'update', outcome.refusal)
    const done: PluginUpdated = outcome.value
    if (done.kind === 'consent') return put(plugin.key, { at: 'consent', gains: done.lines })
    if (done.kind === 'blocked') return put(plugin.key, { at: 'blocked', verdict: done.verdict, findings: done.findings, words: blockedWords(done.name, done.verdict) })
    if (done.kind === 'updated' && done.restartRequired) restart(plugin.key)
    said(afterChange(updatedWords(done), next))
  }

  const remove = async (plugin: Plugin) => {
    const settled = await settle(plugin, 'removing', () => run({ do: 'removePlugin', bot, key: plugin.key }))
    if (settled === null) return
    const { outcome, next } = settled
    if (!outcome.ok) return refuse(plugin, 'remove', outcome.refusal)
    said(afterChange(removedWords(outcome.value), next))
  }

  return {
    changes, doing, lacks, update, remove,
    askRemove: (plugin: Plugin) => put(plugin.key, { at: 'asking-remove' }),
    dismiss: (plugin: Plugin) => put(plugin.key, null)
  }
}

export type PluginChanges = ReturnType<typeof usePluginChanges>

interface CardProps {
  readonly plugin: Plugin
  readonly catalog: CatalogPlugin | undefined
  readonly tile: ReactNode
  readonly later: boolean
  readonly shown: boolean
  readonly onShow: () => void
  /** Another plugin action is running, so this card's must wait. */
  readonly held: boolean
  readonly changes: PluginChanges
  readonly browse: (url: string) => void
  readonly children: ReactNode
}

const TAKES_OWN_CLICK = 'button:not([data-plug-name]), input, a, label, .plug-details'

function Facts({ plugin, catalog, browse }: Pick<CardProps, 'plugin' | 'catalog' | 'browse'>) {
  const facts = pluginFacts(plugin, catalog)
  const nothing = facts.adds.length === 0 && facts.needsEnv.length === 0 && facts.knownIssues.length === 0
  return (
    <>
      {plugin.description !== '' && <p className="hub-detail" data-wrap>{plugin.description}</p>}
      {facts.adds.map(({ label, names }) => <p key={label} className="hub-detail" data-wrap><span className="plug-label">Adds {label.toLowerCase()}</span> <span className="plug-mono">{names.join(', ')}</span></p>)}
      {facts.needsEnv.length > 0 && <p className="hub-detail" data-wrap><span className="plug-label">Needs keys</span> <span className="plug-mono">{facts.needsEnv.join(', ')}</span></p>}
      {facts.knownIssues.length > 0 && (
        <div className="hub-detail" data-wrap>
          <span className="plug-label">Known issues</span>
          <ul className="plug-issues">{facts.knownIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>
        </div>
      )}
      {nothing && <p className="hub-detail" data-wrap>{facts.listedOnly ? "Hermes doesn't say more about this plugin, and it isn't in the plugin catalog." : 'The catalog lists nothing this plugin adds or needs.'}</p>}
      {(facts.docs !== '' || facts.source !== '') && (
        <div className="hub-actions plug-links">
          {facts.docs !== '' && <button type="button" aria-label={`Open ${plugin.name} documentation`} onClick={() => browse(facts.docs)}>Documentation</button>}
          {facts.source !== '' && <button type="button" aria-label={`Open ${plugin.name} source`} onClick={() => browse(facts.source)}>Source</button>}
        </div>
      )}
    </>
  )
}

function Question({ plugin, change, changes, held }: { readonly plugin: Plugin; readonly change: Change | undefined; readonly changes: PluginChanges; readonly held: boolean }) {
  if (change === undefined) return null
  if (change.at === 'refused') return <p className="hub-problem" role="alert">{change.words}</p>
  const cancel = <button type="button" aria-label={`Cancel for ${plugin.name}`} onClick={() => changes.dismiss(plugin)}>Cancel</button>
  if (change.at === 'asking-remove') {
    return (
      <div className="plug-ask">
        <p className="hub-ask">{removeWords(plugin)}</p>
        <div className="hub-actions">
          {cancel}
          <button type="button" aria-label={`Remove ${plugin.name} now`} disabled={held} onClick={() => void changes.remove(plugin)}>Remove</button>
        </div>
      </div>
    )
  }
  if (change.at === 'consent') {
    return (
      <div className="plug-ask">
        <p className="hub-problem" role="alert">{consentWords(plugin.name, change.gains)}</p>
        <div className="hub-actions">
          {cancel}
          <button type="button" aria-label={`Update ${plugin.name} anyway`} disabled={held} onClick={() => void changes.update(plugin, 'capabilities')}>Update anyway</button>
        </div>
      </div>
    )
  }
  return (
    <div className="plug-ask">
      <p className="hub-problem" role="alert">{change.words}</p>
      <ul className="plug-issues">{change.findings.map(finding => <li key={scanLine(finding)}>{scanLine(finding)}</li>)}</ul>
      <div className="hub-actions">
        {cancel}
        {change.verdict === 'caution' && <button type="button" aria-label={`Update ${plugin.name} anyway`} disabled={held} onClick={() => void changes.update(plugin, 'force')}>Update anyway</button>}
      </div>
    </div>
  )
}

/**
 * An Added plugin's card. A click anywhere on it, or Enter or Space on its name, opens its details: what it adds, the keys it needs, its known issues, and its
 * links, with Update and Remove. Hermes refuses to remove a bundled plugin, so that card offers no Remove.
 */
export function InstalledPluginCard({ plugin, catalog, tile, later, shown, onShow, held, changes, browse, children }: CardProps) {
  const details = useId()
  const change = changes.changes.get(plugin.key)
  const mine = changes.doing?.key === plugin.key ? changes.doing.at : null
  const notes = pluginNotes(plugin)
  const open = (event: MouseEvent) => {
    if ((event.target as Element).closest(TAKES_OWN_CLICK) !== null) return
    onShow()
  }
  const side = mine === 'updating' ? 'Updating…' : mine === 'removing' ? 'Removing…' : null
  return (
    <li className="hub-card plug-card" data-shown={shown || undefined} onClick={open}>
      <span className="hub-tile" aria-hidden="true">{tile}</span>
      <div className="hub-copy">
        <p className="hub-name">
          <button type="button" className="plug-name" data-plug-name aria-expanded={shown} aria-controls={details} aria-label={`${plugin.name} details`} onClick={onShow}>{plugin.name}</button>
          <span className="hub-kind">{installedKind(plugin)}</span>
        </p>
        {!shown && plugin.description !== '' && <p className="hub-detail" title={plugin.description}>{plugin.description}</p>}
        {notes.map(note => <p key={note} className="hub-later" data-note={note === 'Update available' ? 'update' : undefined}>{note}</p>)}
        {later && <p className="hub-later">Takes effect when Hermes restarts.</p>}
        <Question plugin={plugin} change={change} changes={changes} held={held} />
      </div>
      <div className="hub-side">
        {side !== null && <p className="hub-state" data-standing="connecting">{side}</p>}
        {children}
      </div>
      {shown && (
        <div className="plug-details" id={details}>
          <Facts plugin={plugin} catalog={catalog} browse={browse} />
          <div className="hub-actions">
            {changes.lacks.update === null && (
              <button type="button" aria-label={`Update ${plugin.name}`} disabled={held} onClick={() => void changes.update(plugin, null)}>Update</button>
            )}
            {changes.lacks.remove === null && isRemovable(plugin) && change?.at !== 'asking-remove' && (
              <button type="button" aria-label={`Remove ${plugin.name}`} disabled={held} onClick={() => changes.askRemove(plugin)}>Remove</button>
            )}
          </div>
        </div>
      )}
    </li>
  )
}
