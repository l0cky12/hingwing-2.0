import { drawnQuestions } from './asks'
import { leafText, parseMarkdown, proseLeaves } from './prose'
import { messageFold, replyFold, taskFold } from './injected'
import type { Phrase, StepView, ThreadView, TurnView } from './thread-view'

export type FieldPart =
  | 'request' | 'title' | 'heading' | 'command' | 'why' | 'name' | 'waits' | 'progress' | 'error' | 'words' | 'text' | 'detail' | 'end'
  | `block ${number}` | `path ${number}` | `line ${number} ${number}` | `body ${number}` | `label ${number}`
  | `question ${number}` | `answer ${number}` | `target ${number}` | `detail ${number}` | `instructions ${number}`

export const fieldId = (key: string, part: FieldPart) => `${key} ${part}`

export interface FindMatch {
  readonly field: string
  /** UTF-16 offsets into that field's text. */
  readonly start: number
  readonly end: number
  readonly opens: readonly string[]
}

interface Field { readonly id: string; readonly text: string; readonly opens: readonly string[] }

const joined = (words: Phrase) => words.map(piece => piece.v).join('')

/** Card key -> the id of the locked question the window is changing on that card. */
export type Changing = ReadonlyMap<string, string>

const NOTHING_CHANGING: Changing = new Map()

/** A message drawn beside the turns, outside `ThreadView`: one handed to another bot, or an answered side question. */
export interface BesideRow {
  readonly key: string
  /** What the user sent, as drawn. null: the row draws no words of the user's. */
  readonly asked: string | null
  readonly reply: { readonly kind: 'markdown'; readonly markdown: string } | { readonly kind: 'error'; readonly words: string } | null
}

/** Rows drawn beside the turns, in drawn order: before every turn, after a turn by its key, and after the last turn. */
export interface Beside {
  readonly first: readonly BesideRow[]
  readonly after: ReadonlyMap<string, readonly BesideRow[]>
  readonly last: readonly BesideRow[]
}

const NOTHING_BESIDE: Beside = { first: [], after: new Map(), last: [] }

