import type { AppSignIn, AppsBoard } from './apps'
import type { BotTemplateId, TemplateAnswers } from './bot-templates'
import type { BotCreated, BotDeleted, BotDetails, BotDraft, BotEdit, BotId, BotMark, Marked, PetChoice, PetDrawn, PetIdea, PetPick, PetSketch, Side } from './bots'
import type { GroupDraft, GroupId } from './groups'
import type { MadeRead } from './library'
import type { MessagesRead } from './messages'
import type { ChatRef, Unstarted } from './open'
import type { BotManagers, ManagerName } from './passwords'
import type { PathMatch } from './path'
import type { Plugin, PluginInstalled, PluginSwitched } from './plugins'
import type { TaskModel } from './task-models'
import type { ComputerUseStatus, SetupRun } from './computer-use'
import type { ToolsetsRead, ToolsetSwitched } from './toolsets'
import type { Added, ServerSetup, ToolServer } from './tool-servers'
import type { Routine, RoutineAction, RoutineId } from './routines'
import type { ChatVersions } from './versions'
import type { AccountReport } from './usage'
export type { AccountReport }
import type {
  AdmissionId, ApprovalMode, AttachmentId, BranchId, BusyMode, CheckpointId, ContextFill, ControlAction, Effort, HelperId, InputId, ModelOption, ModelRef, ProcessId, PromptId,
  PromptReply, QueuedAction, RequestId, RequestReply, SessionId, SideTask, Told, TurnId
} from './session'

