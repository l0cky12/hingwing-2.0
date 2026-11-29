import type { HermesRequest, RequestAsk, RequestId, RequestReply, Session } from '@highwing/hermes/domain'
import { drawnQuestions, threadView, type QuestionsCard } from '@highwing/thread'
import type { KeyboardEvent, ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendKey } from '../src/ipc-contract'

const topics = vi.hoisted(() => ({ values: {} as Record<string, unknown> }))

vi.mock('../src/renderer/store', () => ({
  useTopic: (topic: string | null) => (topic === null ? undefined : topics.values[topic])
}))

const { AnswerBox, AskCard } = await import('../src/renderer/chat/Asks')
const { MAC } = await import('../src/renderer/keys')
const { answerOf, draftOf, lockAnswer, picked, sendWords, typedIn } = await import('../src/renderer/chat/questions')

const CLOCK = { now: 0, timeZone: 'UTC' }

const WHERE = { id: 'q0', text: 'Which environment should I deploy to?', choices: ['staging (Recommended)', 'production'], multi: false }
const REGIONS = { id: 'q1', text: 'Which regions?', choices: ['eu-west (Recommended)', 'us-east', 'ap-south'], multi: true }
const TYPED = { id: 'q2', text: 'Anything else?', choices: [], multi: false }
const TYPED_QUESTION = { ...TYPED, locked: null }

function cardOf(ask: Extract<RequestAsk, { kind: 'questions' }>, state: HermesRequest['state'] = { s: 'waiting', error: null }, sync: Session['sync'] = { state: 'live' }): QuestionsCard {
  const request: HermesRequest = { id: 'srq-batch' as RequestId, ask, state, deadline: null }
  const session: Session = {
    id: 's1' as Session['id'], title: '', cwd: null, history: [], earlier: 'none', run: { state: 'idle' }, interlude: [], requests: [request], queue: [], outbox: [],
    model: { current: null, next: null, ask: null }, usage: { totals: null, context: null }, tuning: { reasoning: null, busy: null, effort: null, fast: null, yolo: null, approvals: null }, sides: [], processes: null, processEnds: { count: 0, last: null }, control: null, rewound: {}, sync
  }
  const [card] = threadView(session, CLOCK).asks
  if (card?.kind !== 'questions') throw new Error('no questions card')
  return card
}

const batch = (answers: Extract<RequestAsk, { kind: 'questions' }>['answers'] = {}) => cardOf({ kind: 'questions', questions: [WHERE, REGIONS], answers })
const question = (card: QuestionsCard, id: string) => card.questions.find(asked => asked.id === id)!
const drawn = (card: QuestionsCard, changing: string | null = null) => renderToStaticMarkup(<AskCard card={card} changing={changing} onChange={() => {}} onAnswer={async () => true} />)
const buttons = (markup: string) => Array.from(markup.matchAll(/<button([^>]*)>([^<]*)<\/button>/g), ([, attributes, name]) => `${name}${attributes?.includes('disabled') ? ' (off)' : ''}`)

describe('which question is open', () => {
  const openOf = (card: QuestionsCard, changing: string | null) => drawnQuestions(card, changing).open?.question.id

  it('is the first one not answered, or a locked one being changed', () => {
    const card = batch({ q0: ['production'] })
    expect(openOf(card, null)).toBe('q1')
    expect(openOf(card, 'q0')).toBe('q0')
    expect(openOf(batch(), 'q1')).toBe('q0')
  })

  it('is none once every question is locked', () => {
    expect(openOf(batch({ q0: ['production'], q1: null }), null)).toBeUndefined()
  })
})

beforeEach(() => {
  topics.values = {}
})

