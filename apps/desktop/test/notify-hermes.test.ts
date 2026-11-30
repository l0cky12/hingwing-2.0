import { readFileSync } from 'node:fs'
import { openHermes, type Hermes } from '@highwing/hermes'
import { shownChat, type BotId, type Command, type PromptId, type Session, type SessionId } from '@highwing/hermes/domain'
import { loadFixture, noCall, scriptedDialer, type Fixture, type FixtureStep } from '@highwing/hermes/testing'
import { outline, threadView } from '@highwing/thread'
import { afterEach, describe, expect, it } from 'vitest'
import { OFF, type Intro } from '../src/intro'
import type { Notices, Setup } from '../src/ipc-contract'
import type { ConnectionOwner } from '../src/main/connection'
import { notify, type Notice, type NoticeButton } from '../src/main/notify'

const ERRAND = loadFixture('fixtures/errand.jsonl')
const STORY = ERRAND.header.sessionId
const paramsOf = (method: string) => (ERRAND.steps.find(step => 'await' in step && step.await === method) as Extract<FixtureStep, { await: string }>).params as Record<string, unknown>
const TEXT = String(paramsOf('prompt.submit').text)
const PROMPT = paramsOf('approval.respond').prompt_id as PromptId
const RESEARCH = 'research' as BotId
const RESEARCH_CHAT = 'local-0001' as SessionId

const ROSTER: unknown = JSON.parse(readFileSync('fixtures/profiles/roster.json', 'utf8'))
const CRON: NonNullable<Fixture['header']['cron']> = {
  jobs: [{ job_id: 'digest', name: 'Morning digest', schedule: '0 8 * * *', last_run_at: null, last_status: null }],
  runs: [{ after_ms: 0, job_id: 'digest', last_run_at: '2026-11-26T08:00:00', last_status: 'ok' }]
}
const FIXTURE: Fixture = { ...ERRAND, header: { ...ERRAND.header, profiles: ROSTER, cron: CRON } }
const ON: Notices = { enabled: true, toasts: true, approval: true, input: true, reply: true, failed: true, process: true, job: true, credits: true }

const closers: (() => unknown)[] = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

/** Main's notifications for a Hermes on the scripted gateway, reached over a real socket, with Highwing in the background. */
function served(fixture: Fixture, notices: Notices = ON) {
  const dial = scriptedDialer(fixture, { transport: 'loopback' })
  const hermes = openHermes({ call: noCall, dial, client: { name: 'highwing-test', version: '0.0.0' } })
  const shown: { notice: Notice; click: () => void; press: (button: NoticeButton) => void }[] = []
  let raised = 0
  let story: Session | null = null
  const setup = { get: (): Setup => ({ at: 'pinned' }), subscribe: () => () => {} }
  const owner = { setup, hermes: hermes as Hermes | null, run: ((command: Command) => hermes.run(command)) as ConnectionOwner['run'] }
  const intro = { get: (): Intro => OFF, subscribe: () => () => {} }
  const stop = notify(owner, intro, {
    notifier: { show: (notice, { click, press }) => shown.push({ notice, click, press }) }, toasts: { add: () => {}, clear: () => {} },
    focused: () => false, chatCovered: () => false, focusedChat: () => null, raise: () => void raised++, notices: () => notices, sounds: () => ({ muted: false, cue: 'chime' }), cue: () => {}
  })
  const unwatch = hermes.changes(session => {
    if (session.id === STORY) story = session
  })
  closers.push(() => hermes.close(), stop, unwatch)
  const card = () => (story === null ? '' : outline(threadView(story, { now: 0, timeZone: 'UTC' })))
  const approvalCalls = () => dial.received.filter(frame => (frame as { method?: unknown }).method === 'approval.respond').map(frame => (frame as { params: unknown }).params)
  return { hermes, shown, raised: () => raised, card, approvalCalls }
}

const titles = (shown: readonly { notice: Notice }[]) => shown.map(({ notice }) => notice.title)

async function approvalShown({ hermes, shown }: ReturnType<typeof served>) {
  await expect.poll(() => hermes.link.get().state, CONNECTING).toBe('online')
  expect(await hermes.run({ do: 'send', sessionId: STORY, text: TEXT })).toEqual({ ok: true, value: null })
  await expect.poll(() => titles(shown)).toEqual(['Approval needed'])
  const alert = shown[0]!
  const press = (label: string) => alert.press(alert.notice.buttons.find(button => button.label === label)!)
  return { press }
}

/** The first answer comes over a real socket, which a busy machine is slow to open. */
const CONNECTING = { timeout: 10_000 }

const shownNow = (hermes: Hermes) => shownChat(hermes.open.get())?.sessionId ?? null

