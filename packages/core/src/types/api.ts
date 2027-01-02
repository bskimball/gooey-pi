import type { RightDockLayout, RightDockNewSessionPolicy, SavedRightDockLayout } from '../right-dock-layout'
import type {
  LiveHarnessApplyResult,
  LiveHarnessReloadSkillsResult,
  LiveHarnessStatus,
} from '../live-harness'
export type {
  LiveHarnessApplyResult,
  LiveHarnessChangeKind,
  LiveHarnessPhase,
  LiveHarnessReloadSkillsResult,
  LiveHarnessRollbackNotice,
  LiveHarnessStatus,
} from '../live-harness'
import type { BrowserSourceHint, BrowserSourceResult } from '../browser/source'
export type { BrowserSourceHint, BrowserSourceResult } from '../browser/source'
import type {
  DesignAssetPayload,
  DesignBridgeEvent,
  DesignBoardBundle,
  DesignBoardDocument,
  DesignBundle,
  DesignExportFormat,
  DesignExportResult,
  DesignFrameLayout,
  DesignPreset,
  DesignState,
  DesignWorkspaceInfo,
} from '../design'
export type {
  DesignArtboardMeta,
  DesignAssetPayload,
  DesignBridgeEvent,
  DesignBoardBundle,
  DesignBoardDocument,
  DesignBundle,
  DesignExportFormat,
  DesignExportResult,
  DesignFrameDiagnostics,
  DesignBoardElement,
  DesignFrameKind,
  DesignFrameLayout,
  DesignPin,
  DesignPreset,
  DesignPresetInfo,
  DesignRect,
  DesignSelection,
  DesignState,
  DesignToken,
  DesignWorkspaceInfo,
  DesignWorkspaceManifest,
} from '../design'
import type {
  SaveWidgetInput,
  WidgetBridgeEvent,
  WidgetBundle,
  WidgetListing,
  WidgetState,
} from '../widgets'
export type {
  SaveWidgetInput,
  WidgetBridgeEvent,
  WidgetBundle,
  WidgetListing,
  WidgetManifest,
  WidgetPostMessage,
  WidgetRecord,
  WidgetScope,
  WidgetState,
} from '../widgets'

/**
 * Session partition shared by the in-app browser webviews. The renderer's
 * webview attribute must match the main process's will-attach-webview gate
 * exactly, or webview attach is silently blocked.
 */
export const BROWSER_PARTITION = 'persist:apex-browser'

export interface ApexExtensionTool {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  execute(
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
    onUpdate?: unknown,
    ctx?: unknown,
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; details?: unknown; isError?: boolean }>
}

export interface ApexExtensionApi {
  registerTool(tool: ApexExtensionTool): void
}

export type ThemeMode = 'system' | 'light' | 'dark'
export const WORKSPACE_VIEWS = ['session', 'projects', 'activity', 'scheduled', 'plugins', 'settings', 'quota'] as const
export type WorkspaceView = (typeof WORKSPACE_VIEWS)[number]
export const INSPECTOR_TABS = ['summary', 'specialists', 'changes', 'browser', 'design', 'widgets', 'files', 'editor'] as const
export type InspectorTab = (typeof INSPECTOR_TABS)[number]

export interface DesktopUiLayoutSnapshot {
  view: WorkspaceView
  inspectorOpen: boolean
  inspectorTab: InspectorTab
  inspectorExpanded: boolean
  sidebarOpen: boolean
  terminalOpen: boolean
  settingsSection?: string
  activeSessionFile?: string
}

export interface DesktopUiCommand {
  requestId: string
  sessionFile?: string
  action: 'get' | 'set'
  view?: WorkspaceView
  inspectorOpen?: boolean
  inspectorTab?: InspectorTab
  inspectorExpanded?: boolean
  sidebarOpen?: boolean
  terminalOpen?: boolean
  settingsSection?: string
  reason?: string
}

export interface DesktopUiCommandResult {
  requestId: string
  applied: boolean
  reason?: string
  layout?: DesktopUiLayoutSnapshot
}
export type SessionStatus = 'idle' | 'running' | 'waiting' | 'complete' | 'failed' | 'unknown'

export const HARNESS_IDS = ['pi', 'native'] as const
export type RuntimeHarnessId = (typeof HARNESS_IDS)[number]
export type HarnessId = RuntimeHarnessId

/** Described in `native-engines.ts`. Order is the order engines are listed and probed in. */
export const NATIVE_EXTERNAL_ENGINE_IDS = ['codex-app-server', 'antigravity-acp', 'claude-agent-sdk'] as const
export const NATIVE_ENGINE_IDS = ['pi', ...NATIVE_EXTERNAL_ENGINE_IDS] as const
export type CustomAcpEngineId = `acp-${string}`
export type NativeEngineId = (typeof NATIVE_ENGINE_IDS)[number] | CustomAcpEngineId

export interface CustomAcpProvider {
  id: string
  name: string
  command: string
  args: readonly string[]
  env?: Record<string, string>
  defaultModel?: string
  enabled: boolean
}

export interface CustomAcpProbe {
  ok: boolean
  agentName?: string
  agentVersion?: string
  models?: string[]
  error?: string
}
export type NativeExternalEngineId = Exclude<NativeEngineId, 'pi'>

export type NativeEngineDaemonState = 'idle' | 'starting' | 'ready' | 'restarting' | 'stopping' | 'stopped' | 'failed'

export interface NativeEngineStatus {
  id: NativeExternalEngineId
  label: string
  defaultModel: string
  available: boolean
  executablePath: string | null
  daemonState: NativeEngineDaemonState
  activeThreads: number
  lastError?: string | null
}

export interface NativeHarnessStatusSnapshot {
  engines: Record<NativeExternalEngineId, NativeEngineStatus>
}

export interface NativeRelayRequest {
  cwd: string
  targetEngine: NativeExternalEngineId
  model?: string
  thinking?: string
  fast?: boolean
  goal: string
  summary?: string
  sourceEngine?: NativeEngineId
  includeGitDiff?: boolean
}

export interface NativeRelayResult {
  runtime: RuntimeInfo
  packetBytes: number
  changedFiles: number
}

export interface HarnessStatus {
  path: string | null
  version: string | null
  problem?: {
    path: string
    reason: string
  }
}

export interface AppMeta {
  version: string
  platform: NodeJS.Platform
  homeDir: string
  harnesses: Record<HarnessId, HarnessStatus>
}

export type ApplicationMenuName = 'file' | 'edit' | 'view' | 'window' | 'help'

export type AppUpdatePhase = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error' | 'unsupported'

export interface AppUpdateState {
  phase: AppUpdatePhase
  version?: string
  percent?: number
  message?: string
}

export interface DiscoveredProjectScript {
  source?: 'apex.json'
  kind?: 'run' | 'task' | 'service'
  runOnWorktreeCreate?: boolean
  previewUrl?: string
  autoOpenPreview?: boolean
  name: string
  command: string
}

export interface ProjectScripts {
  setup: string
  run: string
  /** Exact setup command most recently started for this project. */
  setupLastRun?: string
  /** Missing while the latest setup command is running or was interrupted. */
  setupLastExitCode?: number
}

export interface ProjectRepositorySummary {
  name: string
  path: string
  relativePath: string
  isPrimary: boolean
  isExtraFolder: boolean
  branch?: string
}

export interface ProjectRecord {
  extraFolders?: string[]
  repositories?: ProjectRepositorySummary[]
  id: string
  /** Harness view of a shared workspace grant. */
  harness: HarnessId
  name: string
  path: string
  folders: string[]
  primaryFolder: string
  pinned: boolean
  createdAt: string
  lastOpenedAt: string
  sessionCount: number
  gitBranch?: string
  inferred?: boolean
  readOnly?: boolean
  scripts?: ProjectScripts
  apexConfig?: {
    iconPath?: string
    defaultCheckoutStrategy?: CheckoutStrategy
    worktreeSetupCommands: string[]
    worktreeTeardownCommands: string[]
    ignorePaths: string[]
  }
  discoveredScripts?: DiscoveredProjectScript[]
}

export interface SessionRecord {
  id: string
  /** Agent harness that owns this session; populated by the owning session service. */
  harness: HarnessId
  filePath: string
  projectPath: string
  title: string
  createdAt: string
  updatedAt: string
  lastUserMessageAt?: string
  status: SessionStatus
  model?: string
  provider?: string
  thinkingLevel?: string
  behaviorMode?: string
  depth: number
  /** App-owned presentation role; it does not grant runtime capabilities. */
  role?: 'coordinator'
  pinned?: boolean
  unread?: boolean
  /** Monotonic renderer lifecycle revision used to distinguish attention events. */
  eventRevision?: number
  /** Lifecycle revision that authored the current status; absent when the catalog owns it. */
  statusEventRevision?: number
  preview?: string
  archived?: boolean
  syncRevision?: number
}

export interface PromptImage {
  type: 'image'
  mimeType: string
  data: string
}

export type WorkspaceVideoMimeType = 'video/mp4' | 'video/webm' | 'video/quicktime'

export interface WorkspaceMediaAsset {
  type: 'video'
  url: string
  mimeType: WorkspaceVideoMimeType
  size: number
}

