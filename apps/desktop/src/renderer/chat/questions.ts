import type { Answer, RequestReply } from '@highwing/hermes/domain'
import type { QuestionsCard, QuestionView } from '@highwing/thread'

/** What the open question holds. The box under the choices is always there, so `typed` is always a string. */
export interface Draft {
  readonly picks: readonly string[]
  readonly typed: string
}

export function draftOf(question: QuestionView): Draft {
  const answer = question.locked?.answer ?? []
  return { picks: answer.filter(pick => question.choices.includes(pick)), typed: answer.find(pick => !question.choices.includes(pick)) ?? '' }
}

export function picked(question: QuestionView, draft: Draft, choice: string, on: boolean): Draft {
  if (!question.multi) return { ...draft, picks: [choice] }
  return { ...draft, picks: on ? question.choices.filter(label => label === choice || draft.picks.includes(label)) : draft.picks.filter(label => label !== choice) }
}

/** On a single-choice question, typing clears the pick, so whichever was touched last is what Send uses. */
export function typedIn(question: QuestionView, draft: Draft, typed: string): Draft {
  return { picks: question.multi ? draft.picks : [], typed }
}

/** A single-choice question sends its pick alone, and a multi-choice one sends the typed line after the checked choices. */
export function answerOf(question: QuestionView, draft: Draft): Exclude<Answer, null> | null {
  const typed = draft.typed.trim()
  if (!question.multi && draft.picks.length > 0) return draft.picks
  const answer = [...draft.picks, ...(typed === '' ? [] : [typed])]
  return answer.length === 0 ? null : answer
}

export function sendWords(card: QuestionsCard, open: QuestionView): string {
  const last = card.questions.every(question => question.id === open.id || question.locked !== null)
  if (!last) return 'Next'
  return card.questions.length === 1 ? 'Send answer' : 'Send answers'
}

/** Locks an answer. A change ends only once Hermes has taken its lock, so a refused change stays open, with the refusal, to send again. */
export async function lockAnswer(send: (reply: RequestReply) => Promise<boolean>, question: string, answer: Answer, onChange: (question: null) => void): Promise<void> {
  if (await send({ kind: 'lock', question, answer })) onChange(null)
}
