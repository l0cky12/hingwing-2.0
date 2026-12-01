/** `@highwing/hermes/domain`: what the renderer and `@highwing/thread` may import. Types, pure selectors, and the tables that name a target and its failures. */
export type * from './session'
export { RECOMMENDED, STANDING_WORDS, betterAccount, standingOf, standingOfTarget, type AppAccount, type AppEntry, type AppSignIn, type AppStanding, type AppsBoard } from './apps'
export {
  asksOf, BOT_TEMPLATES, cronOf, isRunTime, personaStart, scheduleWords, TEMPLATE_TOOLSETS, templatePlan, timeWords, toolWords, TOOLSET_WORDS, type BotTemplate, type BotTemplateId, type SetupStep, type TemplateAnswers, type TemplateAsk,
  type TemplatePlan, type TemplateToolset
} from './bot-templates'
export { CONNECTOR_FILTERS, connectorsView, type ConnectorCard, type ConnectorFilter, type ConnectorShelf, type ConnectorsQuery, type ConnectorsSection, type ConnectorsView } from './connectors'
export { APPROVAL_MODES, APPROVAL_WORDS, EFFORTS, PLAIN_CONTROLS, reissues } from './session'
export {
  EXPORT_FORMATS, type Backup, type BotModelSettings, type Checkpoint, type CheckpointDiff, type Checkpoints, type Command, type ContextBreakdown, type ExportFormat, type Exported, type MemoryEntry, type ModelConfirm, type ModelMenu, type ModelSaved, type Outcome as CommandOutcome, type Recording, type Refusal, type Restored, type RestoreScope,
  type ResultOf, type SpeechToText, type AccountReport
} from './command'
export { activityOf, turnActivityOf, type Activity, type TurnActivity } from './reduce'
export { offeredBy, sendPlan, type SendPlan } from './queue'
export { slashLineOf, type SlashCatalog, type SlashEntry } from './slash'
export { quoteOf, withQuote, type Quote, type QuoteFrom } from './quote'
export {
  BOT_MARKS, BOT_TONES, botsIn, canonicalBotId, DELETE_BOT_MS, FACE_COLOR_NAMES, FACE_SHAPES, GENERATED_MAX_BYTES, homeBotOf, isPetSlug, MARK_SETS, parseBotDeleted, PETS_PER_DRAW, PICTURE_MAX_BYTES, PICTURE_RULE, pictureDataUrlOf, pictureTypeOf, profilePath, PROFILES_PATH, rosterOf, shownUnasked, type AvatarTone, type Bot, type BotCreated, type BotDeleted, type BotDetails, type BotDraft, type BotEdit, type BotFacts, type BotFlag, type BotId, type BotMark, type Bots, type BotSection, type BotTone, type FaceColor, type FaceShape, type Marked, type PetChoice, type PetDrawn, type PetIdea, type PetPick, type PetSketch, type PetSketchId, type PictureType, type Roster
} from './bots'
export type { Added, Header, ServerSetup, ServerState, Tested, ToolServer } from './tool-servers'
export type { PathMatch } from './path'
export { isManagerName, MANAGER_NAMES, MANAGERS, type BotManagers, type FirstTime, type Manager, type ManagerFacts, type ManagerName, type ManagerState } from './passwords'
export { CATALOG_TIERS, parsePluginCatalog, pluginsView, type CatalogPlugin, type CatalogTier, type Plugin, type PluginInstalled, type PluginsView, type PluginSwitched } from './plugins'
export {
  COMPUTER_USE, computerUseHint, computerUseLine, CUA_DRIVER, parseComputerUseStatus, parseSetupRun, setupSucceeded, type ComputerUseStatus, type DoctorCheck, type SetupRun
} from './computer-use'
export { parseBotToolsets, toolsetPath, TOOLSETS_PATH, webNote, type Toolset, type ToolsetsRead, type ToolsetSwitched } from './toolsets'
export { parseTaskModels, SET_MODEL_PATH, TASK_MODELS_PATH, type TaskModel, type TaskRoute } from './task-models'
export type { Skill, SkillLibrary } from './skills'
export { ROUTINE_ACTIONS, type Routine, type RoutineAction, type RoutineId } from './routines'
export { mentionedBots, mentionOf, typedMention } from './mention'
export type { Job, JobId } from './jobs'
export { EDIT_MS, jobPath, ranOf, requestOf, rescheduleBody, RUN_NOW_MS, SCHEDULE_MAX, triggerPath, type Edited, type Ran, type RoutineEdit } from './routine-edits'
export { NO_REASON, parseRoutineRuns, RUNS_SHOWN, runsPath, type RoutineRun, type RunOutcome } from './runs'
export type { Relay, RelayDesk, RelayId, RelayState } from './relay'
export { shownBot, shownChat, shownGroup, type ChatRef, type OpenChat, type Shown, type ShownGroup, type Unstarted } from './open'
export {
  GROUP_NAME_MAX, GROUP_SIZE, groupIdFor, isGroupId, seatsFor, type Answering, type GroupChat, type GroupDraft, type GroupEvent, type GroupId, type GroupMember, type GroupRow, type Groups, type MemberId
} from './groups'
export { holdsEdit, parseCommandRules, RAW_RULES_PATH, RULE_KINDS, RULE_ORDER, RULES_PATH, ruleOf, withEdit, type CommandRules, type RuleEdit, type RuleKind } from './rules'
export { BOARD_PATH, isTaskId, parseTaskBoard, parseTaskChat, taskPath, type TaskBoard, type TaskCard, type TaskChat, type TaskColumn } from './tasks'
export {
  botMemoryOf, MEMORY_CAPS_PATH, MEMORY_GRAPH_PATH, memoryEntryPath, NO_MEMORY_CAPS, parseMemoryCaps, parseMemoryEntry, parseMemoryGraph, pythonStrip, type BotMemory, type MemoryCaps, type MemoryCard, type MemoryFile, type MemoryFileName
} from './memory'
export type { PaneAsk } from './pane'
export { faceOf, NO_STATUS, NOTHING_UNREAD, openedBot, sameStatuses, statusesOf, statusIn, unreadAfter, withUnread, type BotActivity, type BotStatus, type BotStatuses, type Busy, type BusyChats, type ChatBusy, type Unread, type UnreadChat } from './activity'
export type { FoundMessage, MessagesRead } from './messages'
export { fileNameOf, LIBRARY_STEP_CHATS, type ChatMade, type FarFile, type LibraryItem, type LibraryItemId, type LibraryRead, type MadeRead, type MadeRow, type OnHermes, type OnWeb } from './library'
export { AUTO_START_PATH, autoStartPatch, NO_SCREEN_USE, parseAutoStart } from './screen'
export type { Control, InstallFailure, Screen, ScreenAsk, ScreenSetup, ScreenUse, ScreenView } from './screen'
export { label as versionLabel, type ChatVersions, type Landing, type Version, type Versions } from './versions'
export { hermesVersionOf, type About, type HermesRelease } from './about'
export { modelViewOf, sameModel, type ModelView } from './model'
export { CF_ACCESS_ID, CF_ACCESS_SECRET, parseProxyHeaders, proxyHeadersFor, proxyHeadersOf, proxyProblemWords, type ParsedProxy, type ProxyChange, type ProxyForm, type ProxyHeader, type ProxyHeaders, type ProxyPlace, type ProxyProblem } from './proxy'
export { CHECK_FAILURES, STEP_WORDS, URL_FAILURES, URL_PROBLEMS, byKind, failureOf, firstStep, gatewayHost, isPlainHttp, machineOf, onThisComputer, parseGatewayUrl, hostPart, parseSshHost, sameTarget, targetOf, type CheckFailure, type CheckStep, type Failure, type GatewayUrl, type ParsedUrl, type SetupFailure, type SshHost, type Target, type UrlFailure, type UrlProblem } from './reach'
export { PICK_MODES, currentServer, hermesName, isPrivateHost, nextServers, rankWays, serverName, serversOf, wayLabel, type PickMode, type Server, type ServerEdit, type ServerId, type Servers, type Timed, type WayLabel } from './servers'