describe('the answer being picked', () => {
  it('starts empty, or from the locked answer when it is changed, a typed answer back in the box', () => {
    expect(draftOf(question(batch(), 'q0'))).toEqual({ picks: [], typed: '' })
    expect(draftOf(question(batch({ q0: ['production'] }), 'q0'))).toEqual({ picks: ['production'], typed: '' })
    expect(draftOf(question(batch({ q0: ['canary'] }), 'q0'))).toEqual({ picks: [], typed: 'canary' })
    expect(draftOf(question(batch({ q0: null }), 'q0'))).toEqual({ picks: [], typed: '' })
    expect(draftOf(TYPED_QUESTION)).toEqual({ picks: [], typed: '' })
  })

  it('sends what was touched last on a single pick: typing clears the pick, and a pick sends alone, keeping the typed words in the box', () => {
    const where = question(batch(), 'q0')
    const staging = picked(where, draftOf(where), 'staging (Recommended)', true)
    expect(answerOf(where, staging)).toEqual(['staging (Recommended)'])
    expect(answerOf(where, picked(where, staging, 'production', true))).toEqual(['production'])
    const typed = typedIn(where, staging, ' canary ')
    expect(typed).toEqual({ picks: [], typed: ' canary ' })
    expect(answerOf(where, typed)).toEqual(['canary'])
    const repicked = picked(where, typed, 'production', true)
    expect(repicked).toEqual({ picks: ['production'], typed: ' canary ' })
    expect(answerOf(where, repicked)).toEqual(['production'])
  })

  it('picks several labels on a multi pick, in the order Hermes listed them, with the typed line sent after them', () => {
    const regions = question(batch(), 'q1')
    const two = picked(regions, picked(regions, draftOf(regions), 'us-east', true), 'eu-west (Recommended)', true)
    expect(two).toEqual({ picks: ['eu-west (Recommended)', 'us-east'], typed: '' })
    const typed = typedIn(regions, two, ' sa-east ')
    expect(typed.picks).toEqual(two.picks)
    expect(answerOf(regions, typed)).toEqual(['eu-west (Recommended)', 'us-east', 'sa-east'])
    expect(answerOf(regions, typedIn(regions, draftOf(regions), 'sa-east'))).toEqual(['sa-east'])
    expect(picked(regions, two, 'us-east', false).picks).toEqual(['eu-west (Recommended)'])
  })

  it('sends the labels exactly as Hermes sent them, and nothing until something is picked or typed', () => {
    const where = question(batch(), 'q0')
    const regions = question(batch(), 'q1')
    expect(answerOf(where, { picks: ['staging (Recommended)'], typed: '' })).toEqual(['staging (Recommended)'])
    for (const asked of [where, regions, TYPED_QUESTION]) {
      expect(answerOf(asked, { picks: [], typed: '' })).toBeNull()
      expect(answerOf(asked, { picks: [], typed: ' \n ' })).toBeNull()
    }
  })
})

describe('the answer box', () => {
  type Box = { readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void }
  const MOD = MAC ? { metaKey: true } : { ctrlKey: true }
  const press = (sendKey: SendKey, keys: Partial<Record<'shiftKey' | 'ctrlKey' | 'metaKey', boolean>> = {}, isComposing = false) => {
    topics.values = { sendKey }
    const box = AnswerBox({ value: 'yes, but skip the firewall', other: true, onChange: () => {} }) as ReactElement<Box>
    let sent = 0
    let held = false
    box.props.onKeyDown({
      key: 'Enter', code: 'Enter', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...keys,
      nativeEvent: { isComposing }, preventDefault: () => { held = true }, currentTarget: { form: { requestSubmit: () => { sent += 1 } } }
    } as unknown as KeyboardEvent<HTMLTextAreaElement>)
    return held ? (sent === 1 ? 'sends' : 'held') : sent === 0 ? 'adds a line' : 'sends without holding the key'
  }

  it('sends on Enter and adds a line on Shift+Enter while Enter sends', () => {
    expect(press('enter')).toBe('sends')
    expect(press('enter', MOD)).toBe('sends')
    expect(press('enter', { shiftKey: true })).toBe('adds a line')
  })

  it(`sends on ${MAC ? 'Cmd' : 'Ctrl'}+Enter and adds a line on Enter and Shift+Enter while that chord sends`, () => {
    expect(press('modEnter', MOD)).toBe('sends')
    expect(press('modEnter')).toBe('adds a line')
    expect(press('modEnter', { shiftKey: true })).toBe('adds a line')
  })

  it('follows Enter sending when the setting has not arrived, and leaves Enter alone while a word is being composed', () => {
    topics.values = {}
    expect(press('enter')).toBe('sends')
    expect(press('enter', {}, true)).toBe('adds a line')
  })
})

describe('the button of the open question', () => {
  it('reads Next while another question is open, and Send answers on the last one, which holds its answer until pressed', () => {
    expect(sendWords(batch(), question(batch(), 'q0'))).toBe('Next')
    const last = batch({ q0: ['production'] })
    expect(sendWords(last, question(last, 'q1'))).toBe('Send answers')
    expect(sendWords(last, question(last, 'q0'))).toBe('Next')
  })

  it('reads Send answer for a plugin command\'s one choice', () => {
    const choice = cardOf({ kind: 'questions', questions: [{ ...WHERE, text: 'Which notes should /tidy clean up?' }], answers: {} })
    expect(sendWords(choice, choice.questions[0]!)).toBe('Send answer')
  })
})