export type Command =
  /**
   * Show this chat. Answers the session shown, or null for a chat that has none yet. It never
   * makes a session, and a refusal leaves the open chat as it was.
   */
  | { readonly do: 'open'; readonly ref: ChatRef }
  /**
   * A new chat in a bot that must be able to start now. When its first message could not be sent (no connection, a
   * socket bound to one profile, a Hermes that makes no chat for Highwing), it is refused and the open chat stays.
   * A plain `open` of a new chat opens the draft anyway, and its first send says why.
   */
  | { readonly do: 'open'; readonly ref: { readonly kind: 'new'; readonly bot: BotId; readonly draftId: string }; readonly upFront: true }
  /**
   * The first message to a chat that has no session yet: makes the session and sends `text` there.
   * Messages sent while it is being made go to that one session, in the order sent.
   */
  | { readonly do: 'start'; readonly chat: Unstarted; readonly text: string; readonly attachments?: readonly AttachmentId[] }
  /**
   * A line that starts with a listed `/name` runs that Hermes command or skill instead of going to the
   * agent as text. Text sent while a turn runs queues, steers the turn or redirects it, as the chat's
   * busy mode says (`sendPlan`), or as `busy` says for this message alone. `attachments` go with the
   * message in the order given; absent means none. A command line with any is refused.
   */
  | { readonly do: 'send'; readonly sessionId: SessionId; readonly text: string; readonly attachments?: readonly AttachmentId[]; readonly busy?: BusyMode }
  /** Asks beside the chat (`btw`) or runs a prompt apart from it (`background`). The answer lands in `sides`. Needs the chat attached. */
  | { readonly do: 'side'; readonly sessionId: SessionId; readonly kind: SideTask['kind']; readonly text: string }
  /**
   * Cut this chat before the stored row `rowId` (the message it names and everything after it, in the thread and in
   * Hermes's history), then send `text` as a new message. Nothing is sent when Hermes refuses the cut.
   */
  | { readonly do: 'rewind'; readonly sessionId: SessionId; readonly rowId: number; readonly text: string }
  /**
   * Make a new chat holding this one through the reply to the message stored at row `rowId`, and show it with that
   * message in its box. The same `branchId` names the same new chat however often it is sent. This chat is unchanged.
   * Answers the new chat. Refused while a reply runs or a message waits to be sent.
   */
  | { readonly do: 'branch'; readonly sessionId: SessionId; readonly rowId: number; readonly branchId: BranchId }
  /**
   * The messages of this chat that were tried more than once, each with the chats that hold its tries. Read from
   * Hermes on each ask, never stored. Empty when the chat has none. Refused when Hermes cannot say.
   */
  | { readonly do: 'versions'; readonly sessionId: SessionId }
  /**
   * Step `step` of reading every bot's chats for message search: the next few chats of each bot, newest first, read whole.
   * Read from Hermes on each ask, never stored.
   */
  | { readonly do: 'readMessages'; readonly step: number }
  | { readonly do: 'stop'; readonly sessionId: SessionId }
  /** Moves the chat to another folder on the machine Hermes runs on. Refused while a turn runs. */
  | { readonly do: 'move'; readonly sessionId: SessionId; readonly cwd: string }
  /**
   * Summarises the older turns to free context, keeping `focus` in detail. Answers Hermes's report. Hermes then
   * rewrites the stored rows, so the chat is read again. Refused while a turn runs.
   */
  | { readonly do: 'compress'; readonly sessionId: SessionId; readonly focus: string | null }
  /** The chat rendered as a file for the user to save. Hermes writes nothing. */
  | { readonly do: 'export'; readonly sessionId: SessionId; readonly format: ExportFormat }
  /** Answers a question of the turn, by `promptId`, or something Hermes asks outside it, by `requestId`. */
  | { readonly do: 'answer'; readonly sessionId: SessionId; readonly promptId: PromptId; readonly reply: PromptReply }
  | { readonly do: 'answer'; readonly sessionId: SessionId; readonly requestId: RequestId; readonly reply: RequestReply }
  /** Drops one of this client's messages that Hermes has not listed. A listed one is a `queued` row. */
  | { readonly do: 'discard'; readonly sessionId: SessionId; readonly inputId: InputId }
  /**
   * Acts on one row of Hermes's queue, by what the row's state offers: `cancel` it, send it into the
   * running turn now, `edit` its text (which moves it to the back), or `release` a lost one so the
   * queue runs again. An action the row does not offer is refused, and nothing is sent.
   */
  | { readonly do: 'queued'; readonly sessionId: SessionId; readonly admissionId: AdmissionId; readonly action: Exclude<QueuedAction, 'edit'> }
  | { readonly do: 'queued'; readonly sessionId: SessionId; readonly admissionId: AdmissionId; readonly action: 'edit'; readonly text: string }
  | { readonly do: 'rename'; readonly sessionId: SessionId; readonly title: string }
  /**
   * Asks the chat's model for a short title from its first and latest messages, then saves it as `rename` does.
   * Answers the title. Refused while a turn runs, and by a Hermes without `llm.oneshot`.
   */
  | { readonly do: 'retitle'; readonly sessionId: SessionId }
  /** Archived, the chat leaves every list, and a window that shows it moves to its bot's own chat. */
  | { readonly do: 'archive'; readonly sessionId: SessionId; readonly archived: boolean }
  /** Hermes deletes the chat and its messages for good. A window that shows it moves to its bot's own chat. Refused while a reply runs. */
  | { readonly do: 'remove'; readonly sessionId: SessionId }
  /** The list shows the change at once, and puts it back if Hermes refuses. */
  | { readonly do: 'pin'; readonly sessionId: SessionId; readonly pinned: boolean }
  | { readonly do: 'loadEarlier'; readonly sessionId: SessionId }
  | { readonly do: 'models'; readonly sessionId: SessionId }
  /** `confirm` is the token of a `ModelConfirm`, sent to say yes to it. */
  | { readonly do: 'pickModel'; readonly sessionId: SessionId; readonly model: ModelOption; readonly confirm?: string }
  | { readonly do: 'contextBreakdown'; readonly sessionId: SessionId }
  /**
   * What this Hermes reports for the account behind the chat: `session.account_usage`, then `usage.bars`, then
   * `insights.get`. `unreported` means each of those calls is missing. Any other refusal is the refusal itself.
   */
  | { readonly do: 'accountUsage'; readonly sessionId: SessionId }
  /** The files and folders in this chat's working folder that `word` (an `@` and what follows it) starts. */
  | { readonly do: 'completePath'; readonly sessionId: SessionId; readonly word: string }
  /**
   * Makes the profile, stores `picture` as its picture, asks for the roster again, then opens the new bot. `picture`: a PNG,
   * JPEG or WebP data URL, or null for none. A picture Hermes refuses leaves the bot made, with one more warning that says so.
   */
  | { readonly do: 'createBot'; readonly draft: BotDraft; readonly picture: string | null }
  /**
   * Makes a bot from a template: the profile and its picture, then its tools, approval mode and, for a scheduled template, its nightly job. Asks for
   * the roster again and opens the new bot, as `createBot` does. A step after the profile that Hermes refuses leaves the bot made, with a warning for it.
   * `picture`: the template's face, drawn as a PNG data URL, since only a window can draw.
   */
  | { readonly do: 'createFromTemplate'; readonly template: BotTemplateId; readonly answers: TemplateAnswers; readonly picture: string }
  /** Whether this Hermes serves the route that deletes a bot. false for one that doesn't, and while it can't be asked. */
  | { readonly do: 'canDeleteBots' }
  /**
   * Hermes stops the bot and deletes it with its chats, memory, skills and settings, for good. Never the default bot. The roster
   * is read again after any attempt. Once Hermes says the bot is gone, a window that shows one of its chats moves to the default bot.
   */
  | { readonly do: 'deleteBot'; readonly bot: BotId }
  /** Whether Hermes has an image model to draw a picture with. false for a Hermes without the call. */
  | { readonly do: 'canGeneratePicture' }
  /** Whether Hermes can turn the composer's recordings into text, asked before the user records. */
  | { readonly do: 'speechToText' }
  /** A picture Hermes's image model draws from `prompt`: a PNG, JPEG or WebP data URL of at most `GENERATED_MAX_BYTES`. */
  | { readonly do: 'generatePicture'; readonly prompt: string }
  /** The pets Hermes lists, curated ones first, read on each ask. */
  | { readonly do: 'pets' }
  /** Every app Hermes can connect, with the account the window shows for each. `bot` null asks the socket's own profile. */
  | { readonly do: 'apps'; readonly bot: BotId | null }
  /** Starts browser sign-in for `slug`. `connectionId` set reconnects that account. */
  | { readonly do: 'connectApp'; readonly slug: string; readonly bot: BotId | null; readonly connectionId: string | null }
  /** The sign-in `connectApp` started. The window reads it until it settles. */
  | { readonly do: 'appSignIn'; readonly opId: string; readonly bot: BotId | null }
  /** Drops the account. The window reads the board again after. */
  | { readonly do: 'removeApp'; readonly connectionId: string; readonly bot: BotId | null }
  /** A pet's idle frame as a PNG data URL, or null when Hermes has none. `url` is the pet's `PetChoice.url`. */
  | { readonly do: 'petPicture'; readonly slug: string; readonly url: string | null }
  /**
   * The entries Hermes keeps in the home this socket was launched with, MEMORY.md then USER.md.
   * The calls take no profile, so this is that home's memory, which the default bot's menu edits.
   */
  | { readonly do: 'memory' }
  /** Replaces one entry. A save past the file's size cap is refused in the words Hermes sends. */
  | { readonly do: 'saveMemory'; readonly id: string; readonly text: string }
  /** Removes one entry. Hermes does not apply the size cap to a removal. */
  | { readonly do: 'removeMemory'; readonly id: string }
  /** The models a bot's chat could use, with no chat open. null: the socket's own profile, which a new bot copies its credentials from. */
  | { readonly do: 'botModels'; readonly bot: BotId | null }
  /**
   * The bot's default model, the models it could use and its backup, read with no chat open. The backup is the first of
   * the models Hermes tries when the default fails. A backup Hermes can't say leaves the rest of the answer whole.
   */
  | { readonly do: 'botModelSettings'; readonly bot: BotId }
  /** Sets the model the bot's new chats start on. Hermes may want a second yes first, usually for a costly model: send it again with `confirm`. */
  | { readonly do: 'setBotModel'; readonly bot: BotId; readonly model: ModelOption; readonly confirm?: true }
  /** The side tasks Hermes runs for `bot` (vision, compression, titles, any a plugin adds), each with where it sends its work. */
  | { readonly do: 'taskModels'; readonly bot: BotId }
  /**
   * Sets the model one side task uses for `bot`. null is Automatic: the task follows the bot's default model. Hermes may want a second
   * yes first, usually for a costly model: send it again with `confirm`.
   */
  | { readonly do: 'setTaskModel'; readonly bot: BotId; readonly task: string; readonly model: ModelOption | null; readonly confirm?: true }
  /** Puts every side task of `bot` back on Automatic. */
  | { readonly do: 'resetTaskModels'; readonly bot: BotId }
  /**
   * Makes `model` the bot's first backup and keeps the backups after it. null removes every backup. Hermes picks the
   * change up at the start of the next turn, in open chats too.
   */
  | { readonly do: 'setBotBackup'; readonly bot: BotId; readonly model: ModelOption | null }
  /**
   * A token that changes when the bot's config.yaml does, so a page that shows its command rules reads them again only then.
   * null: the socket's own profile.
   */
  | { readonly do: 'configStamp'; readonly bot: BotId | null }
  | { readonly do: 'describeBot'; readonly bot: BotId }
  /** The cron jobs this bot owns, paused ones included, read on each ask. */
  | { readonly do: 'listRoutines'; readonly bot: BotId }
  /** Answers the routine as Hermes holds it after a pause or a resume, and null after a delete. */
  | { readonly do: 'controlRoutine'; readonly bot: BotId; readonly routine: RoutineId; readonly action: RoutineAction }
  /** One step back through the bot's chats for what they made. Main reads it for a bot's Library, and keeps the items it names. */
  | { readonly do: 'readMade'; readonly bot: BotId; readonly step: number }
  /**
   * One save of the details dialog, then the roster is asked for again. `revision` is the one `describeBot` answered:
   * a rename refused because the name changed elsewhere since is a `conflict`.
   */
  | { readonly do: 'editBot'; readonly bot: BotId; readonly edit: BotEdit; readonly revision: number | null }
  /**
   * Turns one of the bot's skills on or off, sending Hermes the bot's whole disabled list as Hermes lists it now. The
   * library is read again after. `bot` null: the socket's own profile.
   */
  | { readonly do: 'setSkill'; readonly bot: BotId | null; readonly name: string; readonly enabled: boolean }
  /** A skill's SKILL.md. Hermes reads only the default bot's, so another bot's is `unsupported`. */
  | { readonly do: 'skillText'; readonly bot: BotId | null; readonly name: string }
  /** `data`: a PNG, JPEG or WebP as a data URL. The roster is asked for again after. */
  | { readonly do: 'setBotPicture'; readonly bot: BotId; readonly data: string }
  /** The roster is asked for again after. */
  | { readonly do: 'removeBotPicture'; readonly bot: BotId }
  /**
   * Hermes draws the bot a pet-style picture from its name and description and keeps it as the bot's picture. It carries no
   * picture: the bytes go from Hermes to Hermes. A picture set or removed while Hermes draws wins. The roster is asked for again after.
   */
  | { readonly do: 'drawBotPicture'; readonly bot: BotId }
  /** Hermes draws up to `PETS_PER_DRAW` pets from `idea` and keeps none. The hub holds each until a `useBotPet` names it. */
  | { readonly do: 'sketchBotPets'; readonly bot: BotId; readonly idea: PetIdea }
  /**
   * Makes `pet` the bot's picture. It carries no picture, as the hub reads a gallery pet's from Hermes and holds a drawn one's.
   * It wins over a pet Hermes is still drawing for the bot, as an upload does. The roster is asked for again after.
   */
  | { readonly do: 'useBotPet'; readonly bot: BotId; readonly pet: PetPick }
  /** The bot's picture as a data URL, or null for none. */
  | { readonly do: 'botPicture'; readonly bot: BotId }
  /** The password managers `bot` can use. Each change below answers them read again after it. */
  | { readonly do: 'passwordManagers'; readonly bot: BotId }
  /** Turns a manager on or off for `bot`. Off also locks it. */
  | { readonly do: 'usePasswordManager'; readonly bot: BotId; readonly manager: ManagerName; readonly use: boolean }
  /** Hermes drops the unlock after 30 idle minutes (agent/vault_backends/unlock.py:29) or on a lock, and the agent then asks for it again in the chat. */
  | { readonly do: 'unlockPasswordManager'; readonly bot: BotId; readonly manager: ManagerName; readonly password: string }
  | { readonly do: 'lockPasswordManager'; readonly bot: BotId; readonly manager: ManagerName }
  /** The tool servers `bot` has, with each one's state, or the launch profile's for null. Hermes reports a state only for the launch profile, so another bot's servers are mostly `idle`. */
  | { readonly do: 'toolServers'; readonly bot: BotId | null }
  /**
   * Adds the tool server to `bot`, tests it, and takes it out again when the test fails, so only a server that passed is kept.
   * A failed test answers ok with `tested` saying why. A refused add (a name that is taken, a command Hermes calls unsafe) is a refusal.
   */
  | { readonly do: 'addToolServer'; readonly bot: BotId | null; readonly setup: ServerSetup }
  /** Removing a server that is gone already is no refusal. A server a plugin provides is refused. */
  | { readonly do: 'removeToolServer'; readonly bot: BotId | null; readonly name: string }
  /** The plugins Hermes lists for `bot`, or for the launch profile for null, read on each ask. */
  | { readonly do: 'plugins'; readonly bot: BotId | null }
  /** Turns the plugin `key` names on or off for `bot`, or for the launch profile for null, and answers the plugins after. */
  | { readonly do: 'setPlugin'; readonly bot: BotId | null; readonly key: string; readonly enabled: boolean }
  /**
   * Installs and turns on the catalog plugin `name` for `bot`. Hermes looks the name up in its own copy of the catalog and installs it
   * at the commit the catalog pins, so Highwing never names a repository. A refused install answers Hermes's words.
   */
  | { readonly do: 'installPlugin'; readonly bot: BotId | null; readonly name: string }
  /**
   * The toolsets of `bot`, or of the launch profile for null, each on or off in that profile's config. A Hermes that cannot switch them
   * answers the older read, the toolsets of the chat `sessionId` names or, when it is null or a chat Hermes does not hold, of the launch
   * profile, with `locked` saying why none has a switch.
   */
  | { readonly do: 'tools'; readonly bot: BotId | null; readonly sessionId: SessionId | null }
  /**
   * Turns the toolset `name` on or off in the config of `bot`, or of the launch profile for null.
   */
  | { readonly do: 'setToolset'; readonly bot: BotId | null; readonly name: string; readonly enabled: boolean }
  /** Whether computer use is ready on the Hermes of `bot`, or of the launch profile for null, and which of its checks need a look. */
  | { readonly do: 'computerUse'; readonly bot: BotId | null }
  /** Has Hermes run `key`, the setup that installs what the toolset `toolset` needs, in the background. `toolsetSetup` reads its log. */
  | { readonly do: 'startToolsetSetup'; readonly bot: BotId | null; readonly toolset: string; readonly key: string }
  /** The log of the setup Hermes ran last, and whether it still runs. */
  | { readonly do: 'toolsetSetup'; readonly bot: BotId | null }
  /**
   * Makes the group chat, lists it in `groups` and shows it. The same draft sent again makes no second group: Hermes
   * answers a repeated id with the group it already made.
   */
  | { readonly do: 'createGroup'; readonly draft: GroupDraft }
  /**
   * Sets one of Hermes's own flags on the bot (`MARK_SETS`), so Hermes desktop and every machine agree. Saved only
   * when Hermes says so, and the roster shows the flag before this answers. Any attempt is followed by a fresh read
   * of the roster.
   */
  | { readonly do: 'markBot'; readonly bot: BotId; readonly mark: BotMark }
  /**
   * Files the bot under the section of that name, or under none for null. The section is written on the bot's own
   * Hermes record, so Hermes's other clients show it too. A name no bot is filed under makes a new section. Saved
   * and answered as `markBot` is.
   */
  | { readonly do: 'fileBot'; readonly bot: BotId; readonly section: string | null }
  /**
   * Files every bot of a section under `name`, which renames the section, or under none for null, which deletes it.
   * One write for each bot, stopping at the first one Hermes refuses. Sent again, it files the bots that are left.
   */
  | { readonly do: 'refileSection'; readonly section: string; readonly name: string | null }
  /**
   * Puts the bot just before or after another one in the order this computer keeps for this Hermes. Hermes is not
   * told, so it works while the link is down.
   */
  | { readonly do: 'placeBot'; readonly bot: BotId; readonly beside: BotId; readonly side: Side }
  /** As `placeBot`, for a section among the sections. */
  | { readonly do: 'placeSection'; readonly section: string; readonly beside: string; readonly side: Side }
  /** Reads the roster again. Hermes sends no event when a profile changes. */
  | { readonly do: 'refreshBots' }
  /** Mutes or unmutes the bot's notifications on this computer. Hermes is not told, so it works while the link is down. */
  | { readonly do: 'setBotMuted'; readonly bot: BotId; readonly muted: boolean }
  /**
   * true: marks the bot unread until the user opens it or marks it read. A window that already shows the bot's chat
   * does not read the mark. false: forgets the mark and every unread chat of the bot. Hermes is not told.
   */
  | { readonly do: 'setBotUnread'; readonly bot: BotId; readonly unread: boolean }
  /**
   * Says `text` to the group. `@handle` asks only those members, and no mention asks them all. A newer message keeps a
   * member's late reply out of the thread. Answers once Hermes has the message or refuses it, and the replies arrive in
   * `groupChat`. Refused while Hermes is not running group chats, and for text over 64 KB.
   */
  | { readonly do: 'sendToGroup'; readonly group: GroupId; readonly text: string }
  /** Stops every member's running turn in the group. */
  | { readonly do: 'stopGroup'; readonly group: GroupId }
  /** `name`: trimmed, 1 to `GROUP_NAME_MAX` characters. The row and the open group's top bar show it before this answers. */
  | { readonly do: 'renameGroup'; readonly group: GroupId; readonly name: string }
  /**
   * Hermes stops the group's running turns and deletes it with its messages, for good. It leaves `groups` before this
   * answers, and a window showing it moves to the bot it was opened over.
   */
  | { readonly do: 'deleteGroup'; readonly group: GroupId }
  /** Sets one of Hermes's switches for the chat, for every client that has it open. */
  | { readonly do: 'tune'; readonly sessionId: SessionId; readonly set: 'reasoning'; readonly on: boolean }
  /** YOLO: Hermes runs this chat's commands without asking. */
  | { readonly do: 'tune'; readonly sessionId: SessionId; readonly set: 'yolo'; readonly on: boolean }
  /** The bot's approval mode. It changes every chat the bot has, not only this one. */
  | { readonly do: 'tune'; readonly sessionId: SessionId; readonly set: 'approvals'; readonly to: ApprovalMode }
  /** Fast: the model's fast tier, from the next turn. Refused for a model that has none. */
  | { readonly do: 'tune'; readonly sessionId: SessionId; readonly set: 'fast'; readonly on: boolean }
  /** Set during a turn, it applies from the next. The new level shows in `tuning` when Hermes says it. */
  | { readonly do: 'tune'; readonly sessionId: SessionId; readonly set: 'effort'; readonly to: Effort | 'default' }
  | { readonly do: 'tune'; readonly sessionId: SessionId; readonly set: 'busy'; readonly to: BusyMode }
  /** Stops a background process of the chat. Hermes lists it as exited on the next read. */
  | { readonly do: 'killProcess'; readonly sessionId: SessionId; readonly processId: ProcessId }
  /** Stops one helper the agent started. Its end comes as Hermes's own `subagent.complete`, with status `interrupted`. */
  | { readonly do: 'stopHelper'; readonly sessionId: SessionId; readonly helperId: HelperId }
  /**
   * Presses a goal, loop, heartbeat or criterion button. Answers the words to show under the composer. An
   * action that starts a turn sends its message, as a slash command does.
   */
  | { readonly do: 'control'; readonly sessionId: SessionId; readonly action: ControlAction }
  /** The checkpoints Hermes took of the chat's folder before the agent changed it, newest first. */
  | { readonly do: 'checkpoints'; readonly sessionId: SessionId }
  /** What changed in the folder since `checkpoint`. */
  | { readonly do: 'checkpointDiff'; readonly sessionId: SessionId; readonly checkpoint: CheckpointId }
  /**
   * Puts the folder, or one file in it, back as it was at `checkpoint`. A whole folder also takes back the chat's
   * last turn, so the chat is read again, and is refused while a turn runs.
   */
  | { readonly do: 'restore'; readonly sessionId: SessionId; readonly checkpoint: CheckpointId; readonly scope: RestoreScope }
  /**
   * Puts this client's emoji on a settled turn's answer, for every client. The same emoji again, or `null`,
   * takes it off, and another emoji replaces it.
   */
  | { readonly do: 'react'; readonly sessionId: SessionId; readonly turn: TurnId; readonly emoji: string | null }
  /**
   * Takes the bot's screen from the agent, so the user can do a step only a person can, such as a sign-in. Input reaches
   * the screen from Highwing's live view alone until `handBack`. `bot` null: the profile the connection itself uses.
   */
  | { readonly do: 'takeControl'; readonly bot: BotId | null }
  | { readonly do: 'handBack'; readonly bot: BotId | null }
  /** Starts the bot's own screen on the machine Hermes runs on, which `computer_use` needs where that machine has no display. */
  /** Asks Hermes again what the bot's screen needs, which changes with nothing to tell Highwing: programs installed by hand, memory freed. */
  | { readonly do: 'checkScreen'; readonly bot: BotId | null }
  | { readonly do: 'startScreen'; readonly bot: BotId | null }
  /** Has Hermes install the programs its screen needs, with the machine's package manager. Hermes asks for the sudo password when it needs one. */
  | { readonly do: 'installScreen'; readonly bot: BotId | null }
  /** Answers the `screenAsk` topic's request. `password` null: none is given, and Hermes cancels the install. */
  | { readonly do: 'answerScreenAsk'; readonly requestId: RequestId; readonly password: string | null }
  /** Retry: dial now. Start: dial now and let Hermes start its gateway. The only way a dial after launch starts it. */
  | { readonly do: 'reconnect'; readonly start: boolean }

