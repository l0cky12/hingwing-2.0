import type { StepView, ThreadView, TurnView } from '@highwing/thread'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Thread } from '../src/renderer/chat/Thread'

const step = (key: string, state: StepView['state']): StepView => ({
  key, title: [{ t: 'text', v: 'Ran ' }, { t: 'code', v: `ls ${key}` }], detail: null, state, stat: null, duration: null, image: null, fix: null,
  record: { tool: null, sections: [{ kind: 'output', label: null, body: { text: 'notes.md', more: 0 }, copy: 'notes.md' }], command: 'ls' }
})
const turn: TurnView = {
  key: 't1', time: null, request: 'Tidy my notes', handed: false, attachments: [], rowId: 1, tokens: null, reactions: null, pages: [],
  nodes: [
    { kind: 'step', key: 't1/0', step: step('t1/0', 'done') },
    { kind: 'group', key: 't1/1', title: [{ t: 'text', v: 'Read 2 files' }], count: 2, stat: null, steps: [step('t1/1/0', 'done'), step('t1/1/1', 'done')] },
    { kind: 'prose', key: 't1/2', markdown: 'Looking closer.', streaming: false },
    { kind: 'step', key: 't1/3', step: step('t1/3', 'running') }
  ],
  end: { kind: 'at', nodeKey: 't1/3', tone: 'live', elapsed: '3s' }
}
const view: ThreadView = { state: 'ready', turns: [turn], pending: [], asks: [], earlier: 'none', newestPages: new Map(), changesAt: null }

const drawn = renderToStaticMarkup(
  <Thread
    view={view} relays={[]} sides={[]} onAnswer={async () => undefined} onAskAgain={async () => false} onAnswerRequest={async () => false} onLoadEarlier={() => {}} onFindClosed={() => {}} onFindScrolled={() => {}}
    canEdit canRegenerate={false} regenerateTurnKey={null} canBranch onEdit={() => {}} onRegenerate={() => {}} onReply={() => {}} onBranch={() => {}} onNewChat={() => {}}
    versions={[]} onVersion={() => {}} canReact onReact={() => {}} helpers={null} showWork="all"
  />
)

describe('tool steps in a reply', () => {
  it('start closed, the running one included, so the reply reads first', () => {
    const rows = Array.from(drawn.matchAll(/<div class="((?:step|group)\b[^"]*)"/g), ([, names]) => names!.split(' '))
    expect(rows.map(names => names[0])).toEqual(['step', 'group', 'step', 'step', 'step'])
    expect(rows.at(-1), 'the running step is drawn live').toContain('live')
    expect(rows.filter(names => names.includes('open'))).toEqual([])
    const heads = Array.from(drawn.matchAll(/<button class="head" aria-expanded="(\w+)"/g), ([, expanded]) => expanded)
    expect(heads).toEqual(['false', 'false', 'false', 'false', 'false'])
  })
})