describe('notifications from a Hermes on the scripted gateway', { timeout: 30_000 }, () => {
  it('notifies an approval, the turn end and a scheduled run, each once', async () => {
    const { hermes, shown, raised } = served(FIXTURE)
    await expect.poll(() => hermes.bots.get().state, CONNECTING).toBe('listed')
    await hermes.run({ do: 'open', ref: { kind: 'bot', bot: RESEARCH } })
    await expect.poll(() => shownNow(hermes)).toBe(RESEARCH_CHAT)
    await expect.poll(() => shown.map(({ notice }) => notice.title)).toEqual(['Scheduled job finished'])

    expect(await hermes.run({ do: 'send', sessionId: STORY, text: TEXT })).toEqual({ ok: true, value: null })
    await expect.poll(() => shown.map(({ notice }) => notice.title)).toEqual(['Scheduled job finished', 'Approval needed'])
    await hermes.run({ do: 'answer', sessionId: STORY, promptId: PROMPT, reply: { kind: 'choice', value: 'once' } })
    await expect.poll(() => shown.map(({ notice }) => notice.title)).toEqual(['Scheduled job finished', 'Approval needed', 'Hermes finished'])

    const byKind = (kind: Notice['kind']) => shown.find(({ notice }) => notice.kind === kind)!
    expect(byKind('approval').notice).toMatchObject({ key: `${STORY} ${PROMPT}`, opens: STORY })
    expect(byKind('reply').notice).toMatchObject({ opens: STORY, body: expect.stringMatching(/^Done\. I created/) })
    expect(byKind('job').notice).toEqual({ kind: 'job', key: 'digest 2026-11-26T08:00:00', opens: null, title: 'Scheduled job finished', body: 'Morning digest', buttons: [] })

    byKind('approval').click()
    await expect.poll(() => shownNow(hermes)).toBe(STORY)
    expect(raised()).toBe(1)
    byKind('job').click()
    expect(raised()).toBe(2)
    expect(shownNow(hermes), "a job's click opens no chat").toBe(STORY)
    expect(shown).toHaveLength(3)
  })

  it('a press of Approve once answers the approval on the gateway, and the window stays where it is', async () => {
    const hub = served(ERRAND)
    const { press } = await approvalShown(hub)
    press('Approve once')
    await expect.poll(() => titles(hub.shown)).toEqual(['Approval needed', 'Hermes finished'])
    expect(hub.card()).toContain('○ You allowed this once.')
    expect(hub.approvalCalls()).toEqual([expect.objectContaining({ prompt_id: PROMPT, choice: 'once' })])
    expect(hub.raised()).toBe(0)
  })

  it('a press of Deny denies the approval on the gateway', async () => {
    const hub = served(ERRAND)
    const { press } = await approvalShown(hub)
    press('Deny')
    await expect.poll(() => hub.card()).toContain('○ You said no.')
    expect(hub.approvalCalls()).toEqual([expect.objectContaining({ prompt_id: PROMPT, choice: 'deny' })])
    expect(hub.raised()).toBe(0)
  })

  it('a press after the card answered the approval sends nothing more, and opens the chat', async () => {
    const hub = served(ERRAND)
    const { press } = await approvalShown(hub)
    await hub.hermes.run({ do: 'answer', sessionId: STORY, promptId: PROMPT, reply: { kind: 'choice', value: 'once' } })
    press('Approve once')
    await expect.poll(() => hub.raised()).toBe(1)
    await expect.poll(() => shownNow(hub.hermes)).toBe(STORY)
    expect(hub.approvalCalls()).toHaveLength(1)
  })

  it('shows nothing of a kind switched off', async () => {
    const { hermes, shown } = served(FIXTURE, { ...ON, approval: false, reply: false, job: false })
    await expect.poll(() => hermes.bots.get().state, CONNECTING).toBe('listed')
    await hermes.run({ do: 'open', ref: { kind: 'bot', bot: RESEARCH } })
    await expect.poll(() => shownNow(hermes)).toBe(RESEARCH_CHAT)
    await hermes.run({ do: 'send', sessionId: STORY, text: TEXT })
    await hermes.run({ do: 'answer', sessionId: STORY, promptId: PROMPT, reply: { kind: 'choice', value: 'once' } })
    await expect.poll(() => hermes.jobs.get()?.[0]?.ranAt).toBe('2026-11-26T08:00:00')
    expect(shown).toEqual([])
  })

  it('lists no jobs from a Hermes that does not serve cron.manage', async () => {
    const { hermes } = served(ERRAND)
    await expect.poll(() => hermes.link.get().state, CONNECTING).toBe('online')
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(hermes.jobs.get()).toBeNull()
  })
})