/**
 * `send`, `start` and `compress` answer the words to show under the composer: a command's output or note, or
 * `null` for none. `answer` says where the words of a denial went, and nothing for any other reply.
 */
export type ResultOf<C extends Command> =
  C extends { do: 'open' } ? SessionId | null
  : C extends { do: 'send' | 'start' | 'compress' | 'control' } ? string | null
  : C extends { do: 'export' } ? Exported
  : C extends { do: 'branch' } ? SessionId
  : C extends { do: 'versions' } ? ChatVersions
  : C extends { do: 'readMessages' } ? MessagesRead
  : C extends { do: 'answer' } ? Told | undefined
  : C extends { do: 'models' | 'botModels' } ? ModelMenu
  : C extends { do: 'createBot' | 'createFromTemplate' } ? BotCreated
  : C extends { do: 'botModelSettings' } ? BotModelSettings
  : C extends { do: 'setBotModel' | 'setTaskModel' } ? ModelSaved
  : C extends { do: 'taskModels' } ? readonly TaskModel[]
  : C extends { do: 'describeBot' } ? BotDetails
  : C extends { do: 'skillText' } ? string
  : C extends { do: 'listRoutines' } ? readonly Routine[]
  : C extends { do: 'controlRoutine' } ? Routine | null
  : C extends { do: 'readMade' } ? MadeRead
  : C extends { do: 'botPicture' | 'petPicture' } ? string | null
  : C extends { do: 'canGeneratePicture' | 'canDeleteBots' } ? boolean
  : C extends { do: 'speechToText' } ? SpeechToText
  : C extends { do: 'deleteBot' } ? BotDeleted
  : C extends { do: 'generatePicture' | 'retitle' } ? string
  : C extends { do: 'pets' } ? readonly PetChoice[]
  : C extends { do: 'drawBotPicture' } ? PetDrawn
  : C extends { do: 'sketchBotPets' } ? readonly PetSketch[]
  : C extends { do: 'apps' } ? AppsBoard
  : C extends { do: 'connectApp' | 'appSignIn' } ? AppSignIn
  : C extends { do: 'memory' } ? readonly MemoryEntry[]
  : C extends { do: 'configStamp' } ? string
  : C extends { do: 'markBot' | 'fileBot' | 'refileSection' | 'placeBot' | 'placeSection' } ? Marked
  : C extends { do: 'passwordManagers' | 'usePasswordManager' | 'unlockPasswordManager' | 'lockPasswordManager' } ? BotManagers
  : C extends { do: 'toolServers' | 'removeToolServer' } ? readonly ToolServer[]
  : C extends { do: 'addToolServer' } ? Added
  : C extends { do: 'plugins' } ? readonly Plugin[]
  : C extends { do: 'setPlugin' } ? PluginSwitched
  : C extends { do: 'installPlugin' } ? PluginInstalled
  : C extends { do: 'tools' } ? ToolsetsRead
  : C extends { do: 'setToolset' } ? ToolsetSwitched
  : C extends { do: 'computerUse' } ? ComputerUseStatus
  : C extends { do: 'toolsetSetup' } ? SetupRun
  : C extends { do: 'pickModel' } ? ModelConfirm | null
  : C extends { do: 'contextBreakdown' } ? ContextBreakdown
  : C extends { do: 'accountUsage' } ? AccountReport
  : C extends { do: 'completePath' } ? readonly PathMatch[]
  : C extends { do: 'checkpoints' } ? Checkpoints
  : C extends { do: 'checkpointDiff' } ? CheckpointDiff
  : C extends { do: 'restore' } ? Restored
  : void