export interface BrowserAnnotationRect {
  x: number
  y: number
  width: number
  height: number
}

/** Element info captured from the embedded browser page. Every field is untrusted page data: bounded on capture, rendered as plain text only. */
export interface BrowserAnnotationElement {
  /** Distinguishes repeated user captures of the same DOM element. */
  captureId?: string
  selector: string
  tagName: string
  id: string
  classes: string[]
  text: string
  href?: string
  src?: string
  component?: string
  sourceHint?: BrowserSourceHint
  rect: BrowserAnnotationRect
  preview?: PromptImage
}

export interface BrowserAnnotation {
  id: string
  tabId?: string
  comment: string
  element: BrowserAnnotationElement
  source?: BrowserSourceResult
  preview?: PromptImage
  pageUrl: string
  pageTitle: string
  /** True once the page navigated away after capture: the live marker is gone but the captured info remains valid. */
  stale: boolean
  createdAt: number
}

export type ApexCompactionReason = 'manual' | 'threshold' | 'overflow' | 'requested'
export type ApexCompactionStatus = 'running' | 'done' | 'failed' | 'cancelled'
export type ApexCompactionOutcome = 'failed' | 'cancelled' | 'skipped'

export type MessagePart =
  | { type: 'text'; partId?: string; text: string }
  | { type: 'thinking'; partId?: string; text: string }
  | { type: 'toolCall'; partId?: string; id?: string; name: string; args?: unknown; title?: string; startedAt?: number }
  | {
      type: 'toolResult'
      partId?: string
      toolCallId?: string
      name?: string
      text: string
      images?: Array<{ type: 'image'; partId?: string; mimeType?: string; data?: string; dataTruncated?: boolean }>
      isError?: boolean
      streaming?: boolean
      interrupted?: boolean
      details?: unknown
      completedAt?: number
      durationMs?: number
    }
  | { type: 'agentMessage'; partId?: string; text: string; agentName?: string }
  | { type: 'image'; partId?: string; mimeType?: string; data?: string; dataTruncated?: boolean }
  | {
      type: 'compaction'
      partId?: string
      status: ApexCompactionStatus
      reason?: ApexCompactionReason
      outcome?: ApexCompactionOutcome
      tokensBefore?: number
      firstKeptEntryId?: string
      summary?: string
      error?: string
      customInstructions?: string
      willRetry?: boolean
    }

export interface TranscriptMessage {
  id: string
  role: 'user' | 'assistant' | 'agent' | 'goal' | 'tool' | 'system'
  /** Renderer-local steering lifecycle. Persisted transcripts remain harness-owned. */
  steerState?: 'accepted' | 'read'
  /** Lightweight renderer-only boundary showing where an accepted steer was consumed. */
  kind?: 'steer-read-marker'
  timestamp?: string | number
  agentName?: string
  fromSessionId?: string
  handoffId?: string
  isHandoffReply?: boolean
  startedAt?: string | number
  completedAt?: string | number
  /** Latest assistant attempt failure, separate from response content. */
  errorMessage?: string
  parts: MessagePart[]
  streaming?: boolean
}

export interface ApexContextUsage {
  tokens: number | null
  contextWindow: number
  percent: number | null
}

export interface SessionUsageTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
}

/** Cumulative cost and token totals for the in-context session, as reported by get_session_stats. */
export interface SessionUsage {
  /** USD cost summed from catalog pricing; null when the harness reports none. */
  cost: number | null
  tokens?: SessionUsageTokens
}

export type NativePermissionMode = 'full' | 'supervised'

export interface RuntimeInfo {
  runtimeId: string
  harness: HarnessId
  /** Underlying execution engine when backed by a direct native daemon. */
  engine?: NativeEngineId
  /** Per-thread permission mode for Native runtimes ('full' autonomous by default). */
  permissionMode?: NativePermissionMode
  sessionId?: string
  sessionFile?: string
  cwd: string
  isStreaming: boolean
  sessionActions?: SessionActionSnapshot
  isCompacting?: boolean
  model?: { provider?: string; id?: string; name?: string } | null
  /** Renderer-local notice; never persisted or used to update the model picker. */
  executingModel?: { provider?: string; id: string; label: string; isFallback: true } | null
  thinkingLevel?: string
  availableThinkingLevels?: ApexThinkingLevel[]
  fastModeSupported?: boolean
  imageInputSupported?: boolean
  fastModeAvailable?: boolean
  serviceTier?: ApexServiceTier
  contextUsage?: ApexContextUsage
  sessionUsage?: SessionUsage
}

export const APEX_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ApexThinkingLevel = (typeof APEX_THINKING_LEVELS)[number]
export const APEX_THINKING_LABELS: Record<ApexThinkingLevel, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'xhigh',
  max: 'Max',
}
export type ApexServiceTier = 'auto' | 'default' | 'flex' | 'scale' | 'priority' | null
export type ProviderAuthMethod = 'oauth' | 'api_key' | 'external'

export interface ApexModelDescriptor {
  key: string
  provider: string
  id: string
  name: string
  reasoning: boolean
  input: Array<'text' | 'image'>
  contextWindow: number
  maxTokens: number
  availableThinkingLevels: ApexThinkingLevel[]
  fastModeSupported: boolean
  available: boolean
  /** Apex visibility policy for this harness; absent catalogs predate per-model controls. */
  enabled?: boolean
}

export interface ApexProviderDescriptor {
  id: string
  name: string
  authMethod: ProviderAuthMethod
  configured: boolean
  modelCount: number
  availableModelCount: number
  enabled: boolean
}

export interface ApexModelCatalog {
  apexVersion: string
  refreshedAt: string
  models: ApexModelDescriptor[]
  providers: ApexProviderDescriptor[]
  warning?: string
}

export interface ApexEventEnvelope {
  harness?: HarnessId
  runtimeId: string
  event: Record<string, unknown>
  sequence?: number
}

export interface NativeTaskRequest {
  taskId: string
  parentSessionFile: string
}

export interface NativeRetryRequest extends NativeTaskRequest {
  modelOverride?: string
  thinkingOverride?: string
}

export interface SpecialistActivity {
  lastActivityAt?: number
  /** Present for Apex delegations checked against the native manager. */
  nativeConfirmed?: boolean
  retriedBy?: string
  retryOf?: string
}

/** One sub-agent a session delegated to, as the main process reads it from the session's task_* receipts. */
export interface SpecialistRosterEntry extends SpecialistActivity {
  thinking?: string
  cwd?: string
  id: string
  /** Process-local RPC handle, for display only. */
  taskId?: string
  agent: string
  mission: string
  status: 'running' | 'waiting' | 'done' | 'error' | 'stopped' | 'closed'
  /** Last activity the parent recorded for a live worker. */
  activity?: string
  model?: string
  sessionFile?: string
  instanceId?: string
  generation?: number
}

export interface SpecialistRosterChange {
  /** The session path exactly as the window passed it to `specialists.track`. */
  filePath: string
  specialists: SpecialistRosterEntry[]
}

export interface SpecialistWorkerChange {
  /** The worker transcript path exactly as the window passed it to `specialists.watchWorkers`. */
  workerFile: string
}

export interface SessionChangeEvent {
  filePath?: string
  /** Harness whose session catalog changed; absent events predate harness scoping. */
  harness?: HarnessId
}

export interface SkillRecord {
  id: string
  name: string
  description: string
  kind: 'skill' | 'extension' | 'prompt' | 'package' | 'mcp'
  location: 'bundled' | 'user' | 'project' | 'system'
  path?: string
  enabled: boolean
  icon?: string
  source?: string
  /** MCP server ids this package exists to bridge. Used to collapse duplicate capability rows. */
  associatedMcpServers?: string[]
  associatedPackageSource?: string
  /** Exact bounded map key used only for definition removal; never rendered as display copy. */
  definitionKey?: string
  /** False when an external definition key cannot be represented safely by the app removal API. */
  definitionRemovalAvailable?: boolean
  availability?: {
    available: boolean
    detail: string
    actionUrl?: string
  }
}

export interface PluginWarning {
  scope: 'user' | 'project'
  path: string
  message: string
}

export interface PluginCatalog {
  skills: SkillRecord[]
  warnings: PluginWarning[]
}

export type McpConnectionInput = {
  name: string
  scope: 'user' | 'project'
  projectPath?: string
} & (
  | { type: 'http'; url: string; auth?: 'none' | 'oauth' | 'bearer'; bearerTokenEnvVar?: string }
  | { type: 'stdio'; command: string; args?: string[] }
)

export interface McpStateInput {
  name: string
  scope: 'user' | 'project'
  projectPath?: string
  enabled: boolean
}

export interface SkillStateInput {
  skillId: string
  skillPath?: string
  scope: 'user' | 'project'
  projectPath?: string
  enabled: boolean
}

export interface CapabilityMutationInput {
  kind: 'package' | 'mcp'
  action: 'enable' | 'disable' | 'remove'
  name: string
  /** Exact bounded MCP map key for definition-only removal. */
  definitionKey?: string
  source?: string
  scope: 'user' | 'project'
  projectPath?: string
}

export interface ExtensionInstallInput {
  source: string
  scope: 'user' | 'project'
  projectPath?: string
}

