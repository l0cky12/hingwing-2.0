import type { SessionId } from '@highwing/hermes/domain'
import { fieldId, type DiffStat, type RecordSection, type StepView } from '@highwing/thread'
import { useContext } from 'react'
import { ScreenFix } from '../computer/Computer'
import { CopyButton } from './Copy'
import { baseName, FilePath } from './FilePath'
import { ImageSessionContext, ThreadImage } from './Image'
import { PhraseText } from './text'

export const cx = (...names: readonly (string | false | null)[]) => names.filter(Boolean).join(' ')

export function Stat({ stat }: { readonly stat: DiffStat | null }) {
  if (stat === null || (stat.added === 0 && stat.removed === 0)) return null
  return (
    <span className="stat">
      {stat.added > 0 && <span className="plus">+{stat.added}</span>}
      {stat.added > 0 && stat.removed > 0 && ' '}
      {stat.removed > 0 && <span className="minus">−{stat.removed}</span>}
    </span>
  )
}

interface SectionProps {
  readonly section: RecordSection
  readonly stepKey: string
  readonly index: number
  readonly open: boolean
}

const COPY_NAME = { output: 'Copy output', result: 'Copy result', input: 'Copy input' } as const

function Section({ section, stepKey, index, open }: SectionProps) {
  const label = section.label === null ? null : <h4>{section.label}</h4>
  const copy = open && section.copy !== null
    ? <CopyButton text={section.copy} name={section.kind === 'changes' ? `Copy changes to ${section.path}` : COPY_NAME[section.kind]} />
    : null
  if (section.kind === 'changes') {
    return (
      <section>
        {label}
        {copy}
        <FilePath path={section.path} findId={fieldId(stepKey, `path ${index}`)} />
        <pre className="diff">
          {section.lines.map((line, at) => (
            <span key={at} className={`ln ${line.t}`} data-find={fieldId(stepKey, `line ${index} ${at}`)}>{line.text}</span>
          ))}
        </pre>
      </section>
    )
  }
  const { body } = section
  return (
    <section>
      {label}
      {copy}
      {'empty' in body
        ? <p className="empty">{body.empty}</p>
        : <pre data-find={fieldId(stepKey, `body ${index}`)}>{body.text}{body.more > 0 && `\n… ${body.more} more characters`}</pre>}
    </section>
  )
}

interface StepProps {
  readonly step: StepView
  readonly live: boolean
  readonly elapsed: string | null
  readonly open: boolean
  readonly onToggle: (key: string) => void
}

export const Elapsed = ({ elapsed }: { readonly elapsed: string | null }) =>
  elapsed === null ? null : <span className="elapsed"><span className="sr">, </span>{elapsed}</span>

function StepImage({ path, sessionId }: { readonly path: string; readonly sessionId: SessionId | null }) {
  return (
    <div className="step-image">
      <ThreadImage request={sessionId === null ? null : { kind: 'tool', sessionId, path }} alt={baseName(path)} />
    </div>
  )
}

export function Step({ step, live, elapsed, open, onToggle }: StepProps) {
  const sessionId = useContext(ImageSessionContext)
  const image = step.image === null ? null : <StepImage path={step.image} sessionId={sessionId} />
  const fix = step.fix === 'screen' ? <ScreenFix /> : null
  const title = <span className="title" data-find={fieldId(step.key, 'title')}><PhraseText words={step.title} /></span>
  const detail = step.detail === null ? null : <span className="step-detail" data-find={fieldId(step.key, 'detail')}>{step.detail}</span>
  const meta = <span className="meta"><Stat stat={step.stat} />{step.duration !== null && <span className="dur">{step.duration}</span>}</span>
  const end = live ? { 'data-end': 'live' } : {}
  if (step.record === null) {
    return <div className={cx('step', step.state, live && 'live')} {...end}><div className="head">{title}<Elapsed elapsed={elapsed} />{meta}</div>{detail}{image}{fix}</div>
  }
  const [only] = step.record.sections
  const bare = step.record.sections.length === 1 && only !== undefined && only.kind !== 'changes' && 'empty' in only.body
  return (
    <div className={cx('step', step.state, open && 'open', live && 'live')} {...end}>
      <button className="head" aria-expanded={open} onClick={() => onToggle(step.key)}>
        {title}<Elapsed elapsed={elapsed} /><span className="chev" aria-hidden="true" />{meta}
      </button>
      {detail}
      {open && step.record.command !== null && <CopyButton text={step.record.command} name="Copy command" />}
      {image}
      {fix}
      <div className={cx('record', bare && 'bare')}>
        {step.record.tool !== null && <p className="step-tool"><code data-find={fieldId(step.key, 'name')}>{step.record.tool}</code></p>}
        {step.record.sections.map((section, index) => <Section key={index} section={section} stepKey={step.key} index={index} open={open} />)}
      </div>
    </div>
  )
}