/** One remembered entry. `id` is Hermes's node id. `file` is which of the two memory files holds the text. */
export interface MemoryEntry {
  readonly id: string
  readonly file: 'MEMORY.md' | 'USER.md'
  readonly text: string
}

export type ExportFormat = 'md' | 'json' | 'html'
export const EXPORT_FORMATS: readonly ExportFormat[] = ['md', 'json', 'html']

/** A rendered chat and the file name Hermes suggests for it. */
export interface Exported { readonly filename: string; readonly content: string }

/** What Hermes offers this chat. `options` empty: nothing is set up. `fallback`: the model Hermes names for it. */
export interface ModelMenu { readonly options: readonly ModelOption[]; readonly fallback: ModelRef | null }

/** A bot's models as its config holds them. `main`: the model new chats start on, null when Hermes names none. */
export interface BotModelSettings { readonly options: readonly ModelOption[]; readonly main: ModelRef | null; readonly backup: Backup }

/** The first model Hermes tries when the default fails, and how many it would try after that one. */
export type Backup =
  | { readonly state: 'none' }
  | { readonly state: 'set'; readonly model: ModelRef; readonly more: number }
  /** Hermes couldn't say, in `words`. */
  | { readonly state: 'unknown'; readonly words: string }

/** `confirm`: Hermes's words asking for a second yes. Nothing was saved. */
export type ModelSaved = { readonly saved: true } | { readonly saved: false; readonly confirm: string }