export interface EffectiveCapability { capability: string; filename: string; present: boolean }
export interface EffectiveInstructionSource { scope: 'project' | 'parent' | 'user'; kind: 'AGENTS.override.md' | 'AGENTS.md' | 'AGENTS.MD' | 'CLAUDE.md' | 'CLAUDE.MD' | 'SYSTEM.md'; path: string; bytes: number }
export interface EffectiveSkillDir { path: string; count: number }
/** Metadata about what a run in a project will load; never file contents. */
export interface EffectiveRunConfig { injectedCapabilities: EffectiveCapability[]; instructionSources: EffectiveInstructionSource[]; skillDirs: EffectiveSkillDir[] }

export interface RuntimeOwnerView { app: 'desktop' | 'vscode'; label: string; sessions: string[] }

export interface ProjectFileEntry { path: string; type: 'file' | 'directory' }
export interface ProjectFileListing { entries: ProjectFileEntry[]; skipped: number }

export interface GitWorktree {
  path: string
  name: string
  branch?: string
  head: string
  current: boolean
  detached: boolean
}

export const CHECKOUT_STRATEGIES = ['worktree', 'branch'] as const
export type CheckoutStrategy = (typeof CHECKOUT_STRATEGIES)[number]

export interface LocalGitBranch {
  name: string
  current: boolean
}

export type CheckoutCatalog =
  | { strategy: 'worktree'; activePath: string; checkouts: GitWorktree[] }
  | { strategy: 'branch'; activeName: string; checkouts: LocalGitBranch[] }

export type CheckoutAction =
  | { strategy: 'worktree'; operation: 'open'; path: string }
  | { strategy: 'worktree'; operation: 'create'; branch: string }
  | { strategy: 'branch'; operation: 'switch'; branch: string }
  | { strategy: 'branch'; operation: 'create'; branch: string }

export type CheckoutSelection =
  | { strategy: 'worktree'; path: string }
  | { strategy: 'branch'; branch: string }

export type CheckoutRefusalCode =
  | 'strategy-changed'
  | 'active-work'
  | 'dirty-worktree'
  | 'checkout-not-found'
  | 'checkout-already-exists'

export interface WorktreeSetup {
  copiedFiles: string[]
  skippedFiles: Array<{ path: string; reason: string }>
  setupCommands: string[]
}

export type CheckoutChangeResult =
  | { kind: 'applied'; project: ProjectRecord; checkout: CheckoutSelection; worktreeSetup?: WorktreeSetup }
  | { kind: 'unchanged'; project: ProjectRecord; checkout: CheckoutSelection }
  | { kind: 'cancelled' }
  | { kind: 'refused'; code: CheckoutRefusalCode; message: string }

export interface GitFileChange {
  path: string
  status: string
  staged: boolean
  additions: number
  deletions: number
}
export interface GitStatus {
  isRepo: boolean
  branch?: string
  upstream?: string
  ahead?: number
  behind?: number
  files: GitFileChange[]
  truncated?: boolean
  /** False when the host cannot supply additions/deletions; omitted means the counts are real. */
  lineCounts?: boolean
  error?: string
}
export interface GitCommit { sha: string; shortSha: string; subject: string; author: string; date: string; filesChanged: number }
export interface GitBranchDiff { baseRef: string; files: GitFileChange[]; diff?: string; truncated?: boolean; error?: string }
export interface GitCommitDiff { sha: string; files: GitFileChange[]; text: string; truncated?: boolean; error?: string }
export interface CreatePrInput { title: string; body?: string; base?: string; draft?: boolean }
export interface GitPrStatus {
  available: boolean
  authenticated: boolean
  pr?: { number: number; title: string; url: string; state: string; isDraft: boolean; baseRefName: string; mergeStateStatus: string; checksSummary?: string }
  error?: string
}
export interface GitDiff { path?: string; staged: boolean; text: string; truncated: boolean; error?: string }

/** A fresh Git observation, not a cleanup authorization. */
export interface GitIntegrationReview {
  status: GitStatus
  integration:
    | { kind: 'integrated' | 'not-integrated'; target: string; evidence?: 'local-cached-remote-tracking-ref' }
    | { kind: 'unknown'; reason: string }
}

/**
 * The one result shape for subprocess-backed operations (git commit, package
 * install, MCP settings updates). `reason` classifies failures: the subprocess
 * timed out, exceeded its output limit, exited non-zero, or the operation was
 * blocked before or instead of running the subprocess.
 */
export type ProcessFailureReason = 'timeout' | 'overflow' | 'exit' | 'blocked'
export interface ProcessOutcome { ok: boolean; output: string; reason?: ProcessFailureReason }

export interface TerminalSpawnOptions { cwd: string; sessionPath?: string; shell?: string; command?: string; cols?: number; rows?: number }
export interface TerminalDataEvent { terminalId: string; data: string }
export interface TerminalExitEvent { terminalId: string; exitCode: number; signal?: number }
export interface TerminalSelectionContext { tabId: string; label: string; text: string; truncated: boolean }
export interface TerminalPromptContext extends TerminalSelectionContext { cwd?: string }
export interface TerminalActiveContext { label: string; content: string; truncated: boolean }

/** An agent background job (bg_start) mirrored read-only into the terminal drawer. */
export type BackgroundJobStatus = 'running' | 'completed' | 'failed' | 'killed'
export interface BackgroundJob {
  key: string
  id: string
  sessionFile: string
  title: string
  command: string
  cwd: string
  pid?: number
  persistent: boolean
  startedAt: number
  endedAt?: number
  status: BackgroundJobStatus
  exitCode: number | null
  signal: string | null
  stopping: boolean
  /** False while no agent runtime is attached to receive stop requests. */
  connected: boolean
}
export interface BackgroundJobSnapshot extends BackgroundJob { output: string }
export type BackgroundJobEvent =
  | { type: 'started'; job: BackgroundJob; output: string }
  | { type: 'updated'; job: BackgroundJob }
  | { type: 'output'; key: string; data: string }
  | { type: 'removed'; key: string }

export type MessageEnterAction = 'queue' | 'steer'
export const DEFAULT_MESSAGE_ENTER_ACTION: MessageEnterAction = 'steer'
export type PromptDeliveryIntent = 'queue' | 'steer'

export interface PetDefinition {
  /** Stable settings key. Codex pets are namespaced as codex/<folder>. */
  id: string
  /** Package manifest id, used to deduplicate bundled and Codex copies. */
  petId: string
  displayName: string
  description: string
  source: 'built-in' | 'codex'
  kind: 'orb' | 'spritesheet'
}

export interface QueuedPrompt {
  id: string
  text: string
  intent: PromptDeliveryIntent
  /** Stable presentation data while a steer waits for the agent to pick it up. */
  timestamp?: number
  parts?: MessagePart[]
  /** The most recent automatic flush attempt failed admission. */
  flushAttemptFailed?: boolean
}

export interface SessionActionSnapshot {
  queuedCount: number
  steering: string[]
  followUps: string[]
  active?: {
    kind: 'turn' | 'session_command'
    phase: 'preparing' | 'committing' | 'running'
    label?: string
  }
}

export const INTERFACE_FONT_SCALES = [105, 110, 115] as const
export type InterfaceFontScale = typeof INTERFACE_FONT_SCALES[number]
export const LOCALE_PREFERENCES = ['system', 'en', 'zh-CN'] as const
export type LocalePreference = typeof LOCALE_PREFERENCES[number]
export const PROJECT_SORT_MODES = ['recent', 'alphabetical'] as const
export type ProjectSortMode = typeof PROJECT_SORT_MODES[number]

export interface PromptShortcut {
  id: string
  name: string
  prompt: string
  scope: 'project' | 'global'
  projectPath?: string
  createdAt: string
  updatedAt: string
}