function fields(view: ThreadView, changing: Changing, beside: Beside): Field[] {
  const out: Field[] = []
  /** The fold the turn's prose sits in, such as the answer to a bot's message. */
  let folded: readonly string[] = []
  const add = (key: string, part: FieldPart, text: string, opens: readonly string[] = []) => out.push({ id: fieldId(key, part), text, opens })
  const proseFields = (key: string, markdown: string, opens: readonly string[] = []) =>
    proseLeaves(parseMarkdown(markdown)).forEach((leaf, index) => add(key, `block ${index}`, leafText(leaf), opens))
  const besideFields = (rows: readonly BesideRow[] = []) => {
    for (const { key, asked, reply } of rows) {
      if (asked !== null) add(key, 'request', asked)
      if (reply?.kind === 'markdown') proseFields(key, reply.markdown)
      if (reply?.kind === 'error') add(key, 'error', reply.words)
    }
  }

  const stepFields = (step: StepView, group: string | null) => {
    add(step.key, 'title', joined(step.title), group === null ? [] : [group])
    const opens = group === null ? [step.key] : [step.key, group]
    step.record?.sections.forEach((section, index) => {
      if (section.kind === 'changes') {
        add(step.key, `path ${index}`, section.path, opens)
        section.lines.forEach((line, at) => add(step.key, `line ${index} ${at}`, line.text, opens))
      } else if ('text' in section.body) {
        add(step.key, `body ${index}`, section.body.text, opens)
      }
    })
  }

  besideFields(beside.first)
  const requestFields = (turn: TurnView, request: string) => {
    const { from } = turn
    if (from === undefined) add(turn.key, 'request', request)
    else if (from.kind === 'bot') add(turn.key, 'request', from.message, [messageFold(turn.key)])
    else {
      add(turn.key, 'title', from.title)
      from.tasks.forEach(({ goal, result }, index) => {
        add(turn.key, `label ${index}`, goal)
        if (result !== null) proseFields(taskFold(turn.key, index), result, [taskFold(turn.key, index)])
      })
    }
  }

  for (const turn of view.turns) {
    if (turn.request !== null) requestFields(turn, turn.request)
    const reply = replyFold(turn)
    folded = reply === null ? [] : [reply]
    for (const node of turn.nodes) {
      switch (node.kind) {
        case 'prose':
          proseFields(node.key, node.markdown, folded)
          break
        case 'step':
          stepFields(node.step, null)
          break
        case 'group':
          add(node.key, 'title', joined(node.title))
          for (const step of node.steps) stepFields(step, node.key)
          break
        case 'prompt': {
          const { card } = node
          if (card.state === 'answered') {
            add(node.key, 'words', card.words)
            if (card.command !== null) add(node.key, 'command', card.command)
          } else if (card.state === 'expired') {
            add(node.key, 'heading', card.heading)
            if (card.command !== null) add(node.key, 'command', card.command)
            add(node.key, 'words', card.words)
          } else {
            add(node.key, 'heading', card.heading)
            if (card.command !== null) add(node.key, 'command', card.command)
            if (card.why !== null) add(node.key, 'why', card.why)
            if (card.error !== null) add(node.key, 'error', card.error)
          }
          break
        }
        case 'notice':
          add(node.key, 'text', node.text)
          if (node.detail !== null) add(node.key, 'detail', node.detail, [node.key])
          break
        case 'status':
        case 'steer':
          add(node.key, 'text', node.text)
          break
        case 'moa':
          add(node.key, 'title', node.title)
          if (node.meta !== null) add(node.key, 'words', node.meta)
          node.references.forEach(({ label, text }, index) => {
            add(node.key, `label ${index}`, label, [node.key])
            add(node.key, `body ${index}`, text, [node.key])
          })
          break
        case 'closed':
          add(node.key, 'words', node.words)
          break
        case 'reasoning':
          add(node.key, 'text', node.text, [node.key])
          break
        case 'helper': {
          const { helper } = node
          add(node.key, 'title', helper.goal)
          for (const step of helper.steps) add(step.key, 'title', step.kind === 'step' ? joined(step.title) : step.goal, [node.key])
          if (helper.summary !== null) add(node.key, 'detail', helper.summary, [node.key])
          break
        }
        case 'plan':
          for (const entry of node.plan.entries) add(entry.key, 'text', entry.text, [node.key])
          break
      }
    }
    folded = []
    const { end } = turn
    if (end.kind === 'paused' || end.kind === 'failed' || end.kind === 'stopped' || end.kind === 'lost') add(turn.key, 'end', end.words)
    besideFields(beside.after.get(turn.key))
  }
  besideFields(beside.last)
  for (const card of view.asks) {
    add(card.key, 'heading', card.heading)
    switch (card.kind) {
      case 'secret':
        if (card.command !== null) add(card.key, 'command', card.command)
        if (card.why !== null) add(card.key, 'why', card.why)
        if (card.name !== null) add(card.key, 'name', card.name)
        break
      case 'questions': {
        if (card.progress !== null) add(card.key, 'progress', card.progress)
        const { locked, open } = drawnQuestions(card, changing.get(card.key) ?? null)
        for (const { question, index, words } of locked) {
          add(card.key, `question ${index}`, question.text)
          add(card.key, `answer ${index}`, words)
        }
        if (open !== null) add(card.key, `question ${open.index}`, open.question.text)
        break
      }
      case 'connect':
        card.targets.forEach((target, index) => {
          add(card.key, `target ${index}`, target.heading)
          if (target.detail !== null) add(card.key, `detail ${index}`, target.detail)
          if (target.instructions !== null) add(card.key, `instructions ${index}`, target.instructions)
        })
        break
    }
    if (card.waits !== null) add(card.key, 'waits', card.waits)
    if (card.error !== null) add(card.key, 'error', card.error)
  }
  for (const message of view.pending) {
    add(message.key, 'text', message.text)
    if (message.status === 'failed') add(message.key, 'detail', message.detail)
  }
  return out
}

const escaped = (query: string) => query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function findInThread(view: ThreadView, query: string, changing = NOTHING_CHANGING, beside = NOTHING_BESIDE): readonly FindMatch[] {
  if (query === '') return []
  const pattern = new RegExp(escaped(query), 'giu')
  return fields(view, changing, beside).flatMap(field =>
    Array.from(field.text.matchAll(pattern), match => ({ field: field.id, start: match.index, end: match.index + match[0].length, opens: field.opens })))
}