describe('the questions card', () => {
  it('shows the first question alone, its labels as radios exactly as sent, a box named Other under them with no Other option, and Next off until a pick', () => {
    const markup = drawn(batch())
    expect(markup).toContain('role="group" aria-label="Hermes has 2 questions"')
    expect(markup).toContain('0 of 2 answered')
    expect(markup).toContain('<legend data-find="ask:srq-batch question 0">Which environment should I deploy to?</legend>')
    expect(markup.match(/type="radio"/g)).toHaveLength(2)
    expect(markup).toContain('staging (Recommended)')
    expect(markup).not.toContain('Other</label>')
    expect(markup).toMatch(/production<\/label><textarea class="typed" rows="1" aria-label="Other: your answer" placeholder="Other: write your own answer…"><\/textarea><\/fieldset>/)
    expect(markup).not.toContain('Which regions?')
    expect(buttons(markup)).toEqual(['Next (off)', 'Skip question'])
  })

  it('lists a locked answer with Change above the last question, whose checkboxes ask for all that apply', () => {
    const markup = drawn(batch({ q0: ['production'] }))
    expect(markup).toContain('1 of 2 answered')
    expect(markup).toMatch(/<li><span class="asked"[^>]*>Which environment should I deploy to\?<\/span><span class="said"[^>]*>production<\/span><button/)
    expect(markup).toContain('aria-label="Change: Which environment should I deploy to?"')
    expect(markup.match(/type="checkbox"/g)).toHaveLength(3)
    expect(markup).toContain('aria-label="Other: your answer"')
    expect(markup).toContain('Pick all that apply')
    expect(buttons(markup)).toEqual(['Change', 'Send answers (off)', 'Skip question'])
  })

  it('puts a typed answer back in the box when its locked question is changed, and tells why a pick is sent over it', () => {
    const markup = drawn(batch({ q0: ['canary'] }), 'q0')
    expect(markup).toContain('placeholder="Other: write your own answer…">canary</textarea>')
    expect(markup).not.toContain('checked=""')
    expect(markup).not.toContain('Sends your pick')
    expect(buttons(markup)).toEqual(['Next', 'Skip question'])
  })

  it('opens a box at once for a question with no labels, not named Other', () => {
    const markup = drawn(cardOf({ kind: 'questions', questions: [TYPED], answers: {} }))
    expect(markup).toContain('aria-label="Your answer" placeholder="Write your answer…"')
    expect(markup).not.toContain('type="radio"')
    expect(markup).not.toContain('answered')
  })

  it('reads Sending… while a lock is on its way, and is off while the link is down', () => {
    const ask = { kind: 'questions', questions: [WHERE, REGIONS], answers: {} } as const
    expect(buttons(drawn(cardOf(ask, { s: 'sending', reply: { kind: 'lock', question: 'q0', answer: ['production'] } })))).toEqual(['Sending… (off)', 'Skip question (off)'])
    expect(drawn(cardOf(ask, undefined, { state: 'offline' }))).toContain('<fieldset disabled="">')
  })

  it('keeps a changed question open until Hermes takes its lock, and open with the refusal when Hermes refuses it, with no Send answers', async () => {
    const ended: null[] = []
    const replies: RequestReply[] = []
    let take: (taken: boolean) => void = () => {}
    const locking = lockAnswer(reply => new Promise(done => {
      replies.push(reply)
      take = done
    }), 'q0', ['staging (Recommended)'], change => ended.push(change))
    await Promise.resolve()
    expect(replies).toEqual([{ kind: 'lock', question: 'q0', answer: ['staging (Recommended)'] }])
    expect(ended).toEqual([])
    take(false)
    await locking
    expect(ended).toEqual([])
    const refused = drawn(cardOf({ kind: 'questions', questions: [WHERE, REGIONS], answers: { q0: ['production'] } }, { s: 'waiting', error: 'Hermes refused it.' }), 'q0')
    expect(refused).toContain('<legend data-find="ask:srq-batch question 0">')
    expect(refused).toContain('Hermes refused it.')
    expect(buttons(refused)).toEqual(['Next', 'Skip question'])
  })

  it('ends a change once Hermes takes its lock', async () => {
    const ended: null[] = []
    await lockAnswer(async () => true, 'q0', ['staging (Recommended)'], change => ended.push(change))
    expect(ended).toEqual([null])
  })

  it('shows only the locked answers, with no Change, once the last one is sent', () => {
    const markup = drawn(batch({ q0: ['production'], q1: null }))
    expect(markup).toContain('Skipped')
    expect(markup).not.toContain('<form')
    expect(buttons(markup)).toEqual([])
  })
})