export interface AppSettings {
  rightDockLayout?: RightDockLayout
  savedRightDockLayouts?: SavedRightDockLayout[]
  defaultRightDockLayoutId?: string | null
  rightDockNewSessionPolicy?: RightDockNewSessionPolicy
  theme: ThemeMode
  locale: LocalePreference
  /** Bounded interface text scale; 110 is the designed default. */
  interfaceFontScale: InterfaceFontScale
  /** Order the renderer derives for project lists; 'recent' keeps launch behaviour unchanged. */
  projectSortMode: ProjectSortMode
  sidebarOpen: boolean
  inspectorOpen: boolean
  showFileChangesPopup: boolean
  checkoutStrategy: CheckoutStrategy
  /** Keep the desktop process available for scheduled work after its window closes. */
  keepRunningInBackground: boolean
  /** Ask the operating system to launch Apex when the user signs in. */
  launchAtLogin: boolean
  terminalOpen: boolean
  defaultInspectorTab: InspectorTab
  browserHome: string
  browserAskForDownloads: boolean
  terminalShell: string
  reduceMotion: boolean
  showReasoningSummaries: boolean
  showToolCalls: boolean
  messageEnterAction: MessageEnterAction
  promptShortcuts: PromptShortcut[]
  /** Optional absolute executable overrides; blank keeps automatic discovery. */
  runtimePaths: Record<HarnessId, string>
  /** Legacy visibility preference retained for state compatibility; executable detection is authoritative. */
  enabledHarnesses: HarnessId[]
  /**
   * Legacy diagnostics preference retained for persisted-state compatibility.
   * The Privacy UI deliberately ignores this field; any reporting use needs separate review.
   */
  telemetry: boolean
  /** Apex-managed ask_user tool, shared by every interactive harness. */
  askUserEnabled: boolean
  /** Expose Apex's thread-scoped in-app browser controls to new sessions. */
  browserEnabled: boolean
  /** Expose the separately installed TryCUA driver to new sessions through its official CLI. */
  computerUseEnabled: boolean
  codexBackgroundCompaction: boolean
  codexPromptPredictions: boolean
  antigravityPromptPredictions: boolean
  claudePromptPredictions: boolean
  /** Inline ghost-text type-ahead in Apex's built-in Inspector code editor. */
  editorAutocomplete: boolean
  /** Suggest continuations at the end of a Composer draft. */
  composerAutocomplete: boolean
  /** Per-provider models shared by Editor and Composer type-ahead. */
  editorAutocompleteModels: EditorAutocompleteModels
  /** Automatically format files on save in Apex's built-in Inspector code editor. */
  editorFormatOnSave: boolean
  /** Providers hidden from Apex's model picker; provider config is untouched. */
  piDisabledProviders: string[]
  /** Models hidden from Apex's model picker; provider config is untouched. */
  piDisabledModels: string[]
  /** Last usable model selected in each harness; blank falls back to the first usable catalog model. */
  lastSelectedModels: Record<HarnessId, string>
  /** The runtime used by the desktop workspace. */
  activeHarness: RuntimeHarnessId
  /** Desktop companion shown above the workspace. */
  petEnabled: boolean
  /** Built-in or discovered pet selection id. */
  petId: string
  /** Desktop companion size as a percentage of its native workspace size. */
  petSize: number
  /** Speech-to-text path used by the composer microphone. */
  voiceTranscriptionProvider: VoiceTranscriptionProvider
  /** Provider model IDs stay configurable without exposing provider credentials. */
  voiceOpenAiLiveTranscriptionModel: string
  voiceOpenAiTranscriptionModel: string
  voiceGroqTranscriptionModel: string
  voiceDeepgramTranscriptionModel: string
  /** User-managed OpenAI-compatible Parakeet or Whisper transcription server. */
  voiceSelfHostedUrl: string
  voiceSelfHostedModel: string
  /** User-managed whisper.cpp installation for offline transcription. */
  voiceLocalWhisperExecutable: string
  voiceLocalWhisperModel: string
  /** Realtime orb model and synthesized voice. */
  voiceRealtimeModel: string
  voiceRealtimeVoice: string
}

export const VOICE_TRANSCRIPTION_PROVIDERS = ['openai-live', 'openai', 'groq', 'deepgram', 'self-hosted', 'local-whisper'] as const
export type VoiceTranscriptionProvider = typeof VOICE_TRANSCRIPTION_PROVIDERS[number]
export const VOICE_CREDENTIAL_PROVIDERS = ['openai', 'groq', 'deepgram', 'self-hosted'] as const
export type VoiceCredentialProvider = typeof VOICE_CREDENTIAL_PROVIDERS[number]

export interface VoiceCredentialStorageStatus {
  available: boolean
  message?: string
}

export interface VoiceCredentialStatus {
  configured: Record<VoiceCredentialProvider, boolean>
  source: Partial<Record<VoiceCredentialProvider, 'saved' | 'environment' | 'session'>>
  storage: VoiceCredentialStorageStatus
}

export type VoiceRealtimeCallRequest =
  | { mode: 'conversation'; sdp: string; harness: HarnessId }
  | { mode: 'transcription'; sdp: string }

export interface VoiceTranscriptionRequest {
  provider: Exclude<VoiceTranscriptionProvider, 'openai-live'>
  audio: Uint8Array
}

export interface VoiceSelfHostedTestRequest {
  url: string
  model: string
}

export interface VoiceProjectSummary {
  id: string
  harness: HarnessId
  name: string
  lastOpenedAt: string
}

export interface VoiceTaskStarted {
  projectId: string
  projectName: string
  harness: HarnessId
  runtimeId: string
  sessionId?: string
  sessionFile: string
  model?: Pick<ApexModelDescriptor, 'key' | 'provider' | 'id' | 'name'>
  reasoning?: ApexThinkingLevel
}

export type VoiceToolRequest =
  | { name: 'list_projects'; arguments: { query?: string } }
  | { name: 'list_models'; arguments: { query?: string } }
  | { name: 'start_task'; arguments: { project_id: string; prompt: string; title?: string; model?: string; reasoning?: string } }
  | { name: 'get_local_context'; arguments: Record<string, never> }
  | { name: 'search_web'; arguments: { query: string } }

export interface VoiceToolResult {
  output: string
  task?: VoiceTaskStarted
}

export type ScheduleDefinitionStatus = 'active' | 'paused' | 'completed' | 'blocked'
export type ScheduleRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'interrupted' | 'cancelled'
export type ScheduleCreatedBy = 'user' | 'agent'

export type ScheduleTarget =
  | { kind: 'project'; projectId: string }
  | { kind: 'session'; projectId: string; sessionId: string }

export type ScheduleTiming =
  | { kind: 'once'; at: string }
  | { kind: 'rrule'; dtstartLocal: string; timeZone: string; rrule: string }

export interface ScheduleExecution {
  model: 'auto' | string
  thinking: 'auto' | ApexThinkingLevel
  speed: 'normal' | 'fast'
}

export interface ScheduleRunRecord {
  id: string
  taskId: string
  taskRevision: number
  trigger: 'scheduled' | 'manual'
  scheduledFor: string
  queuedAt: string
  startedAt?: string
  finishedAt?: string
  status: ScheduleRunStatus
  execution: ScheduleExecution
  sessionId?: string
  sessionFile?: string
  error?: string
  skippedCount?: number
}

export interface AutomationScheduleRecord {
  schemaVersion: 1
  id: string
  /** Harness that owns the target, model catalog, and runtime for every run. */
  harness: HarnessId
  revision: number
  title: string
  prompt: string
  target: ScheduleTarget
  timing: ScheduleTiming
  execution: ScheduleExecution
  status: ScheduleDefinitionStatus
  createdBy: ScheduleCreatedBy
  createdAt: string
  updatedAt: string
  nextRunAt?: string
  blockedReason?: string
  runs: ScheduleRunRecord[]
}

export interface ScheduleInput {
  title?: string
  prompt: string
  target: ScheduleTarget
  timing: ScheduleTiming
  execution: ScheduleExecution
  createdBy?: ScheduleCreatedBy
}

export interface SchedulePatch {
  revision: number
  title?: string
  prompt?: string
  target?: ScheduleTarget
  timing?: ScheduleTiming
  execution?: ScheduleExecution
}

export interface SchedulePreview {
  timing: ScheduleTiming
  occurrences: string[]
}

export interface ScheduleChangeEvent {
  taskId?: string
  reason: 'created' | 'updated' | 'deleted' | 'run'
}

/** One agent-controlled browser tab. The registry lives in the main process; the renderer hosts the webview guests and mirrors this state. */
export interface AgentBrowserTabRecord {
  backend?: 'webview' | 'extension'
  pairedByUser?: boolean
  paused?: boolean
  chromeTabId?: number
  tabId: string
  /** Canonical session file path of the thread this tab belongs to. */
  sessionFile: string
  url: string
  title: string
  /** Whether a live webview guest is currently bound to this tab. */
  attached: boolean
  /** Whether this is the session's currently targeted tab. */
  active: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** True while the user is clicking an element in a shared Chrome tab. */
  picking?: boolean
  /** Last element the user selected in a shared Chrome tab. Untrusted page data. */
  selection?: BrowserAnnotationElement
}

export interface AgentBrowserExtensionStatus {
  connected: boolean
  extensionPath: string
  bridgePort: number | null
  activeSessionKey: string | null
  pairedTabCount: number
}

export interface AgentBrowserState {
  tabs: AgentBrowserTabRecord[]
}

/** Emitted for every agent browser action, so the UI can surface the Browser panel while the agent works. */
export interface AgentBrowserActivityEvent {
  sessionFile: string
  tabId: string
}

/** Emitted when the agent moves the pointer in a tab, so the UI can animate a synthetic cursor along the same path on the same clock. */
export interface AgentBrowserPointerEvent {
  tabId: string
  sessionFile: string
  /** Previous pointer position, or null when the cursor first appears in a tab. */
  from: { x: number; y: number } | null
  to: { x: number; y: number }
  action: 'move' | 'click' | 'scroll'
  /** How long the glide takes; 0 means the cursor appears in place. */
  durationMs: number
}

