import { guarded, type Reasons, type Wire } from './bot-admin'
import type { BotId } from './domain/bots'
import type { Outcome } from './domain/command'
import type { FolderChats, Project, ProjectId } from './domain/projects'
import { METHOD_NOT_FOUND } from './wire/link'
import { parseProjectChats, parseProjects } from './wire/parse'

const GONE = 'Hermes no longer has this project.'
const UNREADABLE: Outcome<never> = { ok: false, refusal: { kind: 'rejected', message: "Highwing couldn't read Hermes's projects." } }

/** 5062: the id names no project. 5063: a blank name, or a folder another project has (tui_gateway/methods_projects.py:14, hermes_cli/projects_db.py:228-243). */
const PROJECT_REASONS: Reasons = {
  [METHOD_NOT_FOUND]: () => ({ kind: 'unsupported', message: "This Hermes can't show projects to Highwing." }),
  5062: () => ({ kind: 'rejected', message: GONE }),
  5063: message => ({ kind: 'rejected', message: message.includes('already belongs') ? 'Another project already has that folder.' : 'Give the project a name.', detail: message })
}

const via = (conn: Wire, bot: BotId | null) => (bot === null ? conn : conn.as(bot))

/** The bot's projects with how many chats each holds, Home first when it holds any. */
export const listProjects = (conn: Wire, bot: BotId | null): Promise<Outcome<readonly Project[]>> =>
  guarded(PROJECT_REASONS, async () => {
    const projects = parseProjects(await via(conn, bot).call('projects.tree', {}))
    return projects === null ? UNREADABLE : { ok: true, value: projects }
  })

export const projectChats = (conn: Wire, bot: BotId | null, project: ProjectId): Promise<Outcome<readonly FolderChats[]>> =>
  guarded(PROJECT_REASONS, async () => {
    const folders = parseProjectChats(await via(conn, bot).call('projects.project_sessions', { project_id: project }))
    if (folders === 'gone') return { ok: false, refusal: { kind: 'rejected', message: GONE } }
    return folders === null ? UNREADABLE : { ok: true, value: folders }
  })

/** `folder` becomes the project's main folder, where its new chats work. */
export const createProject = (conn: Wire, bot: BotId | null, name: string, folder: string): Promise<Outcome> =>
  guarded(PROJECT_REASONS, async () => {
    await via(conn, bot).call('projects.create', { name: name.trim(), folders: [folder.trim()], primary_path: folder.trim() })
    return { ok: true, value: undefined }
  })

export const renameProject = (conn: Wire, bot: BotId | null, project: ProjectId, name: string): Promise<Outcome> =>
  guarded(PROJECT_REASONS, async () => {
    await via(conn, bot).call('projects.update', { id: project, name: name.trim() })
    return { ok: true, value: undefined }
  })

/** Hermes forgets the project and its folders. Its chats stay, and move to whichever project their folder falls in. */
export const deleteProject = (conn: Wire, bot: BotId | null, project: ProjectId): Promise<Outcome> =>
  guarded(PROJECT_REASONS, async () => {
    await via(conn, bot).call('projects.delete', { id: project })
    return { ok: true, value: undefined }
  })
