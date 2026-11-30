/**
 * A bot's projects: the folders Hermes keeps its chats under. Hermes owns them, and Highwing reads them on each ask.
 * Plain JSON data only, like `session.ts`, because these values cross Electron IPC.
 */
import type { SessionId } from './session'

declare const brand: unique symbol

/** Hermes's project id: a stored project's id, the folder of one Hermes found, or Home's. */
export type ProjectId = string & { readonly [brand]: 'ProjectId' }

/**
 * `home` holds the chats in no project. `made` is a project someone made, which can be renamed and deleted. `found` is one
 * Hermes made from the folder its chats work in, which it keeps only while they do.
 */
export type ProjectKind = 'home' | 'made' | 'found'

export interface Project {
  readonly id: ProjectId
  readonly name: string
  readonly kind: ProjectKind
  /** The folder on the Hermes machine its new chats work in. null: Home, or a project with no folder. */
  readonly folder: string | null
  readonly chatCount: number
  /** Every chat Hermes puts in it. */
  readonly chats: readonly SessionId[]
}

export interface ProjectChat {
  readonly id: SessionId
  readonly title: string
  readonly preview: string | null
  readonly lastActiveAt: number | null
}

/** One folder of a project and the chats that work in it, newest first. `folder` null: chats in no folder, as Home's are. */
export interface FolderChats {
  readonly folder: string | null
  readonly chats: readonly ProjectChat[]
}