/** A run records observed checkout changes, not exclusively agent-authored edits. */
export interface RunReceipt {
  id: string
  sessionId: string
  sessionFile?: string
  startedAt: string
  finishedAt?: string
  state: 'open' | 'complete' | 'incomplete'
  error?: string
  anchorUserEntryId?: string
  memberUserEntryIds: string[]
  inputs: Array<{ kind: 'prompt' | 'steer' | 'follow_up'; disposition: 'pending' | 'started' | 'queued' | 'handled' | 'rejected' | 'uncertain' }>
  changes?: Array<{ path: string; kind: 'added' | 'deleted' | 'modified' }>
  attribution: 'observed-checkout'
}
export type RunHistoricalContent = { kind: 'file'; base64: string; binary: boolean; size: number } | { kind: 'symlink'; target: string } | null
export interface RunHistoricalFile { before: RunHistoricalContent; after: RunHistoricalContent }

/** A separate session with Pi read/search tools only; this is not an OS sandbox. */
export interface SideConversation {
  parentSession: string
  sessionFile: string
  cwd: string
  createdAt: string
  policy: 'read-only-tools'
  initialContext?: string
}
export interface SideReturnContext { sourceSession: string; text: string }

export type FinishLocalUse =
  | { kind: 'agent'; harness: HarnessId; runtimeId: string }
  | { kind: 'terminal'; terminalId: string }
  | { kind: 'external-session'; app: 'desktop' | 'vscode'; label: string; session: string; projectPath?: string }
export interface FinishObservation {
  sessionFile: string
  cwd: string
  git: GitIntegrationReview
  worktree: { root?: string; kind: 'primary' | 'linked' | 'unknown'; head?: string; ownership: 'apex-created' | 'unknown'; ownershipReason: string }
  conflicts: FinishLocalUse[]
  /** Candidate only: the idle task runtime is still attached and must be stopped before manual cleanup. */
  cleanup: { eligible: boolean; reasons: string[] }
  nextActions: string[]
}
export interface FinishReview extends FinishObservation { token: string; expiresAt: string }
export interface FinishedTask { status: 'finished'; sessionFile: string; finishedAt: string; review: FinishObservation }

export interface RewindPreview {
  token: string
  selectedUserEntryId: string
  anchorUserEntryId: string
  prompt: string
  rewindToRunStart: boolean
  receipt?: RunReceipt
  checkout: string
  worktree: { linked: boolean; primary: boolean }
  restore: { available: boolean; reason?: string; fingerprint?: string; changes: Array<{ path: string; kind: 'added' | 'deleted' | 'modified' }> }
  warning: string
}
export type RewindResult =
  | { kind: 'cancelled' }
  | { kind: 'rewound'; sessionFile: string; sessionId: string; prompt: string; files: 'kept' | 'restored' }
  | { kind: 'restore-failed'; sessionFile: string; sessionId: string; prompt: string; error: string; filesMayBePartial: boolean }

export interface SpaceRecord {
  id: string
  name: string
  objective: string
  projectId: string
  sessionIds: string[]
  coordinatorSession?: string
  nativeCoordinatorSession?: string
  createdAt: string
  updatedAt: string
}

export interface CoordinatorOpenOptions {
  harness?: HarnessId
  model?: string
  thinking?: string
  fast?: boolean
  permissionMode?: NativePermissionMode
}

export interface CoordinatorHistory {
  session: SessionRecord
  messages: TranscriptMessage[]
}

export interface CoordinatorAttachment extends CoordinatorHistory {
  attachmentId: string
  eventSequence: number
  runtime: RuntimeInfo
  pendingDialogs: Record<string, unknown>[]
}

export type SessionWatchEventKind = 'waiting_for_user' | 'completed' | 'failed'
export type SessionWatchState = 'watching' | 'triggered' | 'resolved'

export interface SessionWatchRecord {
  id: string
  /** 'global' for Global Chief of Staff, or a Space id. */
  scopeId: string
  coordinatorSessionPath: string
  targetSessionId: string
  targetSessionPath: string
  targetTitle: string
  projectName?: string
  events: SessionWatchEventKind[]
  persistent: boolean
  note?: string
  state: SessionWatchState
  lastStatus: SessionStatus
  baselineCursor?: string
  lastDialogId?: string
  lastEventKind?: SessionWatchEventKind
  lastEventSummary?: string
  createdAt: string
  updatedAt: string
  triggeredAt?: string
}

export interface CoordinatorAlertItem {
  watchId: string
  sessionId: string
  sessionTitle: string
  projectName?: string
  event: SessionWatchEventKind
  summary: string
}

export interface CoordinatorAlertEvent {
  batchId: string
  /** 'global' for Global Chief of Staff, or a Space id. */
  scopeId: string
  spaceName?: string
  items: CoordinatorAlertItem[]
  digest: string
  createdAt: string
}

export interface CoordinatorOpenAlertPayload {
  scopeId: string
  sessionId?: string
}

export type QuotaProviderId = 'openai' | 'anthropic' | 'meta' | 'google' | 'xai' | string
export type QuotaTrackingMode = 'official_quota' | 'local_activity'
export type QuotaPaceStatus = 'on_track' | 'burning_fast' | 'under_pace' | 'exhausted' | 'unknown'
export type QuotaProbeState = 'live' | 'cached' | 'auth_expired' | 'unavailable' | 'local_only'

export interface QuotaWindow {
  label: string
  kind: 'weekly' | 'rolling' | 'model' | 'billing'
  usedPercent: number
  remainingPercent: number
  windowDurationMs: number
  resetAtMs: number | null
  expectedPercent: number | null
  deltaPercent: number | null
  projectedEndPercent: number | null
  paceStatus: QuotaPaceStatus
}

export interface QuotaModelGate {
  modelId: string
  available: boolean
  availableAtMs: number | null
}

export interface ProviderLocalWeeklyUsage {
  messages: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  estimatedCostUsd: number
  topModels: Array<{ model: string; messages: number; totalTokens: number }>
}

export type QuotaResetOutcome = 'reset' | 'already_redeemed' | 'no_credit' | 'nothing_to_reset' | 'busy' | 'cancelled' | 'stale' | 'unavailable' | 'unknown'

export interface ProviderQuotaCard {
  /** Banked one-time resets, never inferred from a scheduled refresh or billing credits. */
  availableResets?: number
  id: string
  name: string
  trackingMode: QuotaTrackingMode
  probeState: QuotaProbeState
  planLabel: string | null
  statusNote: string | null
  observedAtMs: number | null
  limitReached: boolean
  weeklyWindow: QuotaWindow | null
  shortWindow: QuotaWindow | null
  extraWindows: QuotaWindow[]
  modelGates: QuotaModelGate[]
  localUsage: ProviderLocalWeeklyUsage
}

export interface QuotaHistorySample {
  timestampMs: number
  providers: Record<string, { weeklyUsedPercent: number | null; shortUsedPercent: number | null; resetAtMs: number | null; observedAtMs?: number }>
}

export interface DailyLocalUsagePoint {
  date: string
  label: string
  totalMessages: number
  totalTokens: number
  estimatedCostUsd: number
  byProvider: Record<string, { messages: number; totalTokens: number; estimatedCostUsd: number }>
}

export interface QuotaOverview {
  updatedAtMs: number
  refreshing: boolean
  overallPaceStatus: QuotaPaceStatus
  providers: ProviderQuotaCard[]
  history: QuotaHistorySample[]
  dailyLocalUsage: DailyLocalUsagePoint[]
  totals7d: { messages: number; totalTokens: number; estimatedCostUsd: number; activeProviders: number }
}

export interface HandoffEndpoint {
  sessionId: string
  projectId: string
  projectName: string
  title: string
  kind: 'session' | 'chief'
}

export interface HandoffDestination extends HandoffEndpoint {
  /** Short-lived host reference to the reviewed source and destination catalog. */
  reviewToken?: string
  status: 'running' | 'idle' | 'saved' | 'waiting'
}

export type HandoffStatus = 'proposed' | 'sending' | 'queued' | 'delivered' | 'working' | 'needs_user' | 'ready' | 'closed' | 'failed'

export interface HandoffBrief {
  assignment: string
  context?: string
  deliverable?: string
  due?: string
  sourceLabel?: string
}

export interface HandoffDraft extends HandoffBrief {
  parentId?: string
  reviewToken?: string
  targetSessionId: string
  intent: PromptDeliveryIntent
}

export interface HandoffRecord extends HandoffBrief {
  id: string
  source: HandoffEndpoint
  target: HandoffEndpoint
  intent: PromptDeliveryIntent
  status: HandoffStatus
  parentId?: string
  createdAt: string
  updatedAt: string
  reply?: string
  error?: string
  returnedAt?: string
}

export type HandoffAttentionKind = 'proposed' | 'needs_user' | 'ready'
export type HandoffOpenAlertPayload = { handoffId: string; kind: HandoffAttentionKind; sessionId?: string }

/** Trusted desktop actions. Session tools may propose a draft but never call send or returnReply. */
export interface HandoffApi {
  onOpenAlert?: (listener: (payload: HandoffOpenAlertPayload) => void) => () => void
  destinations(sourceSessionId: string): Promise<HandoffDestination[]>
  send(sourceSessionId: string, draft: HandoffDraft, proposalId?: string): Promise<HandoffRecord>
  list(): Promise<HandoffRecord[]>
  close(id: string): Promise<HandoffRecord>
  returnReply(id: string): Promise<HandoffRecord>
  onChanged(listener: () => void): () => void
}

export type McpHubTransport = 'stdio' | 'http'

