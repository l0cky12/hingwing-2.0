import { fieldId, messageFold, replyFold, taskFold, type TaskView, type TurnFrom, type TurnView } from '@highwing/thread'
import { isOpen, type OpenState } from './open'
import { MessageActions } from './MessageActions'
import { cx } from './Step'
import { Markdown } from './text'

interface FoldProps {
  readonly open: OpenState
  readonly onToggle: (key: string, byDefault?: boolean) => void
}

type FromBot = Extract<TurnFrom, { readonly kind: 'bot' }>
type FromReport = Extract<TurnFrom, { readonly kind: 'report' }>

const idOf = (key: string) => `injected-${key.replace(/[^\w-]/g, '-')}`

/** What Copy takes from a request Hermes put into the chat: a bot's words without its signature, a report's goals with their results. */
export const copyOf = (from: TurnFrom) =>
  from.kind === 'bot' ? from.message : [from.title, ...from.tasks.map(({ goal, result }) => (result === null ? goal : `${goal}\n\n${result}`))].join('\n\n')

export const titleOf = (from: TurnFrom) => (from.kind === 'bot' ? `Message from ${from.name}` : from.title)

export function BotMessage({ turn, from, open, onToggle }: FoldProps & { readonly turn: TurnView; readonly from: FromBot }) {
  const key = messageFold(turn.key)
  const shown = isOpen(open, key, false)
  const body = idOf(key)
  return (
    <div className={cx('injected-fold', shown && 'open')}>
      <button type="button" className="injected-head" aria-expanded={shown} aria-controls={body} onClick={() => onToggle(key)}>
        <span className="injected-title">{titleOf(from)}</span><span className="chev" aria-hidden="true" />
      </button>
      <div className="injected-body" id={body} hidden={!shown}>
        <p data-find={fieldId(turn.key, 'request')}>{from.message}</p>
        <MessageActions acts={{ copy: { text: from.message, name: 'Copy message' } }} />
      </div>
    </div>
  )
}

export function RepliedTo({ turn, name, markdown, open, onToggle }: FoldProps & { readonly turn: TurnView; readonly name: string; readonly markdown: readonly { readonly key: string; readonly source: string }[] }) {
  const key = replyFold(turn)
  if (key === null) return null
  const shown = isOpen(open, key, false)
  const body = idOf(key)
  return (
    <div className={cx('injected-fold', 'injected-reply', shown && 'open')}>
      <button type="button" className="injected-head" aria-expanded={shown} aria-controls={body} onClick={() => onToggle(key)}>
        <span className="injected-title">Replied to {name}</span><span className="chev" aria-hidden="true" />
      </button>
      <div className="injected-body prose" id={body} hidden={!shown}>
        {markdown.map(({ key: nodeKey, source }) => <Markdown key={nodeKey} source={source} caret={false} nodeKey={nodeKey} />)}
      </div>
    </div>
  )
}

const MARKS = { completed: '✓', incomplete: '!', stopped: '■', failed: '✗' } as const
const OUTCOME_WORDS = { completed: 'Completed', incomplete: 'Incomplete', stopped: 'Stopped', failed: 'Failed' } as const

function Task({ turn, task, index, open, onToggle }: FoldProps & { readonly turn: TurnView; readonly task: TaskView; readonly index: number }) {
  const key = taskFold(turn.key, index)
  const shown = isOpen(open, key, false)
  const body = idOf(key)
  const head = (
    <>
      <span className={cx('injected-mark', task.outcome)} aria-hidden="true">{MARKS[task.outcome]}</span>
      <span className="sr">{OUTCOME_WORDS[task.outcome]}: </span>
      <span className="injected-goal" data-find={fieldId(turn.key, `label ${index}`)}>{task.goal === '' ? 'Background task' : task.goal}</span>
      {task.ran !== null && <span className="injected-ran">{task.ran}</span>}
    </>
  )
  if (task.result === null) return <li className="injected-task">{head}</li>
  return (
    <li className={cx('injected-task', shown && 'open')}>
      <button type="button" className="injected-head" aria-expanded={shown} aria-controls={body} onClick={() => onToggle(key)}>{head}<span className="chev" aria-hidden="true" /></button>
      <div className="injected-body prose" id={body} hidden={!shown}>
        <Markdown source={task.result} caret={false} nodeKey={key} />
      </div>
    </li>
  )
}

export function BackgroundReport({ turn, from, open, onToggle }: FoldProps & { readonly turn: TurnView; readonly from: FromReport }) {
  const keys = from.tasks.flatMap((task, index) => (task.result === null ? [] : [taskFold(turn.key, index)]))
  const all = keys.length > 1 && keys.every(key => isOpen(open, key, false))
  const toggleAll = () => keys.filter(key => isOpen(open, key, false) === all).forEach(key => onToggle(key))
  return (
    <div className="injected-report">
      <header>
        <h3 className="injected-system">System</h3>
        <p className="injected-report-title" data-find={fieldId(turn.key, 'title')}>{from.title}</p>
        {keys.length > 1 && <button type="button" className="injected-all" onClick={toggleAll}>{all ? 'Hide all' : 'Show all'}</button>}
      </header>
      {from.tasks.length > 0 && <ul>{from.tasks.map((task, index) => <Task key={index} turn={turn} task={task} index={index} open={open} onToggle={onToggle} />)}</ul>}
    </div>
  )
}
