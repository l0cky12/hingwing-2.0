import { describe, expect, it } from 'vitest'
import type { BotId } from '../src/domain/bots'
import type { ProjectId } from '../src/domain/projects'
import type { SessionId } from '../src/domain/session'
import { openHermes } from '../src/hub'
import { manualClock } from '../src/testing/clock'
import { noCall, scriptedDialer, type Fixture } from '../src/testing/fixture'
import { callsIn, DOWNLOADS, INVOICES, REMINDER, WITH_CHATS, WITH_PROJECTS } from './support/errand'

const RESEARCH = 'research' as BotId
const WEBSITE = 'project-site' as ProjectId
const NOTES = '/home/me/notes' as ProjectId
const HOME = '__no_project__' as ProjectId

async function launched(fixture: Fixture) {
  const clock = manualClock()
  const script = scriptedDialer(fixture, { clock })
  const hermes = openHermes({ call: noCall, dial: script, clock, client: { name: 'highwing-test', version: '0.0.0' } })
  await clock.advance(0)
  const run: typeof hermes.run = async command => {
    const answer = hermes.run(command)
    await clock.advance(0)
    return answer
  }
  return { clock, hermes, run, calls: (method: string) => callsIn(script.received).filter(call => call.method === method) }
}

const shape = (projects: readonly { readonly id: string; readonly name: string; readonly kind: string; readonly folder: string | null; readonly chats: readonly string[] }[]) =>
  projects.map(({ id, name, kind, folder, chats }) => ({ id, name, kind, folder, chats }))

describe("a bot's projects", () => {
  it('lists Home first, then each project with its folder and chats, telling the ones Hermes found apart, in the bot\'s profile', async () => {
    const { run, calls } = await launched(WITH_PROJECTS)
    const listed = await run({ do: 'projects', bot: RESEARCH })
    expect(listed.ok && shape(listed.value)).toEqual([
      { id: HOME, name: 'Home', kind: 'home', folder: null, chats: [DOWNLOADS] },
      { id: WEBSITE, name: 'Website', kind: 'made', folder: '/srv/site', chats: [REMINDER, INVOICES] },
      { id: NOTES, name: 'notes', kind: 'found', folder: '/home/me/notes', chats: [] }
    ])
    expect(calls('projects.tree').map(call => call.params)).toEqual([{ profile: 'research' }])
  })

  it("lists a project's chats by the folder they work in, newest first", async () => {
    const { run } = await launched(WITH_PROJECTS)
    const read = await run({ do: 'projectChats', bot: RESEARCH, project: WEBSITE })
    expect(read.ok && read.value.map(({ folder, chats }) => [folder, chats.map(chat => chat.title)])).toEqual([
      ['/srv/site', ['Send invoice reminder']],
      ['/srv/site/invoices', ['Sort the invoices']]
    ])
    const home = await run({ do: 'projectChats', bot: RESEARCH, project: HOME })
    expect(home.ok && home.value.map(({ folder, chats }) => [folder, chats.map(chat => chat.id)])).toEqual([[null, [DOWNLOADS]]])
  })

  it('says a project Hermes no longer has is gone', async () => {
    const { run } = await launched(WITH_PROJECTS)
    expect(await run({ do: 'projectChats', bot: RESEARCH, project: 'nope' as ProjectId })).toEqual({ ok: false, refusal: { kind: 'rejected', message: 'Hermes no longer has this project.' } })
  })

  it('makes, renames and deletes a project, and a deleted project leaves its chats in Home', async () => {
    const { run, calls } = await launched(WITH_PROJECTS)
    expect(await run({ do: 'createProject', bot: RESEARCH, name: ' Docs ', folder: '/srv/docs' })).toEqual({ ok: true, value: undefined })
    expect(calls('projects.create').map(call => call.params)).toEqual([{ name: 'Docs', folders: ['/srv/docs'], primary_path: '/srv/docs', profile: 'research' }])
    expect(await run({ do: 'renameProject', bot: RESEARCH, project: WEBSITE, name: 'Site' })).toEqual({ ok: true, value: undefined })
    expect(await run({ do: 'deleteProject', bot: RESEARCH, project: WEBSITE })).toEqual({ ok: true, value: undefined })
    const listed = await run({ do: 'projects', bot: RESEARCH })
    expect(listed.ok && listed.value.map(project => [project.name, project.chats])).toEqual([['Home', [REMINDER, INVOICES, DOWNLOADS]], ['notes', []], ['Docs', []]])
  })

  it("refuses a second project for a folder another one has, in Highwing's words with Hermes's behind them", async () => {
    const { run } = await launched(WITH_PROJECTS)
    const made = await run({ do: 'createProject', bot: RESEARCH, name: 'Again', folder: '/srv/site' })
    expect(made).toMatchObject({ ok: false, refusal: { kind: 'rejected', message: 'Another project already has that folder.', detail: expect.stringContaining('already belongs') } })
  })

  it('a Hermes without projects says it cannot show them, for every call', async () => {
    const { run } = await launched(WITH_CHATS)
    const unsupported = { ok: false, refusal: { kind: 'unsupported', message: "This Hermes can't show projects to Highwing." } }
    expect(await run({ do: 'projects', bot: RESEARCH })).toEqual(unsupported)
    expect(await run({ do: 'createProject', bot: RESEARCH, name: 'Docs', folder: '/srv/docs' })).toEqual(unsupported)
  })
})