export type McpHubScope = 'global' | 'project'

export interface McpHubServerTarget {
  scope?: McpHubScope
  projectPath?: string
}

export type McpIntegrationInput = { id: 'exa'; apiKey: string } | { id: 'context7'; apiKey?: string } | { id: 'github'; token?: string; allowWrites?: boolean }

export interface McpHubServerSummary {
  integration?: import('../mcp-integrations').McpIntegrationId
  managedComputerUse?: boolean
  readOnly?: boolean
  id: string
  scope: McpHubScope
  projectPath?: string
  transport: McpHubTransport
  enabled: boolean
  description?: string
  command?: string
  args?: string[]
  envKeys?: string[]
  cwd?: string
  url?: string
  headerKeys?: string[]
  status: 'idle' | 'connected' | 'disabled' | 'error'
  toolCount: number
  cachedToolCount?: number
  lastError?: string
  updatedAt: string
}

export interface McpHubServerInput {
  id: string
  scope?: McpHubScope
  projectPath?: string
  transport: McpHubTransport
  enabled?: boolean
  description?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
}

export interface McpHubToolMatch {
  server: string
  tool: string
  description: string
  inputSummary?: string
}

export interface McpHubTestResult {
  ok: boolean
  server: McpHubServerSummary
  tools: McpHubToolMatch[]
  error?: string
}

export interface EditorBridgeOpenFile {
  path: string
  relativePath: string
  active: boolean
  dirty: boolean
  preview: boolean
}

export interface EditorBridgeWindowState {
  windowId: string
  appName: string
  workspaceFolders: Array<{ name: string; path: string }>
  activeFile: {
    path: string
    relativePath: string
    languageId: string
    dirty: boolean
    line: number
    column: number
    selection?: { startLine: number; endLine: number; text: string; truncated: boolean }
  } | null
  openFiles: EditorBridgeOpenFile[]
  tabCount: number
  updatedAt: string
}

export interface EditorBridgeState {
  connected: boolean
  matchingWindow: EditorBridgeWindowState | null
  windows: EditorBridgeWindowState[]
}

export interface EditorAutocompleteModels {
  codex: string
  antigravity: string
  claude: string
}

export const DEFAULT_EDITOR_AUTOCOMPLETE_MODELS: Readonly<EditorAutocompleteModels> = {
  codex: 'codex/gpt-6.1-terra',
  antigravity: 'antigravity/gemini-helium',
  claude: 'claude/haiku',
}

export interface ComposerAutocompleteContextTurn {
  role: 'user' | 'assistant'
  text: string
}

export interface ComposerAutocompleteRequest {
  requestId: string
  cwd: string
  draft: string
  recentTurns?: ComposerAutocompleteContextTurn[]
  engine: NativeExternalEngineId
}

export type ComposerAutocompleteResult = EditorAutocompleteResult

export interface EditorAutocompleteWarmRequest {
  cwd: string
  engine: NativeExternalEngineId
}

export interface EditorAutocompleteRequest {
  requestId: string
  cwd: string
  path: string
  language: string
  prefix: string
  suffix: string
  engine: NativeExternalEngineId
}

export interface EditorAutocompleteResult {
  text: string
  model: string
  engine: NativeExternalEngineId
}

export interface EditorDiagnostic {
  line: number
  column: number
  endLine: number
  endColumn: number
  severity: 'error' | 'warning' | 'info' | 'hint'
  message: string
  source?: string
}

export interface EditorDiagnosticsResult {
  source: 'vscode' | 'oxlint' | 'eslint' | 'biome' | 'ruff' | 'none'
  diagnostics: EditorDiagnostic[]
}

export interface EditorFormatResult {
  text: string
  changed: boolean
  formatter: string | null
}

export interface EditorBridgeAskEvent {
  path: string
  relativePath: string
  root: string
  languageId: string
  startLine: number
  endLine: number
  selection: string
  prompt?: string
}

export interface SecretAttachment { id: string; label: string }