/** Hermes wants a second yes before it switches, usually for a costly model. Nothing changed yet. */
export interface ModelConfirm { readonly token: string; readonly message: string }

/** What fills a chat's context window, read when asked for. `max` is 0 when Hermes has not sized the window yet. */
export interface ContextBreakdown extends ContextFill {
  readonly model: string | null
  /** In Hermes's display order. Their tokens are estimates and need not add up to `used`. */
  readonly categories: readonly { readonly id: string; readonly label: string; readonly tokens: number }[]
}

/** `off`: Hermes keeps no checkpoints for this chat. */
export type Checkpoints = { readonly kept: 'off' } | { readonly kept: 'on'; readonly items: readonly Checkpoint[] }
/** `at`: when it was taken, as git's ISO 8601 date. `reason`: why Hermes took it, such as the tool about to change the folder. */
export interface Checkpoint { readonly id: CheckpointId; readonly at: string | null; readonly reason: string }

/** Patch text as git prints it, which Hermes cuts at 4000 characters, and git's summary of it. */
export interface CheckpointDiff { readonly stat: string; readonly patch: string }

/** `folder` keeps files the user edited since the checkpoint unless `edits` is `overwrite`. */
export type RestoreScope = { readonly kind: 'folder'; readonly edits: 'keep' | 'overwrite' } | { readonly kind: 'file'; readonly path: string }