describe('a chat in a project', () => {
  it("starts a new chat in the project's folder, which Hermes then lists in the project", async () => {
    const { run, calls } = await launched(WITH_PROJECTS)
    await run({ do: 'open', ref: { kind: 'new', bot: RESEARCH, draftId: 'draft-1', folder: '/srv/site' } })
    const sent = await run({ do: 'start', chat: { kind: 'new', bot: RESEARCH, draftId: 'draft-1', folder: '/srv/site', sessionId: null }, text: 'Fix the footer' })
    expect(sent.ok).toBe(true)
    expect(calls('session.create').map(call => call.params)).toContainEqual(expect.objectContaining({ cwd: '/srv/site', cwd_explicit: true, profile: 'research', request_id: 'draft-1' }))
    const listed = await run({ do: 'projects', bot: RESEARCH })
    expect(listed.ok && listed.value.find(project => project.id === WEBSITE)?.chats).toContain('chat-research-1')
  })

  it("a plain new chat names no folder, so Hermes picks the bot's own", async () => {
    const { run, calls } = await launched(WITH_PROJECTS)
    await run({ do: 'open', ref: { kind: 'new', bot: RESEARCH, draftId: 'draft-2' } })
    await run({ do: 'start', chat: { kind: 'new', bot: RESEARCH, draftId: 'draft-2', sessionId: null }, text: 'Hello' })
    expect(calls('session.create').map(call => call.params)).toContainEqual(expect.not.objectContaining({ cwd: expect.anything() }))
  })

  it("moves a chat into another project's folder, which moves it between the projects", async () => {
    const { run, calls } = await launched(WITH_PROJECTS)
    expect(await run({ do: 'move', sessionId: DOWNLOADS, cwd: '/home/me/notes' })).toEqual({ ok: true, value: undefined })
    expect(calls('session.mutate').map(call => [call.params?.operation, call.params?.payload])).toEqual([['workspace', { cwd: '/home/me/notes' }]])
    const listed = await run({ do: 'projects', bot: RESEARCH })
    expect(listed.ok && listed.value.map(project => [project.name, project.chats])).toEqual([['Website', [REMINDER, INVOICES]], ['notes', [DOWNLOADS]]])
  })

  it('refuses to move a chat whose turn runs, in the words the folder chip uses, and sends nothing', async () => {
    const { run, calls } = await launched(WITH_PROJECTS)
    expect(await run({ do: 'move', sessionId: REMINDER as SessionId, cwd: '/home/me/notes' })).toEqual({ ok: false, refusal: { kind: 'stale', message: 'Wait for the reply to finish, then try again.' } })
    expect(calls('session.mutate')).toEqual([])
  })
})