export interface ApexApi {
  secrets: {
    check1Password(): Promise<boolean>
    storeEphemeral(label: string, value: string): Promise<SecretAttachment & { preview: string }>
    resolveOpReference(reference: string, label?: string): Promise<({ ok: true } & SecretAttachment) | { ok: false; error: string }>
    deleteEphemeral(id: string): Promise<boolean>
  }
  editorBridge: {
    getState(cwd?: string): Promise<EditorBridgeState>
    onStateChanged(listener: (state: EditorBridgeState) => void): () => void
    onAsk(listener: (event: EditorBridgeAskEvent) => void): () => void
  }
  handoffs?: HandoffApi
  quota: {
    getOverview(): Promise<QuotaOverview>
    refresh(): Promise<QuotaOverview>
    useCodexReset(): Promise<QuotaResetOutcome>
    onChanged(callback: (overview: QuotaOverview) => void): () => void
  }
  spaces: {
    list(): Promise<SpaceRecord[]>
    create(input: { name: string; objective: string; projectId: string; sessionIds?: string[] }): Promise<SpaceRecord>
    update(id: string, input: { name?: string; objective?: string; sessionIds?: string[]; addSessionIds?: string[]; removeSessionIds?: string[] }): Promise<SpaceRecord>
  }
  coordinator: {
    open(spaceId?: string, onHistory?: (history: CoordinatorHistory) => void, options?: CoordinatorOpenOptions): Promise<CoordinatorAttachment>
    close(attachmentId: string): Promise<boolean>
    /** Archives the saved Chief of Staff session so the next open starts a fresh chat. */
    reset(spaceId?: string, harness?: HarnessId): Promise<boolean>
    watches?: {
      list(spaceId?: string): Promise<SessionWatchRecord[]>
      watch(input: { spaceId?: string; targetSessionIds: string[]; events?: SessionWatchEventKind[]; persistent?: boolean; note?: string }): Promise<SessionWatchRecord[]>
      unwatch(input: { spaceId?: string; targetSessionIds?: string[]; all?: boolean }): Promise<boolean>
      onChanged(callback: (watches: SessionWatchRecord[]) => void): () => void
    }
    onAlert?(callback: (alert: CoordinatorAlertEvent) => void): () => void
    onOpenAlert?(callback: (payload: CoordinatorOpenAlertPayload) => void): () => void
  }
  app: {
    getMeta(): Promise<AppMeta>
    refreshHarnesses(): Promise<{ meta: AppMeta; settings: AppSettings }>
    openExternal(url: string): Promise<boolean>
    revealPath(path: string): Promise<boolean>
    openInVsCode(path: string, line?: number, column?: number): Promise<boolean>
    resolveBrowserSource(cwd: string, hint: BrowserSourceHint): Promise<BrowserSourceResult>
    readWorkspaceImage(cwd: string, path: string): Promise<PromptImage>
    popupMenu(menu: ApplicationMenuName, x: number, y: number): Promise<boolean>
    prepareInspectorWindow(): Promise<string>
    setTitleBarTheme(theme: Exclude<ThemeMode, 'system'>): Promise<boolean>
    /** Reports the current and subsequent maximized or full-screen state. */
    onWindowMaximizedChange?(callback: (maximized: boolean) => void): () => void
    onBrowserEscape?(callback: (event: { webContentsId: number }) => void): () => void
    onOpenSettings(callback: () => void): () => void
    /** Absolute path of a dropped or picked file; empty for clipboard data that never existed on disk. */ pathForFile(file: File): string
  }
  workspace?: {
    resolveMedia(cwd: string, path: string): Promise<WorkspaceMediaAsset>
  }
  updates: {
    getState(): Promise<AppUpdateState>
    check(): Promise<AppUpdateState>
    downloadAndInstall(): Promise<boolean>
    onChanged(callback: (state: AppUpdateState) => void): () => void
  }
  liveHarness?: {
    getStatus(): Promise<LiveHarnessStatus>
    checkChanges(): Promise<LiveHarnessStatus>
    applyUi(): Promise<LiveHarnessApplyResult>
    rebuildAndRestart(options?: { resumeSessionId?: string }): Promise<LiveHarnessApplyResult>
    reloadSkills(): Promise<LiveHarnessReloadSkillsResult>
    dismissRollback(): Promise<LiveHarnessStatus>
    onStatusChanged(callback: (status: LiveHarnessStatus) => void): () => void
  }
  projects: {
    list(harness?: HarnessId): Promise<ProjectRecord[]>
    watchFiles(roots: string[], harness?: HarnessId): Promise<boolean>
    unwatchFiles(): Promise<boolean>
    onFilesChanged(callback: (event: { root: string }) => void): () => void
    duplicatePath(root: string, path: string, harness?: HarnessId): Promise<{ sourcePath: string; path: string; fullPath: string; type: 'file' | 'directory' }>
    listFiles(root: string, harness?: HarnessId): Promise<ProjectFileListing>
    readTextFile(root: string, path: string, harness?: HarnessId, options?: { maxBytes?: number }): Promise<{ path: string; text: string; truncated: boolean; revision: string }>
    writeTextFile(root: string, path: string, text: string, expectedRevision: string, harness?: HarnessId): Promise<{ path: string; revision: string }>
    createFile(root: string, path: string, text?: string, harness?: HarnessId): Promise<{ path: string; fullPath: string; revision: string }>
    createDirectory(root: string, path: string, harness?: HarnessId): Promise<{ path: string; fullPath: string }>
    renamePath(root: string, oldPath: string, newPath: string, harness?: HarnessId): Promise<{ oldPath: string; path: string; fullPath: string; type: 'file' | 'directory' }>
    deletePath(root: string, path: string, harness?: HarnessId): Promise<{ path: string; type: 'file' | 'directory' }>
    listCheckouts(projectId: string, harness?: HarnessId): Promise<CheckoutCatalog>
    executeCheckout(projectId: string, action: CheckoutAction, harness?: HarnessId): Promise<CheckoutChangeResult>
    add(harness?: HarnessId): Promise<ProjectRecord | null>
    addFolder(projectId: string, harness?: HarnessId): Promise<ProjectRecord | null>
    removeFolder(projectId: string, folderPath: string, harness?: HarnessId): Promise<ProjectRecord>
    importCodeWorkspace(harness?: HarnessId): Promise<ProjectRecord | null>
    listRepositories(projectId: string, harness?: HarnessId): Promise<ProjectRepositorySummary[]>
    grantInferred(path: string, harness?: HarnessId): Promise<ProjectRecord>
    remove(id: string, harness?: HarnessId): Promise<boolean>
    touch(id: string, harness?: HarnessId): Promise<boolean>
    setPinned(id: string, pinned: boolean, harness?: HarnessId): Promise<boolean>
    updateScripts(id: string, scripts: Pick<ProjectScripts, 'setup' | 'run'>, harness?: HarnessId): Promise<ProjectScripts>
    markSetupStarted(id: string, setup: string, harness?: HarnessId): Promise<ProjectScripts>
    finishSetup(id: string, setup: string, exitCode: number, harness?: HarnessId): Promise<ProjectScripts | undefined>
  }
  sessions: {
    create(projectPath: string, harness?: HarnessId): Promise<SessionRecord>
    list(projectPath?: string, includeArchived?: boolean, harness?: HarnessId, force?: boolean): Promise<SessionRecord[]>
    read(filePath: string): Promise<TranscriptMessage[]>
    reviewFinish(runtimeId: string, filePath: string): Promise<FinishReview>
    finishTask(runtimeId: string, filePath: string, token: string, confirmation: 'finish'): Promise<FinishedTask>
    listFinishedTasks(): Promise<FinishedTask[]>
    createSideConversation(parentSession: string, options?: { excerpt?: string; harness?: HarnessId }): Promise<SideConversation>
    listSideConversations(parentSession: string): Promise<SideConversation[]>
    getSideConversation(sessionFile: string): Promise<SideConversation | null>
    prepareSideReturn(parentRuntimeId: string, sideSession: string, text: string): Promise<SideReturnContext>
    previewRewind(runtimeId: string, filePath: string, userEntryId: string): Promise<RewindPreview>
    rewind(runtimeId: string, filePath: string, token: string, options?: { restoreFiles: false } | { restoreFiles: true; confirmation: 'restore'; fingerprint: string }): Promise<RewindResult>
    listRunReceipts(filePath: string): Promise<RunReceipt[]>
    readRunFile(filePath: string, userEntryId: string, path: string): Promise<RunHistoricalFile>
    followUp(filePath: string, message: string, intent?: PromptDeliveryIntent): Promise<boolean>
    rename(filePath: string, title: string): Promise<boolean>
    archive(filePath: string, archived?: boolean): Promise<boolean>
    onChanged(callback: (event: SessionChangeEvent) => void): () => void
    /** Other live Apex apps (VS Code windows, other desktop instances) and the sessions their Pi runtimes hold. */
    runtimeOwners(): Promise<RuntimeOwnerView[]>
    /** Transfers an idle session to VS Code by default; attach keeps Desktop's runtime running. */
    /** Opens (or clones with transcript continuity) a session in either Pi or Native mode. */
    openInHarness(filePath: string, targetHarness: HarnessId, engine?: NativeExternalEngineId): Promise<SessionRecord>
  }
  /** Sub-agents per session, owned by the main process and pushed on change. */
  specialists: {
    list(sessionFile: string): Promise<SpecialistRosterEntry[]>
    /** Replaces this window's tracked sessions (at most 64) and returns their current rosters keyed by the given paths. */
    track(sessionFiles: string[]): Promise<Record<string, SpecialistRosterEntry[]>>
    /** Replaces the worker transcripts this window is showing (at most 8); changes arrive through onWorkerChanged. */
    watchWorkers(workerFiles: string[]): Promise<void>
    /** Send a follow-up prompt or steering message directly to a delegated Native sub-agent task. */
    cancelNativeTask(request: NativeTaskRequest): Promise<void>
    retryNativeTask(request: NativeRetryRequest): Promise<{ taskId: string }>
    refreshNativeTask(request: NativeTaskRequest): Promise<{ confirmed: boolean }>
    messageNativeTask?(taskId: string, message: string, parentSessionFile?: string, childThreadFile?: string): Promise<{ ok: boolean; status: string; error?: string }>
    onChanged(callback: (event: SpecialistRosterChange) => void): () => void
    onWorkerChanged(callback: (event: SpecialistWorkerChange) => void): () => void
  }
  runtime: {
    /** Instruction files, skill directories, and injected extensions a run in an authorized project path will pick up. */
    effectiveConfig(cwd: string): Promise<EffectiveRunConfig>
  }
  mcpHub?: {
    list(projectPath?: string): Promise<McpHubServerSummary[]>
    upsert(input: McpHubServerInput): Promise<McpHubTestResult>
    connectIntegration?(input: McpIntegrationInput): Promise<McpHubTestResult>
    remove(id: string, target?: McpHubServerTarget): Promise<boolean>
    setEnabled(id: string, enabled: boolean, target?: McpHubServerTarget): Promise<McpHubServerSummary>
    test(id: string, target?: McpHubServerTarget): Promise<McpHubTestResult>
    search(query?: string, server?: string, limit?: number, projectPath?: string): Promise<McpHubToolMatch[]>
    syncComputerUse?(): Promise<McpHubTestResult | null>
    onChanged(callback: () => void): () => void
  }
  agent: {
    start(options: { cwd: string; sessionPath?: string; model?: string; thinking?: string; fast?: boolean; harness?: HarnessId; engine?: NativeEngineId; permissionMode?: NativePermissionMode }): Promise<RuntimeInfo>
    command(runtimeId: string, command: Record<string, unknown>): Promise<Record<string, unknown>>
    stop(runtimeId: string): Promise<boolean>
    list(): Promise<RuntimeInfo[]>
    onEvent(callback: (envelope: ApexEventEnvelope) => void): () => void
  }
  customAcp?: {
    list(): Promise<CustomAcpProvider[]>
    save(input: CustomAcpProvider): Promise<void>
    remove(id: string): Promise<void>
    test(input: string | CustomAcpProvider): Promise<CustomAcpProbe>
  }
  nativeHarnesses?: {
    status(): Promise<NativeHarnessStatusSnapshot>
    catalog(engine: NativeExternalEngineId, cwd?: string): Promise<ApexModelCatalog>
    relay(request: NativeRelayRequest): Promise<NativeRelayResult>
  }
  providers: {
    catalog(force?: boolean, harness?: HarnessId): Promise<ApexModelCatalog>
    setEnabled(providerId: string, enabled: boolean, harness?: HarnessId): Promise<ApexModelCatalog>
    setDisabled(providerIds: string[], harness?: HarnessId): Promise<ApexModelCatalog>
    setModelEnabled(modelKey: string, enabled: boolean, harness?: HarnessId): Promise<ApexModelCatalog>
  }
  voice: {
    credentialStatus(): Promise<VoiceCredentialStatus>
    saveApiKey(provider: VoiceCredentialProvider, apiKey: string): Promise<VoiceCredentialStatus>
    deleteApiKey(provider: VoiceCredentialProvider): Promise<VoiceCredentialStatus>
    createRealtimeCall(request: VoiceRealtimeCallRequest): Promise<string>
    transcribe(request: VoiceTranscriptionRequest): Promise<string>
    testSelfHosted(request: VoiceSelfHostedTestRequest): Promise<boolean>
    executeTool(request: VoiceToolRequest, harness: HarnessId): Promise<VoiceToolResult>
  }
  pets: {
    list(): Promise<PetDefinition[]>
    sprite(id: string): Promise<string | null>
  }
  terminal: {
    create(options: TerminalSpawnOptions): Promise<{ terminalId: string; shell: string }>
    bindSession(terminalId: string, sessionPath: string | null): Promise<boolean>
    input(terminalId: string, data: string): void
    resize(terminalId: string, cols: number, rows: number): void
    setActiveContext(terminalId: string, context: TerminalActiveContext): void
    clearActiveContext(terminalId: string): void
    kill(terminalId: string): Promise<boolean>
    onData(callback: (event: TerminalDataEvent) => void): () => void
    onExit(callback: (event: TerminalExitEvent) => void): () => void
  }
  backgroundJobs: {
    list(): Promise<BackgroundJobSnapshot[]>
    stop(key: string): Promise<boolean>
    dismiss(key: string): Promise<boolean>
    onEvent(callback: (event: BackgroundJobEvent) => void): () => void
  }
  desktopUi?: {
    onCommand(callback: (command: DesktopUiCommand) => void): () => void
    respond(result: DesktopUiCommandResult): Promise<void>
  }
  design?: {
    listWorkspaces(cwd?: string): Promise<{ root: string; scope: 'project' | 'global'; workspaces: DesignWorkspaceInfo[] }>
    readWorkspace(cwd: string | undefined, slug: string): Promise<DesignWorkspaceInfo | null>
    createWorkspace(cwd: string | undefined, input: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean }): Promise<DesignWorkspaceInfo>
    renameWorkspace(cwd: string | undefined, slug: string, name: string): Promise<DesignWorkspaceInfo>
    deleteWorkspace(cwd: string | undefined, slug: string): Promise<boolean>
    captureApp(cwd: string | undefined, slug: string): Promise<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }>
    addFrame(cwd: string | undefined, slug: string, input: { kind?: 'whiteboard' | 'html'; file?: string; label?: string; preset?: DesignPreset; html?: string }): Promise<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }>
    updateFrame(cwd: string | undefined, slug: string, file: string, patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>): Promise<DesignWorkspaceInfo>
    renameFrame(cwd: string | undefined, slug: string, file: string, to: string): Promise<{ workspace: DesignWorkspaceInfo; file: string }>
    duplicateFrame(cwd: string | undefined, slug: string, file: string): Promise<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }>
    deleteFrame(cwd: string | undefined, slug: string, file: string): Promise<DesignWorkspaceInfo>
    readBoard(cwd: string | undefined, slug: string, file: string): Promise<DesignBoardBundle>
    writeBoard(cwd: string | undefined, slug: string, file: string, document: DesignBoardDocument, revision: string): Promise<{ mtimeMs: number; revision: string }>
    saveBoardSnapshot(cwd: string | undefined, slug: string, file: string, bytes: Uint8Array): Promise<string>
    readBundle(cwd: string | undefined, slug: string, file: string): Promise<DesignBundle>
    readImageAsset(cwd: string | undefined, slug: string, file: string): Promise<DesignAssetPayload>
    writeHtml(cwd: string | undefined, slug: string, file: string, html: string, expectedRevision?: string): Promise<{ mtimeMs: number; revision: string }>
    importFiles(cwd: string | undefined, slug?: string): Promise<{ workspace: DesignWorkspaceInfo; frames: DesignFrameLayout[] } | null>
    importBytes(cwd: string | undefined, slug: string | undefined, files: Array<{ name: string; base64: string }>): Promise<{ workspace: DesignWorkspaceInfo; frames: DesignFrameLayout[] }>
    importFolder(cwd: string | undefined, name?: string): Promise<DesignWorkspaceInfo | null>
    exportFrame(cwd: string | undefined, slug: string, file: string, format: DesignExportFormat, scale?: number, saveAs?: boolean): Promise<DesignExportResult | null>
    reportState(sessionFile: string | undefined, state: DesignState): Promise<void>
    watchWorkspace(cwd: string | undefined, slug: string | null): Promise<void>
    onEvent(callback: (event: DesignBridgeEvent) => void): () => void
  }
  widgets?: {
    list(cwd?: string): Promise<WidgetListing>
    read(cwd: string | undefined, slug: string): Promise<WidgetBundle | null>
    save(cwd: string | undefined, input: SaveWidgetInput): Promise<WidgetBundle>
    delete(cwd: string | undefined, slug: string): Promise<boolean>
    readState(cwd: string | undefined, slug: string): Promise<unknown>
    writeState(cwd: string | undefined, slug: string, state: unknown): Promise<{ bytes: number; updatedAt: number; stateRevision?: string }>
    watch(cwd: string | undefined, active: boolean): Promise<void>
    reportState(sessionFile: string | undefined, state: WidgetState): Promise<void>
    onEvent(callback: (event: WidgetBridgeEvent) => void): () => void
  }
  taskWorkflow: {
    cleanupWorktree(runtimeId: string, session: string, token: string, confirmation: 'remove-worktree', options?: { deleteBranch?: boolean }): Promise<void>
  }
  git: {
    push(cwd: string, options?: { setUpstream?: boolean }): Promise<ProcessOutcome>
    branchDiff(cwd: string, path?: string): Promise<GitBranchDiff>
    commits(cwd: string, limit?: number): Promise<GitCommit[]>
    commitDiff(cwd: string, sha: string, path?: string): Promise<GitCommitDiff>
    prStatus(cwd: string): Promise<GitPrStatus>
    createPr(cwd: string, input: CreatePrInput): Promise<GitPrStatus>
    status(cwd: string): Promise<GitStatus>; diff(cwd: string, path?: string, staged?: boolean): Promise<GitDiff>; stage(cwd: string, paths: string[]): Promise<boolean>; unstage(cwd: string, paths: string[]): Promise<boolean>; restore(cwd: string, paths: string[]): Promise<boolean>; commit(cwd: string, message: string): Promise<ProcessOutcome> }
  plugins: {
    list(projectPath?: string, harness?: HarnessId): Promise<PluginCatalog>
    install(source: string, harness?: HarnessId): Promise<ProcessOutcome>
    installExtension(input: ExtensionInstallInput, harness?: HarnessId): Promise<ProcessOutcome>
    setMcpSupport(enabled: boolean, harness?: HarnessId): Promise<ProcessOutcome>
    connectMcp(input: McpConnectionInput, harness?: HarnessId): Promise<ProcessOutcome>
    setMcpEnabled(input: McpStateInput, harness?: HarnessId): Promise<ProcessOutcome>
    setSkillEnabled?(input: SkillStateInput, harness?: HarnessId): Promise<ProcessOutcome>
    mutateCapability(input: CapabilityMutationInput, harness?: HarnessId): Promise<ProcessOutcome>
  }
  settings: { get(): Promise<AppSettings>; update(patch: Partial<AppSettings>): Promise<AppSettings>; resetBrowserData(): Promise<boolean> }
  browser: {
    getExtensionStatus(): Promise<AgentBrowserExtensionStatus>
    onExtensionStatusChanged(callback: (status: AgentBrowserExtensionStatus) => void): () => void
    setActiveSession(sessionKey: string | null): Promise<void>
    setTabPaused(sessionKey: string, tabId: string, paused: boolean): Promise<AgentBrowserTabRecord | null>
    setTabPicking(sessionKey: string, tabId: string, picking: boolean): Promise<AgentBrowserTabRecord | null>
    popOutTab(sessionKey: string, tabId: string): Promise<AgentBrowserTabRecord | null>
    focusExtensionTab(sessionKey: string, tabId: string): Promise<boolean>
    captureSelection(sessionKey: string, tabId: string, pageUrl: string, selector: string): Promise<PromptImage>
    revealSelection(sessionKey: string, tabId: string, pageUrl: string, selector: string): Promise<boolean>
    clearSelection(sessionKey: string, tabId: string, captureId?: string): Promise<boolean>
    state(): Promise<AgentBrowserState>
    attachTab(tabId: string, webContentsId: number): Promise<boolean>
    selectTab(tabId: string): Promise<boolean>
    closeTab(tabId: string): Promise<boolean>
    setPreviewContext(webContentsId: number | null, sessionFile: string | null): Promise<boolean>
    navigateTab(tabId: string, action: 'back' | 'forward' | 'reload' | 'url', url?: string): Promise<boolean>
    onChanged(callback: (state: AgentBrowserState) => void): () => void
    onPointer(callback: (event: AgentBrowserPointerEvent) => void): () => void
    onActivity(callback: (event: AgentBrowserActivityEvent) => void): () => void
  }
  composerAutocomplete?: {
    warm?(request: EditorAutocompleteWarmRequest): Promise<void>
    complete(request: ComposerAutocompleteRequest): Promise<ComposerAutocompleteResult | null>
    cancel(requestId: string): Promise<void>
  }
  editorAutocomplete?: {
    warm?(request: EditorAutocompleteWarmRequest): Promise<void>
    complete(request: EditorAutocompleteRequest): Promise<EditorAutocompleteResult | null>
    cancel(requestId: string): Promise<void>
  }
  editorTools?: {
    format(root: string, path: string, text: string, harness?: HarnessId): Promise<EditorFormatResult>
    diagnostics(root: string, path: string, harness?: HarnessId): Promise<EditorDiagnosticsResult>
  }
  schedules: {
    list(harness?: HarnessId): Promise<AutomationScheduleRecord[]>
    preview(timing: ScheduleTiming, count?: number): Promise<SchedulePreview>
    create(input: ScheduleInput, harness?: HarnessId): Promise<AutomationScheduleRecord>
    update(id: string, patch: SchedulePatch): Promise<AutomationScheduleRecord>
    pause(id: string): Promise<AutomationScheduleRecord>
    resume(id: string): Promise<AutomationScheduleRecord>
    delete(id: string): Promise<boolean>
    runNow(id: string): Promise<ScheduleRunRecord>
    onChanged(callback: (event: ScheduleChangeEvent) => void): () => void
  }
}

declare global { interface Window { apex: ApexApi } }