/**
 * What a restore did. `files`: what it put back, null when Hermes did not list them. `kept`: files the user edited
 * since the checkpoint, left as they are. `lastTurn`: whether the chat's last turn was taken back with it.
 */
export interface Restored { readonly files: readonly string[] | null; readonly kept: readonly string[]; readonly lastTurn: 'removed' | 'kept' }

/** A command that could not be carried out. A value, not an exception, so it crosses IPC unchanged. */
export interface Refusal {
  /** `unset`: Hermes has the feature, but its machine has nothing set up to do it, such as no speech-to-text provider. */
  readonly kind: 'offline' | 'not-attached' | 'stale' | 'conflict' | 'rejected' | 'unsupported' | 'unset'
  /** Plain words for the user. */
  readonly message: string
  /** Hermes's own words behind `message`, for whoever sets that Hermes up. */
  readonly detail?: string
  /** The field of the request Hermes refused, so a form shows the reason under it. `members`: the bots of a new group chat. */
  readonly field?: 'name' | 'members'
}
/** Whether a Hermes can turn speech into text. `unknown`: it doesn't say before a recording. */
export type SpeechToText = 'ready' | 'unset' | 'unknown'
/** What the composer heard, for Hermes to turn into text. `mime` is the recorder's own, such as `audio/webm;codecs=opus`. */
export interface Recording { readonly mime: string; readonly audio: Uint8Array }

export type Outcome<T = void> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal }
