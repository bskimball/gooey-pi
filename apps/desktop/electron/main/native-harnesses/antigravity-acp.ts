import { AntigravityPrediction, predictionInstruction } from './antigravity-prediction'
import {
  DEFAULT_STALLED_TOOL_TIMEOUT_MS,
  canToolBackground,
  createStalledToolWatchdogState,
  findWatchableTools,
  formatPromptTimeoutError,
  formatStalledToolNudge,
  formatStalledToolUpdateNote,
  stepStalledToolWatchdog,
  toolWatchdogTimeoutMs,
  type StalledToolWatchdogSnapshot,
} from './antigravity-watchdog'
import {
  PROMPT_TIMEOUT_ERROR_CODE,
  PromptTimeoutError,
  isContextOverflowError,
} from './continuity'
import { withLoopbackNoProxy } from './child-environment'
import { workspaceKey } from './session-store'
import { isRecord } from 'apex-core/validation'
import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, sep } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  APEX_THINKING_LEVELS, type ApexContextUsage, type ApexEventEnvelope, type ApexModelCatalog,
  type ApexModelDescriptor, type ApexThinkingLevel, type PromptImage, type RuntimeInfo,
} from 'apex-core/types/api'
import {
  AcpJsonRpcPeer, JsonRpcClosedError, JsonRpcRemoteError, decodeAcpInitializeResult,
  decodeAcpSessionList, decodeAcpNewSessionResult, decodeAcpPermissionRequest, decodeAcpPromptResult,
  decodeAcpSessionUpdateParams, decodeAcpSetConfigOptionResult, extractAcpOutput, extractAcpOutputText,
  findAcpConfigOption, flattenAcpConfigValues, sanitizeAcpDisplayText, semverAtLeast,
  type AcpConfigOption, type AcpNewSessionResult, type AcpPermissionOption,
  type AcpPermissionRequest, type AcpPromptResult, type AcpRequestActivity, type AcpSessionUpdate,
} from './acp-jsonrpc'
import type { ToolImage } from './tool-result-content'
import { createAntigravityDaemonActor, type AntigravityCapabilities, type AntigravityDaemonActor } from './antigravityDaemonMachine'

export const ANTIGRAVITY_PROVIDER_ID = 'antigravity'
export const ANTIGRAVITY_RUNTIME_PREFIX = 'antigravity:'
export const STRIPPED_AGY_ENV_VARS = [
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION',
] as const

const STRIPPED_AGY_ENV_PATTERN = new RegExp(`^(${STRIPPED_AGY_ENV_VARS.join('|')})$`, 'i')
const AUTH_ERROR_PATTERN = /\b(unauthenticated|unauthorized|auth(?:enticat\w*|oriz\w*|_\w+)?|login|logged\s+in|sign[\s-]?in|401|403)\b/i
const PROMPT_STEER_MIN_VERSION = [1, 5, 0] as const
const DEFAULT_RPC_TIMEOUT_MS = 60_000
const DEFAULT_CONTEXT_WINDOW = 1_000_000
const DEFAULT_MAX_TOKENS = 65_536

export interface AcpMcpServerConfig {
  type: 'http' | 'stdio' | 'sse'; name: string; url?: string
  headers?: Array<{ name: string; value: string }>; command?: string; args?: string[]
  env?: Array<{ name: string; value: string }>
}
export interface AcpSpawnedProcess {
  stdin: Writable; stdout: Readable
  exited: Promise<{ code: number | null; signal: string | null }>; terminate(): void
}
export type AcpProcessSpawner = (
  executable: string, argv: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv },
) => AcpSpawnedProcess
export interface ResolveAgyOptions { cwd?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; homeDir?: string }
export interface AntigravityClientOptions {
  executablePath?: string; cwd?: string; clientVersion?: string; autoApprove?: boolean
  deferOverflow?: boolean
  spawner?: AcpProcessSpawner; onEvent?: (envelope: ApexEventEnvelope) => void
  requestTimeoutMs?: number; promptTimeoutMs?: number; stalledToolTimeoutMs?: number
}
export interface AntigravityStartSessionOptions {
  permissionMode?: 'full' | 'supervised'
  cwd: string; sessionId?: string; model?: string; thinkingLevel?: string
  mcpServers?: AcpMcpServerConfig[]; systemPromptAppend?: string
  promptPredictions?: () => boolean
}
export type AntigravityCommand =
  | { type: 'prompt'; message: string; images?: PromptImage[] }
  | { type: 'compact' }
  | { type: 'set_permission_mode'; mode: 'full' | 'supervised' }
  | { type: 'steer' | 'follow_up'; message: string; images?: PromptImage[] }
  | { type: 'abort'; waitForEnd?: boolean }
  | { type: 'set_model'; modelId: string; provider?: string }
  | { type: 'set_thinking_level'; level: string }
export interface PermissionDialogResponse { optionId?: string; value?: string; cancelled?: boolean }
export interface TrackedAcpTool {
  output?: string
  images?: ToolImage[]
  details?: unknown
  toolCallId: string
  toolName: string
  nameFromTitle?: boolean
  isDaemon?: boolean
  backgrounded?: boolean
  title?: string
  args: unknown
  lastActivityAt?: number
}
export interface AcpTranslationState {
  mcpServerNames: ReadonlySet<string>
  prediction?: AntigravityPrediction
  tools: Map<string, TrackedAcpTool>
  daemonToolIds?: Set<string>
  modelConfig?: AcpConfigOption; thoughtConfig?: AcpConfigOption
  currentModelId?: string; currentThinkingLevel?: string; contextWindow?: number; contextUsage?: ApexContextUsage
  /** Replaces an Antigravity spill-file reference with the tool output it points to. */
  resolveSpilledOutput?(text: string): string | undefined
}

const SPILL_REFERENCE = /^file:\/\/\S+[\\/]\.system_generated[\\/]steps[\\/]\d+[\\/]output\.txt$/
const MAX_SPILL_BYTES = 256 * 1024

/**
 * Antigravity writes large tool results to its brain directory and reports only a
 * `file://` reference. Read it back so transcripts and delegated-task status see
 * the real output. Only files inside the Antigravity brain directory are read.
 */
export function resolveAntigravitySpilledOutput(
  text: string,
  brainRoot = join(homedir(), '.gemini', 'antigravity-cli', 'brain'),
): string | undefined {
  const reference = text.trim()
  if (!SPILL_REFERENCE.test(reference)) return undefined
  try {
    const root = realpathSync(brainRoot)
    const target = realpathSync(fileURLToPath(reference))
    const inside = relative(root, target)
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return undefined
    const size = statSync(target).size
    const fd = openSync(target, 'r')
    try {
      const buffer = Buffer.alloc(Math.min(size, MAX_SPILL_BYTES))
      const read = readSync(fd, buffer, 0, buffer.length, 0)
      const content = buffer.subarray(0, read).toString('utf8')
      return size > MAX_SPILL_BYTES ? `${content}\n[truncated]` : content
    } finally {
      closeSync(fd)
    }
  } catch {
    return undefined
  }
}

/** Restores spilled tool results in a stored transcript. Unchanged messages keep their identity. */
export function hydrateAntigravitySpilledOutputs<T extends { parts: ReadonlyArray<{ type: string }> }>(
  messages: T[],
  resolve: (text: string) => string | undefined = resolveAntigravitySpilledOutput,
): T[] {
  let changed = false
  const next = messages.map((message) => {
    let partsChanged = false
    const parts = message.parts.map((part) => {
      if (part.type !== 'toolResult') return part
      const result = part as { type: string; text?: unknown }
      if (typeof result.text !== 'string' || !result.text.startsWith('file://')) return part
      const content = resolve(result.text)
      if (content === undefined) return part
      partsChanged = true
      return { ...result, text: content }
    })
    if (!partsChanged) return message
    changed = true
    return { ...message, parts }
  })
  return changed ? next : messages
}
type PermissionOutcome = { outcome: { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' } }
interface PendingPermission {
  dialogId: string; runtimeId: string; sessionId: string
  options: readonly AcpPermissionOption[]; resolve: (result: PermissionOutcome) => void
}
interface ActiveTurn {
  controller: AbortController
  activeRequest: Promise<AcpPromptResult>
  steers: number
  turnToolIds: Set<string>
  watchdogState: StalledToolWatchdogSnapshot
  watchdogTimer?: ReturnType<typeof setTimeout>
  watchdogDeadlineAt?: number
  watchdogPausedAt?: number
  watchdogPendingRefresh?: Set<string>
  watchdogSteerRequest?: Promise<AcpPromptResult>
  watchdogError?: PromptTimeoutError
}
interface ManagedSession {
  promptActivity: AcpRequestActivity
  predicts: boolean
  daemonGeneration: number
  options: AntigravityStartSessionOptions
  sessionId: string; runtimeId: string; cwd: string; translation: AcpTranslationState
  availableThinkingLevels: ApexThinkingLevel[]; activeTurn?: ActiveTurn
}

const normalizeModelId = (modelId: string): string =>
  modelId.startsWith(`${ANTIGRAVITY_PROVIDER_ID}/`) ? modelId.slice(ANTIGRAVITY_PROVIDER_ID.length + 1) : modelId

const isThinkingLevel = (value: string): value is ApexThinkingLevel =>
  (APEX_THINKING_LEVELS as readonly string[]).includes(value)

function isInsideDirectory(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

export const toAntigravityRuntimeId = (sessionId: string): string => `${ANTIGRAVITY_RUNTIME_PREFIX}${sessionId}`

export const fromAntigravityRuntimeId = (runtimeId: string): string | undefined =>
  runtimeId.startsWith(ANTIGRAVITY_RUNTIME_PREFIX) ? runtimeId.slice(ANTIGRAVITY_RUNTIME_PREFIX.length) : undefined

/** Verifies an advertised Antigravity tier against `PI_AGY_ALLOWED_TIER_PREFIXES` (default `g1-`); non-blocking if absent. */
export function isAllowedAntigravityTier(tierId: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const normalized = tierId?.trim().toLowerCase()
  if (!normalized) return true
  const prefixes = (env.PI_AGY_ALLOWED_TIER_PREFIXES ?? 'g1-').split(',').map((p) => p.trim().toLowerCase()).filter(Boolean)
  return prefixes.some((prefix) => normalized.startsWith(prefix))
}

/** Detects Antigravity ACP auth/login errors eligible for one-shot pre-prompt recovery. */
export function isAntigravityAuthError(error: unknown): boolean {
  if (error instanceof JsonRpcRemoteError) {
    if (error.rpc.code === -32000 || error.rpc.code === 401 || error.rpc.code === 403 || AUTH_ERROR_PATTERN.test(error.rpc.message)) {
      return true
    }
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : (error as { message?: unknown })?.message
  return typeof message === 'string' && AUTH_ERROR_PATTERN.test(message)
}

/** Strips Google/Gemini API key and Vertex env vars so `agy` uses subscription auth. */
export function sanitizeAgyEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const sanitized = withLoopbackNoProxy(env)
  for (const key of Object.keys(sanitized)) if (STRIPPED_AGY_ENV_PATTERN.test(key)) delete sanitized[key]
  return sanitized
}

/** Discovers `agy` / `agy.exe` from config, env, user install dirs, or PATH outside the workspace. */
export function resolveAgyExecutable(configuredPath?: string, options: ResolveAgyOptions = {}): string {
  const platform = options.platform ?? process.platform
  const isWindows = platform === 'win32'
  const executableName = isWindows ? 'agy.exe' : 'agy'
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const cwd = options.cwd ?? process.cwd()

  const explicit = configuredPath?.trim() || env.PI_AGY_BIN?.trim() || env.AGY_BINARY?.trim()
  const userInstallDir = isWindows ? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'agy', 'bin') : undefined) : join(home, '.local', 'bin')
  const pathDirs = (env.PATH ?? '').split(delimiter).map((s) => s.trim()).filter((s) => s.length > 0 && isAbsolute(s))
  const candidates = explicit
    ? [explicit]
    : [userInstallDir, ...pathDirs].filter((dir): dir is string => typeof dir === 'string' && isAbsolute(dir)).map((dir) => join(dir, executableName))

  let workspaceReal: string | undefined
  try { workspaceReal = realpathSync(cwd) } catch { workspaceReal = undefined }

  for (const candidate of candidates) {
    if (!isAbsolute(candidate) || (isWindows && !candidate.toLowerCase().endsWith('.exe'))) continue
    try {
      const resolved = realpathSync(candidate)
      if ((isWindows && !resolved.toLowerCase().endsWith('.exe')) || (workspaceReal && isInsideDirectory(workspaceReal, resolved))) continue
      if (!statSync(resolved).isFile()) continue
      accessSync(resolved, constants.X_OK)
      return resolved
    } catch { /* Skip non-existent or non-executable candidates. */ }
  }

  throw new Error('Antigravity CLI (agy) not found outside the workspace. Install agy or set PI_AGY_BIN / AGY_BINARY to its trusted absolute executable path.')
}

export const ANTIGRAVITY_SUBAGENT_TOOL_NAME = 'antigravity_subagent'
const SUBAGENT_TOOL_NAME_PATTERN = /^(?:start_subagent|spawn_subagent|subagent|run_subagent)\b/i
const SUBAGENT_LIKE_TEXT_PATTERN = /\b(?:sub-?agent|agent|delegate|worker)\b/i

/** Detects Antigravity native sub-agent tool calls from ACP `tool_call` / `tool_call_update` payloads. */
export function classifyAntigravitySubagentTool(
  update: Pick<AcpSessionUpdate, 'kind' | 'title' | 'rawInput'>,
): boolean {
  const kind = update.kind?.trim() ?? ''
  const title = update.title?.trim() ?? ''
  if (
    SUBAGENT_TOOL_NAME_PATTERN.test(kind) ||
    SUBAGENT_TOOL_NAME_PATTERN.test(title) ||
    kind.toLowerCase().includes('start_subagent') ||
    title.toLowerCase().includes('start_subagent')
  ) {
    return true
  }
  const input =
    update.rawInput && typeof update.rawInput === 'object' && !Array.isArray(update.rawInput)
      ? (update.rawInput as Record<string, unknown>)
      : undefined
  if (!input) return false
  const hasSubagentFields =
    typeof input.subagent === 'string' ||
    typeof input.subagent_type === 'string' ||
    typeof input.agent_type === 'string' ||
    (typeof input.role === 'string' && (typeof input.task === 'string' || typeof input.prompt === 'string'))
  return hasSubagentFields && (SUBAGENT_LIKE_TEXT_PATTERN.test(kind) || SUBAGENT_LIKE_TEXT_PATTERN.test(title))
}

function unwrapAcpMcpTool(rawInput: unknown, registered: ReadonlySet<string>): { toolName: string; args: unknown } | undefined {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return undefined
  const rec = rawInput as Record<string, unknown>
  const toolName = typeof rec.ToolName === 'string' && rec.ToolName.trim()
    ? rec.ToolName.trim()
    : typeof rec.toolName === 'string' && rec.toolName.trim()
      ? rec.toolName.trim()
      : undefined
  if (!toolName) return undefined
  const rawServer = typeof rec.ServerName === 'string' && rec.ServerName.trim()
    ? rec.ServerName.trim()
    : typeof rec.serverName === 'string' && rec.serverName.trim()
      ? rec.serverName.trim()
      : undefined
  // ACP may append an eight-hex session suffix to a registered HTTP server.
  const base = rawServer?.replace(/_[0-9a-f]{8}$/i, '')
  const serverName = rawServer && !registered.has(rawServer) && base && registered.has(base) ? base : rawServer
  const args = rec.Arguments !== undefined ? rec.Arguments : rec.arguments !== undefined ? rec.arguments : {}
  return {
    toolName: serverName ? `mcp__${serverName}__${toolName}` : toolName,
    args,
  }
}

function buildAcpToolArgs(update: AcpSessionUpdate, existingArgs: unknown, isSubagent: boolean): unknown {
  const base = update.rawInput !== undefined ? update.rawInput : existingArgs
  if (isSubagent && update.title) {
    if (base && typeof base === 'object' && !Array.isArray(base)) {
      const record = base as Record<string, unknown>
      return record.title === undefined ? { title: update.title, ...record } : record
    }
    if (base === undefined) return { title: update.title }
  }
  return base !== undefined ? base : update.title ? { title: update.title } : {}
}

function isPlaceholderToolName(name?: string): boolean {
  const normalized = name?.trim().toLowerCase()
  return !normalized || normalized === 'other' || normalized === 'tool'
}

function resolveAcpToolName(update: AcpSessionUpdate, existing?: string): { toolName: string; nameFromTitle: boolean } {
  if (existing && !isPlaceholderToolName(existing)) return { toolName: existing, nameFromTitle: false }
  const kind = update.kind?.trim()
  if (kind && !isPlaceholderToolName(kind)) return { toolName: kind, nameFromTitle: false }
  const title = update.title?.trim()
  if (title) return { toolName: title, nameFromTitle: true }
  return { toolName: existing?.trim() || 'tool', nameFromTitle: false }
}

export const createAcpTranslationState = (servers: readonly AcpMcpServerConfig[] = []): AcpTranslationState => ({
  tools: new Map(), daemonToolIds: new Set(), mcpServerNames: new Set(servers.map(server => server.name)),
})

/**
 * Pure translator mapping a single ACP `session/update` payload to zero or more
 * Apex event payloads matching `apps/desktop/src/lib/events/reduce.ts`.
 */
export function translateAcpSessionUpdate(
  update: AcpSessionUpdate,
  state: AcpTranslationState,
): Array<Record<string, unknown>> {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const block = update.content && !Array.isArray(update.content) && 'type' in update.content ? update.content : undefined
      const text = block?.type === 'text' ? block.text : undefined
      const delta = text && state.prediction ? state.prediction.push(text) : text
      return delta ? [{ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } }] : []
    }
    case 'agent_thought_chunk': {
      const block = update.content && !Array.isArray(update.content) && 'type' in update.content ? update.content : undefined
      const text = block?.type === 'text' ? block.text : undefined
      return text ? [{ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: text } }] : []
    }
    case 'tool_call': {
      const toolCallId = update.toolCallId ?? `acp-tool-${state.tools.size + 1}`
      const mcp = unwrapAcpMcpTool(update.rawInput, state.mcpServerNames)
      const isSubagent = !mcp && classifyAntigravitySubagentTool(update)
      const resolved = mcp
        ? { toolName: mcp.toolName, nameFromTitle: false }
        : isSubagent
          ? { toolName: ANTIGRAVITY_SUBAGENT_TOOL_NAME, nameFromTitle: false }
          : resolveAcpToolName(update)
      const toolName = resolved.toolName
      const args = mcp ? mcp.args : buildAcpToolArgs(update, undefined, isSubagent)
      const isDaemon = [args, update.rawInput].some((input) => isRecord(input) && input.IsDaemon === true)
        || state.daemonToolIds?.has(toolCallId) === true
      if (isDaemon) state.daemonToolIds?.add(toolCallId)
      state.tools.set(toolCallId, {
        toolCallId,
        toolName,
        nameFromTitle: resolved.nameFromTitle,
        isDaemon,
        title: update.title,
        args,
        lastActivityAt: Date.now(),
      })
      const start = { type: 'tool_execution_start', toolCallId, toolName, args }
      if (update.status !== 'completed' && update.status !== 'failed' && update.status !== 'cancelled' && update.rawOutput === undefined && !update.content) return [start]
      return [start, ...translateAcpSessionUpdate({ ...update, toolCallId, sessionUpdate: 'tool_call_update' }, state)]
    }
    case 'tool_call_update': {
      const toolCallId = update.toolCallId ?? ''
      if (!toolCallId) return []
      const existing = state.tools.get(toolCallId)
      const mcp = unwrapAcpMcpTool(update.rawInput, state.mcpServerNames)
      const isSubagent = !mcp && (existing?.toolName === ANTIGRAVITY_SUBAGENT_TOOL_NAME || classifyAntigravitySubagentTool(update))
      const resolved = mcp
        ? { toolName: mcp.toolName, nameFromTitle: false }
        : isSubagent
          ? { toolName: ANTIGRAVITY_SUBAGENT_TOOL_NAME, nameFromTitle: false }
          : resolveAcpToolName(update, existing?.toolName)
      const toolName = resolved.toolName
      const nameFromTitle = mcp || isSubagent
        ? false
        : existing && !isPlaceholderToolName(existing.toolName)
          ? existing.nameFromTitle === true
          : resolved.nameFromTitle
      const args = mcp ? mcp.args : buildAcpToolArgs(update, existing?.args, isSubagent)
      const isDaemon = existing?.isDaemon === true
        || state.daemonToolIds?.has(toolCallId) === true
        || [args, existing?.args, update.rawInput].some((input) => isRecord(input) && input.IsDaemon === true)
      if (isDaemon) state.daemonToolIds?.add(toolCallId)
      const raw = extractAcpOutput(update.rawOutput)
      const display = extractAcpOutput(update.content)
      const images = display.images ?? raw.images ?? existing?.images
      const reportedText = raw.text || display.text || update.error || existing?.output || ''
      const terminal = update.status === 'completed' || update.status === 'failed' || update.status === 'cancelled'
      const outputText = (terminal && reportedText && state.resolveSpilledOutput?.(reportedText)) || reportedText
      const details = raw.details ?? display.details ?? existing?.details
      const payload = {
        content: [...(outputText ? [{ type: 'text', text: outputText }] : []), ...(images ?? [])],
        ...(details !== undefined ? { details } : {}),
      }
      if (terminal) {
        state.tools.delete(toolCallId)
        const daemonStopped = update.status === 'cancelled' && isDaemon
        return [{ type: 'tool_execution_end', toolCallId, toolName, result: payload, isError: update.status !== 'completed' && !daemonStopped }]
      }
      state.tools.set(toolCallId, {
        toolCallId,
        toolName,
        nameFromTitle,
        isDaemon,
        args,
        title: update.title ?? existing?.title,
        output: outputText,
        images,
        details,
        lastActivityAt: Date.now(),
      })
      return [{ type: 'tool_execution_update', toolCallId, toolName, args, partialResult: payload }]
    }
    case 'usage_update': {
      const contextWindow =
        typeof update.size === 'number' && Number.isSafeInteger(update.size) && update.size > 0
          ? update.size
          : state.contextWindow ?? 0
      if (contextWindow > 0) state.contextWindow = contextWindow
      const tokens =
        typeof update.used === 'number' && Number.isSafeInteger(update.used) && update.used >= 0 ? update.used : null
      const percent =
        tokens !== null && contextWindow > 0 ? Math.min(100, Math.round((tokens / contextWindow) * 1000) / 10) : null
      const contextUsage: ApexContextUsage = { tokens, contextWindow, percent }
      state.contextUsage = contextUsage
      return [{ type: 'context_usage', tokens, contextWindow, percent, contextUsage }]
    }
    case 'config_option_update': {
      if (update.configOptions) {
        const model = findAcpConfigOption(update.configOptions, 'model')
        const thought = findAcpConfigOption(update.configOptions, 'thought_level')
        if (model) {
          state.modelConfig = model
          if (model.currentValue) state.currentModelId = model.currentValue
        }
        state.thoughtConfig = thought
        state.currentThinkingLevel = thought?.currentValue
      }
      return []
    }
    default:
      return []
  }
}

/**
 * Pure mapper converting ACP `session/new` model & config metadata into an Apex `ApexModelCatalog`.
 */
export function mapAcpModelsToCatalog(
  newSessionResult: AcpNewSessionResult,
  options: { apexVersion?: string; acceptsImages?: boolean; contextWindow?: number } = {},
): ApexModelCatalog {
  const modelConfig = findAcpConfigOption(newSessionResult.configOptions, 'model')
  const thoughtConfig = findAcpConfigOption(newSessionResult.configOptions, 'thought_level')
  const inventoryIds = (newSessionResult.models?.availableModels ?? []).map((item) => item.modelId)
  const hasLevelVariants = inventoryIds.some(id => APEX_THINKING_LEVELS.some(level => id.endsWith(`-${level}`)))
  const globalThoughtLevels = flattenAcpConfigValues(thoughtConfig).map((entry) => entry.value).filter(isThinkingLevel)

  const seen = new Map<string, { id: string; name: string }>()
  for (const item of flattenAcpConfigValues(modelConfig)) {
    seen.set(item.value, { id: item.value, name: item.name || item.value })
  }
  if (seen.size === 0) {
    for (const item of newSessionResult.models?.availableModels ?? []) {
      if (!seen.has(item.modelId)) seen.set(item.modelId, { id: item.modelId, name: item.name || item.modelId })
    }
  }

  const input: Array<'text' | 'image'> = options.acceptsImages ? ['text', 'image'] : ['text']
  const contextWindow = options.contextWindow ?? DEFAULT_CONTEXT_WINDOW
  const models: ApexModelDescriptor[] = [...seen.values()].map(({ id, name }) => {
    const inventoryLevels = APEX_THINKING_LEVELS.filter((level) => inventoryIds.includes(`${id}-${level}`))
    const availableThinkingLevels = hasLevelVariants ? inventoryLevels : [...globalThoughtLevels]
    return {
      key: `${ANTIGRAVITY_PROVIDER_ID}/${id}`, provider: ANTIGRAVITY_PROVIDER_ID, id, name,
      reasoning: availableThinkingLevels.length > 0, input, contextWindow, maxTokens: DEFAULT_MAX_TOKENS,
      availableThinkingLevels, fastModeSupported: false, available: true, enabled: true,
    }
  })
  return {
    apexVersion: options.apexVersion ?? '1.0.0',
    refreshedAt: new Date().toISOString(),
    models,
    providers: [{
      id: ANTIGRAVITY_PROVIDER_ID, name: 'Antigravity', authMethod: 'oauth',
      configured: models.length > 0, modelCount: models.length, availableModelCount: models.length, enabled: true,
    }],
  }
}

function defaultSpawnAcp(executable: string, argv: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }): AcpSpawnedProcess {
  const isWindows = process.platform === 'win32'
  const proc = spawn(executable, argv, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: !isWindows })
  let exitedFlag = false
  const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    proc.on('error', (error) => {
      if (proc.pid === undefined) resolve({ code: null, signal: (error as NodeJS.ErrnoException).code ?? 'spawn_error' })
    })
    proc.once('exit', (code, signal) => { exitedFlag = true; resolve({ code, signal }) })
  })
  const terminate = () => {
    if (exitedFlag || !proc.pid) return
    exitedFlag = true
    if (isWindows) {
      const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/F', '/T', '/PID', String(proc.pid)], { stdio: 'ignore', windowsHide: true, timeout: 5_000 })
      killer.once('error', () => proc.kill())
      killer.once('exit', code => { if (code !== 0) proc.kill() })
      return
    }
    try { process.kill(-proc.pid, 'SIGTERM') } catch { proc.kill('SIGTERM') }
  }
  return { stdin: proc.stdin!, stdout: proc.stdout!, exited, terminate }
}

function buildPromptBlocks(message: string, images?: PromptImage[]): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = []
  if (message.length > 0) blocks.push({ type: 'text', text: message })
  for (const image of images ?? []) blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data })
  return blocks
}

// ACP's terminal sandbox is a process flag, not a session config option. Never
// share an unsandboxed daemon with Supervised sessions.
export class AntigravityAcpClient {
  private readonly full: AcpDaemon
  private readonly supervised: AcpDaemon
  private readonly primary: AcpDaemon
  private readonly subscribers = new Set<(envelope: ApexEventEnvelope) => void>()
  private eventSink: (envelope: ApexEventEnvelope) => void
  private eventSequence = 0

  constructor(options: AntigravityClientOptions = {}) {
    this.eventSink = options.onEvent ?? (() => undefined)
    const onEvent = ({ runtimeId, event }: ApexEventEnvelope) => this.emit(runtimeId, event)
    this.full = new AcpDaemon({ ...options, autoApprove: true, onEvent })
    this.supervised = new AcpDaemon({ ...options, autoApprove: false, onEvent })
    this.primary = options.autoApprove ? this.full : this.supervised
  }

  private owner(runtimeId: string) {
    return this.full.has(runtimeId) ? this.full : this.supervised
  }

  getDaemonSnapshot() {
    const other = this.primary === this.full ? this.supervised : this.full
    return other.getDaemonSnapshot().value === 'ready' ? other.getDaemonSnapshot() : this.primary.getDaemonSnapshot()
  }
  sessionCwd(sessionId: string) { return this.primary.sessionCwd(sessionId) }
  discoverModels(cwd?: string) { return this.primary.discoverModels(cwd) }
  listRuntimes() { return [...this.full.listRuntimes(), ...this.supervised.listRuntimes()] }
  ownsPermission(runtimeId: string, dialogId: string) { return this.supervised.ownsPermission(runtimeId, dialogId) }
  respondToPermission(dialogId: string, response: PermissionDialogResponse) { return this.supervised.respondToPermission(dialogId, response) }
  stopSession(runtimeId: string, replacing = false) { return this.owner(runtimeId).stopSession(runtimeId, replacing) }
  async dispose() { await Promise.all([this.full.dispose(), this.supervised.dispose()]) }

  async startSession(options: AntigravityStartSessionOptions) {
    const target = options.permissionMode === undefined ? this.primary : options.permissionMode === 'full' ? this.full : this.supervised
    if (options.sessionId) {
      const id = toAntigravityRuntimeId(options.sessionId)
      const other = target === this.full ? this.supervised : this.full
      if (other.has(id)) throw new Error('Antigravity session is already open in another permission mode')
    }
    return target.startSession(options)
  }

  async sendCommand(runtimeId: string, command: AntigravityCommand): Promise<unknown> {
    const source = this.owner(runtimeId)
    if (command.type !== 'set_permission_mode') return source.sendCommand(runtimeId, command)
    const target = command.mode === 'full' ? this.full : this.supervised
    const options = source.resumeOptions(runtimeId)
    if (source !== target) {
      await source.stopSession(runtimeId, true)
      try {
        await target.startSession({ ...options, permissionMode: command.mode })
      } catch (error) {
        try {
          await source.startSession(options)
        } catch (restoreError) {
          this.emit(runtimeId, { type: 'runtime_exit', expected: false, code: null, signal: null, error: String(restoreError) })
        }
        throw error
      }
    }
    return { permissionMode: command.mode }
  }

  setEventSink(sink: (envelope: ApexEventEnvelope) => void): void { this.eventSink = sink }
  subscribe(sink: (envelope: ApexEventEnvelope) => void): () => void {
    this.subscribers.add(sink)
    return () => { this.subscribers.delete(sink) }
  }
  private emit(runtimeId: string, event: Record<string, unknown>): void {
    const envelope: ApexEventEnvelope = { runtimeId, event, sequence: ++this.eventSequence }
    this.eventSink(envelope)
    for (const subscriber of this.subscribers) {
      try { subscriber(envelope) } catch { /* Subscriber errors must not disrupt the daemon. */ }
    }
  }
}

class AcpDaemon {
  private readonly daemon: AntigravityDaemonActor = createAntigravityDaemonActor()
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly pendingPermissions = new Map<string, PendingPermission>()
  private readonly eventSink: (envelope: ApexEventEnvelope) => void
  private permissionSeq = 0
  private peer: AcpJsonRpcPeer | undefined
  private child: AcpSpawnedProcess | undefined
  private initPromise: Promise<void> | undefined
  private readonly spawner: AcpProcessSpawner
  private readonly clientVersion: string
  private readonly autoApprove: boolean
  private readonly deferOverflow: boolean
  private readonly executablePath?: string
  private readonly defaultCwd: string
  private readonly requestTimeoutMs: number
  private readonly promptTimeoutMs: number
  private readonly stalledToolTimeoutMs: number

  constructor(options: AntigravityClientOptions = {}) {
    this.executablePath = options.executablePath
    this.defaultCwd = options.cwd ?? process.cwd()
    this.clientVersion = options.clientVersion ?? '1.0.0'
    this.autoApprove = options.autoApprove ?? false
    this.deferOverflow = options.deferOverflow ?? false
    this.spawner = options.spawner ?? defaultSpawnAcp
    this.eventSink = options.onEvent ?? (() => undefined)
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
    this.promptTimeoutMs = options.promptTimeoutMs ?? (options.requestTimeoutMs || 30 * 60_000)
    this.stalledToolTimeoutMs = options.stalledToolTimeoutMs ?? DEFAULT_STALLED_TOOL_TIMEOUT_MS
  }

  getDaemonSnapshot() { return this.daemon.getSnapshot() }
  private emit(runtimeId: string, event: Record<string, unknown>): void {
    this.eventSink({ runtimeId, event })
  }

  has(runtimeId: string) { return this.sessions.has(fromAntigravityRuntimeId(runtimeId) ?? '') }

  resumeOptions(runtimeId: string): AntigravityStartSessionOptions {
    const session = this.requireSession(runtimeId)
    if (session.activeTurn) throw new Error('Wait for the Antigravity turn to finish before changing permissions')
    return {
      ...session.options, sessionId: session.sessionId,
      model: session.translation.currentModelId ?? session.options.model,
      thinkingLevel: session.translation.currentThinkingLevel ?? session.options.thinkingLevel,
    }
  }

  private async ensureDaemonReady(cwd: string): Promise<AcpJsonRpcPeer> {
    const state = this.daemon.getSnapshot().value
    if (state === 'stopping' || state === 'stopped') throw new JsonRpcClosedError('Antigravity ACP client disposed')
    if (this.peer && !this.peer.isClosed && state === 'ready') return this.peer
    if (!this.initPromise) {
      this.initPromise = this.startDaemon(cwd).finally(() => {
        this.initPromise = undefined
      })
    }
    await this.initPromise
    if (!this.peer || this.peer.isClosed) throw new JsonRpcClosedError('Antigravity ACP daemon is not connected')
    return this.peer
  }

  private async startDaemon(cwd: string): Promise<void> {
    this.daemon.send({ type: 'START' })
    const generation = this.daemon.getSnapshot().context.daemonGeneration
    try {
      const executable = this.spawner === defaultSpawnAcp ? resolveAgyExecutable(this.executablePath, { cwd }) : this.executablePath ?? 'agy'
      const argv = ['acp', '--stdio', '--process-per-session']
      if (!this.autoApprove) argv.push('--sandbox')
      const child = this.spawner(executable, argv, { cwd, env: sanitizeAgyEnv(process.env) })
      this.child = child

      const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
        onRequest: (method, params) => {
          if (generation !== this.daemon.getSnapshot().context.daemonGeneration) throw new JsonRpcClosedError('Stale ACP request')
          return this.handleIncomingRequest(method, params)
        },
        onNotification: (method, params) => this.handleNotification(method, params),
        onClose: (error) => {
          for (const session of this.sessions.values()) {
            if (session.daemonGeneration === generation) this.retire(session, false, error.message)
          }
          if (generation !== this.daemon.getSnapshot().context.daemonGeneration) return
          const snapshot = this.daemon.getSnapshot()
          if (snapshot.value !== 'stopping' && snapshot.value !== 'stopped') {
            this.daemon.send({ type: 'FAIL', error: error.message })
          }
          child.terminate()
        },
      })
      this.peer = peer

      void child.exited.then(({ code, signal }) => {
        peer.close(new JsonRpcClosedError(`Antigravity ACP process exited (code=${String(code)}, signal=${String(signal)})`))
      })

      const init = await peer.request(
        'initialize',
        { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'apex', version: this.clientVersion } },
        { timeoutMs: this.requestTimeoutMs, decode: decodeAcpInitializeResult },
      )
      if (init.protocolVersion !== 1) {
        throw new Error(`Unsupported Antigravity ACP protocol version: ${String(init.protocolVersion)}`)
      }

      const capabilities: AntigravityCapabilities = {
        image: init.agentCapabilities?.promptCapabilities?.image === true,
        resume: init.agentCapabilities?.sessionCapabilities?.resume !== undefined,
        load: init.agentCapabilities?.sessionCapabilities?.load !== undefined,
        mcpHttp: init.agentCapabilities?.mcpCapabilities?.http === true,
        systemPromptAppend: init.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true,
        promptSteer: semverAtLeast(init.agentInfo?.version, PROMPT_STEER_MIN_VERSION),
      }
      this.daemon.send({
        type: 'READY',
        capabilities,
        agentName: init.agentInfo?.name ?? null,
        agentVersion: init.agentInfo?.version ?? null,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.peer?.close(new JsonRpcClosedError(message))
      this.child?.terminate()
      this.peer = undefined
      this.child = undefined
      if (this.daemon.getSnapshot().value !== 'failed') this.daemon.send({ type: 'FAIL', error: message })
      throw error
    }
  }

  private handleNotification(method: string, params: unknown): void {
    if (method !== 'session/update') return
    const decoded = decodeAcpSessionUpdateParams(params)
    const session = decoded ? this.sessions.get(decoded.sessionId) : undefined
    if (!decoded || !session) return
    session.promptActivity.refresh?.()
    const update = decoded.update
    const turn = session.activeTurn
    const prevOutput = update.sessionUpdate === 'tool_call_update' && update.toolCallId
      ? session.translation.tools.get(update.toolCallId)?.output
      : undefined
    const events = translateAcpSessionUpdate(update, session.translation)
    if (turn && update.sessionUpdate === 'tool_call') {
      const startedId = typeof events[0]?.toolCallId === 'string' ? events[0].toolCallId : update.toolCallId
      if (startedId) turn.turnToolIds.add(startedId)
    } else if (turn && update.sessionUpdate === 'tool_call_update' && update.toolCallId) {
      const freshOutput = extractAcpOutputText(update.rawOutput) || extractAcpOutputText(update.content)
      if (freshOutput && freshOutput !== prevOutput && turn.turnToolIds.has(update.toolCallId)) {
        turn.watchdogState = stepStalledToolWatchdog(turn.watchdogState, {
          type: 'PROGRESS',
          toolCallId: update.toolCallId,
        })
      }
      const status = typeof update.status === 'string' ? update.status.toLowerCase() : ''
      const terminal = status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'error'
      if (terminal && turn.turnToolIds.has(update.toolCallId)) {
        this.recordAgentProgressWithOpenTools(session, turn, update.toolCallId)
      }
    } else if (turn && update.sessionUpdate === 'agent_message_chunk') {
      const text = extractAcpOutputText(update.content)
      if (text.trim()) this.recordAgentProgressWithOpenTools(session, turn)
    }
    for (const event of events) {
      this.emit(session.runtimeId, event)
    }
    this.syncTurnWatchdog(session)
  }

  private async handleIncomingRequest(method: string, params: unknown): Promise<unknown> {
    if (method !== 'session/request_permission') throw new Error(`Unsupported ACP client request: ${method}`)
    const request = decodeAcpPermissionRequest(params)
    const session = request ? this.sessions.get(request.sessionId) : undefined
    if (!request || !session) return { outcome: { outcome: 'cancelled' } }
    session.promptActivity.refresh?.()
    if (this.autoApprove) {
      this.syncTurnWatchdog(session, request.toolCall?.toolCallId)
      const options = request.options ?? []
      const preferred =
        options.find((opt) => opt.kind === 'allow_once') ??
        options.find((opt) => /allow/i.test(opt.kind)) ??
        options[0]
      return preferred ? { outcome: { outcome: 'selected', optionId: preferred.optionId } } : { outcome: { outcome: 'cancelled' } }
    }
    return this.requestPermissionDialog(session, request)
  }

  private requestPermissionDialog(session: ManagedSession, request: AcpPermissionRequest): Promise<PermissionOutcome> {
    const options = request.options ?? []
    if (options.length === 0) return Promise.resolve({ outcome: { outcome: 'cancelled' } })
    const dialogId = `acp-perm-${++this.permissionSeq}`
    const actionTitle = sanitizeAcpDisplayText(request.toolCall?.title ?? request.toolCall?.kind ?? 'Antigravity action')

    return new Promise((resolve) => {
      this.pendingPermissions.set(dialogId, {
        dialogId, runtimeId: session.runtimeId, sessionId: session.sessionId, options,
        resolve: (result) => {
          resolve(result)
          session.promptActivity.refresh?.()
          this.syncTurnWatchdog(session, request.toolCall?.toolCallId)
        },
      })
      session.promptActivity.refresh?.()
      this.syncTurnWatchdog(session)
      this.emit(session.runtimeId, {
        type: 'extension_ui_request',
        id: dialogId,
        method: 'select',
        title: `Allow ${actionTitle}?`,
        options: options.map((opt) => opt.name || opt.kind || opt.optionId),
        toolCall: request.toolCall,
        permissionOptions: options,
      })
    })
  }

  ownsPermission(runtimeId: string, dialogId: string): boolean {
    return this.pendingPermissions.get(dialogId)?.runtimeId === runtimeId
  }

  respondToPermission(dialogId: string, response: PermissionDialogResponse): boolean {
    const pending = this.pendingPermissions.get(dialogId)
    if (!pending) return false
    this.pendingPermissions.delete(dialogId)

    const matched = response.cancelled
      ? undefined
      : (response.optionId ? pending.options.find((opt) => opt.optionId === response.optionId) : undefined) ??
        (response.value
          ? pending.options.find((opt) => opt.optionId === response.value || opt.name === response.value || opt.kind === response.value)
          : undefined)

    if (matched) {
      pending.resolve({ outcome: { outcome: 'selected', optionId: matched.optionId } })
      this.emit(pending.runtimeId, { type: 'extension_ui_resolved', id: dialogId, value: matched.name || matched.optionId, optionId: matched.optionId })
      return true
    }

    pending.resolve({ outcome: { outcome: 'cancelled' } })
    this.emit(pending.runtimeId, { type: 'extension_ui_resolved', id: dialogId, cancelled: true })
    return true
  }

  private cancelPermissions(sessionId?: string): void {
    for (const [dialogId, pending] of this.pendingPermissions) {
      if (sessionId !== undefined && pending.sessionId !== sessionId) continue
      this.pendingPermissions.delete(dialogId)
      pending.resolve({ outcome: { outcome: 'cancelled' } })
      if (sessionId !== undefined) {
        this.emit(pending.runtimeId, { type: 'extension_ui_resolved', id: dialogId, cancelled: true })
      }
    }
  }

  private async restartDaemon(cwd: string): Promise<AcpJsonRpcPeer> {
    this.initPromise = undefined
    const oldPeer = this.peer
    const oldChild = this.child
    this.peer = undefined
    this.child = undefined
    if (oldPeer && !oldPeer.isClosed) {
      oldPeer.close(new JsonRpcClosedError('Restarting Antigravity ACP daemon for auth recovery'))
    }
    oldChild?.terminate()
    return this.ensureDaemonReady(cwd)
  }

  private async openSessionRpc(
    peer: AcpJsonRpcPeer,
    options: AntigravityStartSessionOptions,
  ): Promise<{ method: string; result: AcpNewSessionResult; predicts: boolean }> {
    const capabilities = this.daemon.getSnapshot().context.capabilities
    if (options.mcpServers?.some((s) => s.type === 'http') && !capabilities.mcpHttp) {
      throw new Error('Antigravity CLI does not advertise HTTP MCP support')
    }

    const method = options.sessionId ? (capabilities.resume ? 'session/resume' : 'session/load') : 'session/new'
    const predicts = capabilities.systemPromptAppend && options.promptPredictions?.() === true
    const appendSystemPrompt = capabilities.systemPromptAppend
      ? [options.systemPromptAppend, predicts && predictionInstruction].filter(Boolean).join('\n\n')
      : undefined
    const result = await peer.request(
      method,
      {
        cwd: options.cwd,
        mcpServers: options.mcpServers ?? [],
        ...(options.sessionId ? { sessionId: options.sessionId } : {}),
        ...(appendSystemPrompt ? { _meta: { antigravity: { systemPrompt: { append: appendSystemPrompt } } } } : {}),
      },
      { timeoutMs: this.requestTimeoutMs, decode: decodeAcpNewSessionResult },
    )
    return { method, result, predicts }
  }

  async sessionCwd(sessionId: string) {
    const peer = await this.ensureDaemonReady(this.defaultCwd)
    let cursor: string | undefined
    for (let page = 0; page < 5; page++) {
      const result = await peer.request('session/list', { cursor }, { timeoutMs: this.requestTimeoutMs, decode: decodeAcpSessionList })
      const session = result.sessions.find(row => row.sessionId === sessionId)
      if (session) return session.cwd
      if (!result.nextCursor) break
      cursor = result.nextCursor
    }
    throw new Error('Cannot verify Antigravity session workspace')
  }

  async startSession(options: AntigravityStartSessionOptions): Promise<RuntimeInfo> {
    let peer = await this.ensureDaemonReady(options.cwd)
    let opened: { method: string; result: AcpNewSessionResult; predicts: boolean }
    try {
      opened = await this.openSessionRpc(peer, options)
    } catch (error) {
      if (!isAntigravityAuthError(error)) throw error
      if (this.sessions.size || peer !== this.peer) throw new Error('Antigravity authentication required. Run `agy login` and retry without interrupting active sessions.')
      peer = await this.restartDaemon(options.cwd)
      try {
        opened = await this.openSessionRpc(peer, options)
      } catch (retryError) {
        if (isAntigravityAuthError(retryError)) {
          const detail = retryError instanceof Error ? retryError.message : String(retryError)
          throw new Error(
            `Antigravity authentication required. Run \`agy login\` with your Google One / Antigravity subscription account and retry. (${sanitizeAcpDisplayText(detail).slice(0, 160)})`,
          )
        }
        throw retryError
      }
    }

    const { method, result } = opened
    const sessionId = result.sessionId ?? options.sessionId
    if (!sessionId) throw new Error(`Antigravity ${method} did not return a sessionId`)

    if (peer !== this.peer || peer.isClosed) throw new JsonRpcClosedError('Antigravity daemon changed during session start')
    if (options.sessionId && sessionId !== options.sessionId) throw new Error('Antigravity resumed a different session')
    if (result.cwd && workspaceKey(result.cwd) !== workspaceKey(options.cwd)) throw new Error('Antigravity session belongs to another workspace')
    const tier = result._meta?.antigravity?.tier
    if (tier?.id && !isAllowedAntigravityTier(tier.id)) {
      if (!peer.isClosed) {
        await peer.request('session/close', { sessionId }, { timeoutMs: 5_000 }).catch(() => undefined)
      }
      const detected = sanitizeAcpDisplayText(tier.name ? `${tier.name} (${tier.id})` : tier.id).slice(0, 120)
      throw new Error(
        `Antigravity subscription tier "${detected}" is not allowed. Sign in with an eligible Google One / Antigravity subscription account or configure PI_AGY_ALLOWED_TIER_PREFIXES.`,
      )
    }

    const capabilities = this.daemon.getSnapshot().context.capabilities
    const translation = createAcpTranslationState(options.mcpServers)
    translation.resolveSpilledOutput = (text) => resolveAntigravitySpilledOutput(text)
    if (result.configOptions) {
      translateAcpSessionUpdate({ sessionUpdate: 'config_option_update', configOptions: result.configOptions }, translation)
    }
    if (!translation.currentModelId && result.models?.currentModelId) translation.currentModelId = result.models.currentModelId

    const catalog = mapAcpModelsToCatalog(result, { apexVersion: this.clientVersion, acceptsImages: capabilities.image })
    const activeModel = catalog.models.find((m) => m.id === translation.currentModelId) ?? catalog.models[0]

    const session: ManagedSession = {
      promptActivity: {
        isPaused: () => {
          for (const pending of this.pendingPermissions.values()) {
            if (pending.sessionId === sessionId) return true
          }
          return false
        },
      },
      predicts: opened.predicts,
      sessionId, runtimeId: toAntigravityRuntimeId(sessionId), cwd: options.cwd, translation,
      daemonGeneration: this.daemon.getSnapshot().context.daemonGeneration,
      options,
      availableThinkingLevels: activeModel?.availableThinkingLevels ?? [],
    }
    // A provisional session must not emit runtime_exit if configuration fails:
    // the manager still owns the original runtime during a permission switch.
    try {
      if (options.model) {
        const targetModel = normalizeModelId(options.model)
        if (session.translation.currentModelId !== targetModel) await this.applyConfigOption(peer, session, 'model', targetModel)
      }
      if (
        options.thinkingLevel &&
        session.translation.currentThinkingLevel !== options.thinkingLevel &&
        (session.availableThinkingLevels.some(level => level === options.thinkingLevel) ||
          (session.availableThinkingLevels.length === 0 && Boolean(session.translation.thoughtConfig)))
      ) {
        await this.applyConfigOption(peer, session, 'thought_level', options.thinkingLevel)
      }
      if (peer !== this.peer || peer.isClosed || this.daemon.getSnapshot().value !== 'ready') {
        throw new JsonRpcClosedError('Antigravity session closed during configuration')
      }
      this.sessions.set(sessionId, session)
      this.daemon.send({ type: 'SESSION_OPENED', sessionId })
      return this.buildRuntimeInfo(session)
    } catch (error) {
      if (!peer.isClosed) await peer.request('session/close', { sessionId }, { timeoutMs: 5_000 }).catch(() => undefined)
      throw error
    }
  }

  private requireSession(runtimeId: string): ManagedSession {
    const sessionId = fromAntigravityRuntimeId(runtimeId)
    const session = sessionId ? this.sessions.get(sessionId) : undefined
    if (!session) throw new Error(`Unknown Antigravity runtime: ${runtimeId}`)
    return session
  }

  private async applyConfigOption(peer: AcpJsonRpcPeer, session: ManagedSession, kind: 'model' | 'thought_level', value: string): Promise<void> {
    const configId = (kind === 'model' ? session.translation.modelConfig?.id : session.translation.thoughtConfig?.id) ?? kind
    const result = await peer.request(
      'session/set_config_option',
      { sessionId: session.sessionId, configId, value },
      { timeoutMs: this.requestTimeoutMs, decode: decodeAcpSetConfigOptionResult },
    )
    if (result.configOptions) translateAcpSessionUpdate({ sessionUpdate: 'config_option_update', configOptions: result.configOptions }, session.translation)
    else if (kind === 'model') {
      session.translation.currentModelId = value
      session.translation.thoughtConfig = undefined
      session.translation.currentThinkingLevel = undefined
    } else session.translation.currentThinkingLevel = value
    if (kind === 'model') {
      const thoughtLevels = flattenAcpConfigValues(session.translation.thoughtConfig).map((entry) => entry.value).filter(isThinkingLevel)
      session.availableThinkingLevels = thoughtLevels
    }
  }

  async sendCommand(runtimeId: string, command: Exclude<AntigravityCommand, { type: 'set_permission_mode' }>): Promise<unknown> {
    const session = this.requireSession(runtimeId)
    const peer = this.peer
    if (!peer || peer.isClosed || session.daemonGeneration !== this.daemon.getSnapshot().context.daemonGeneration) throw new JsonRpcClosedError('Antigravity session disconnected')

    switch (command.type) {
      case 'compact':
        return this.sendCommand(runtimeId, { type: 'prompt', message: '/compact' })
      case 'set_model':
        await this.applyConfigOption(peer, session, 'model', normalizeModelId(command.modelId))
        return this.buildRuntimeInfo(session)
      case 'set_thinking_level':
        await this.applyConfigOption(peer, session, 'thought_level', command.level)
        return this.buildRuntimeInfo(session)
      case 'abort':
        peer.notify('session/cancel', { sessionId: session.sessionId })
        if (session.activeTurn) {
          session.activeTurn.watchdogState = stepStalledToolWatchdog(session.activeTurn.watchdogState, { type: 'CANCEL' })
          this.clearTurnWatchdog(session.activeTurn)
        }
        this.finishTools(session)
        this.cancelPermissions(session.sessionId)
        // Reusable sessions need the daemon's terminal reply before accepting another prompt.
        if (!command.waitForEnd) session.activeTurn?.controller.abort()
        return { cancelled: true }
      case 'follow_up':
        if (!session.activeTurn) return this.sendCommand(runtimeId, { ...command, type: 'prompt' })
        return this.sendCommand(runtimeId, { ...command, type: 'steer' })
      case 'steer': {
        const capabilities = this.daemon.getSnapshot().context.capabilities
        const promptBlocks = buildPromptBlocks(command.message, command.images)
        if (command.images?.length && !capabilities.image) throw new Error('Antigravity CLI does not advertise image prompt support')
        const turn = session.activeTurn
        if (!turn || turn.controller.signal.aborted || !capabilities.promptSteer || promptBlocks.length === 0) return { accepted: false }
        this.steerActiveTurn(peer, session, turn, promptBlocks)
        turn.watchdogSteerRequest = undefined
        const now = Date.now()
        for (const tool of findWatchableTools(session.translation.tools, turn.turnToolIds)) tool.lastActivityAt = now
        this.syncTurnWatchdog(session)
        return { accepted: true, steers: turn.steers }
      }
      case 'prompt': {
        if (session.activeTurn) throw new Error('Antigravity session already has an active turn')
        if (command.images?.length && !this.daemon.getSnapshot().context.capabilities.image) {
          throw new Error('Antigravity CLI does not advertise image prompt support')
        }
        const promptBlocks = buildPromptBlocks(command.message, command.images)
        if (session.predicts) session.translation.prediction = new AntigravityPrediction()
        this.emit(session.runtimeId, { type: 'agent_start' })
        this.emit(session.runtimeId, { type: 'turn_start' })

        const controller = new AbortController()
        const initialRequest = peer.request(
          'session/prompt',
          { sessionId: session.sessionId, prompt: promptBlocks },
          { decode: decodeAcpPromptResult, signal: controller.signal, timeoutMs: this.promptTimeoutMs, activity: session.promptActivity },
        )
        void initialRequest.catch(() => undefined)
        const turn: ActiveTurn = {
          controller,
          activeRequest: initialRequest,
          steers: 0,
          turnToolIds: new Set(),
          watchdogState: createStalledToolWatchdogState(),
        }
        session.activeTurn = turn

        try {
          let result: AcpPromptResult
          for (;;) {
            const current = turn.activeRequest
            try {
              result = await current
            } catch (error) {
              if (turn.activeRequest !== current) continue
              throw error
            }
            if (turn.activeRequest === current) break
          }
          if (this.sessions.get(session.sessionId) !== session) throw new JsonRpcClosedError('Session closed')
          this.clearTurnWatchdog(turn)
          this.finishTools(session)
          this.cancelPermissions(session.sessionId)
          const prediction = session.translation.prediction?.finish()
          if (prediction?.remaining) {
            this.emit(session.runtimeId, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: prediction.remaining } })
          }
          this.emit(session.runtimeId, { type: 'message_end', message: { role: 'assistant', stopReason: result.stopReason }, usage: result.usage })
          this.emit(session.runtimeId, { type: 'agent_end', stopReason: result.stopReason })
          if (prediction?.suggestion && result.stopReason === 'end_turn' && !turn.controller.signal.aborted &&
            !command.message.trimStart().startsWith('/') && session.options.promptPredictions?.()) {
            this.emit(session.runtimeId, { type: 'prompt_prediction', text: prediction.suggestion })
          }
          return result
        } catch (error) {
          this.clearTurnWatchdog(turn)
          if (this.sessions.get(session.sessionId) !== session) throw error
          const openTools = [...session.translation.tools.values()].filter((tool) => turn.turnToolIds.has(tool.toolCallId))
          this.finishTools(session)
          this.cancelPermissions(session.sessionId)
          if (turn.watchdogError) {
            peer.notify('session/cancel', { sessionId: session.sessionId })
            const message = turn.watchdogError.message
            this.emit(session.runtimeId, { type: 'error', error: message, errorCode: PROMPT_TIMEOUT_ERROR_CODE })
            this.emit(session.runtimeId, {
              type: 'agent_end',
              stopReason: 'error',
              errorMessage: message,
              errorCode: PROMPT_TIMEOUT_ERROR_CODE,
            })
            throw turn.watchdogError
          }
          if (turn.controller.signal.aborted) {
            this.emit(session.runtimeId, { type: 'agent_end', stopReason: 'aborted' })
            return { stopReason: 'aborted' }
          }
          const isTimeout = error instanceof Error && error.message.includes('no response within')
          const failedWatchdogSteer = turn.watchdogSteerRequest !== undefined && turn.activeRequest === turn.watchdogSteerRequest
          if (isTimeout || failedWatchdogSteer) peer.notify('session/cancel', { sessionId: session.sessionId })
          if (!isTimeout && this.deferOverflow && isContextOverflowError(error)) throw error
          const baseMessage = error instanceof Error ? error.message : String(error)
          const nudged = openTools.some((tool) => turn.watchdogState.context.nudgedToolIds.includes(tool.toolCallId))
          const message = isTimeout
            ? formatPromptTimeoutError(baseMessage, openTools, { nudged })
            : baseMessage
          const surfaced = isTimeout ? new PromptTimeoutError(message) : error
          this.emit(session.runtimeId, {
            type: 'error',
            error: message,
            ...(isTimeout ? { errorCode: PROMPT_TIMEOUT_ERROR_CODE } : {}),
          })
          this.emit(session.runtimeId, {
            type: 'agent_end',
            stopReason: 'error',
            errorMessage: message,
            ...(isTimeout ? { errorCode: PROMPT_TIMEOUT_ERROR_CODE } : {}),
          })
          throw surfaced
        } finally {
          this.clearTurnWatchdog(turn)
          if (session.activeTurn === turn) {
            session.activeTurn = undefined
            session.translation.prediction = undefined
          }
        }
      }
    }
  }

  private steerActiveTurn(
    peer: AcpJsonRpcPeer,
    session: ManagedSession,
    turn: ActiveTurn,
    promptBlocks: Array<Record<string, unknown>>,
  ): void {
    const controller = new AbortController()
    if (session.predicts) session.translation.prediction = new AntigravityPrediction()
    const steerRequest = peer.request(
      'session/prompt',
      { sessionId: session.sessionId, prompt: promptBlocks },
      { decode: decodeAcpPromptResult, signal: controller.signal, timeoutMs: this.promptTimeoutMs, activity: session.promptActivity },
    )
    void steerRequest.catch(() => undefined)
    // Retire only the superseded local RPC. The daemon may never reply to it.
    const previousController = turn.controller
    turn.activeRequest = steerRequest
    turn.controller = controller
    turn.steers += 1
    previousController.abort()
  }

  private effectiveStalledToolTimeoutMs(): number | undefined {
    if (!Number.isFinite(this.stalledToolTimeoutMs) || this.stalledToolTimeoutMs <= 0) return undefined
    if (this.promptTimeoutMs > 0 && this.stalledToolTimeoutMs >= this.promptTimeoutMs) return undefined
    return this.stalledToolTimeoutMs
  }

  private clearTurnWatchdog(turn: ActiveTurn): void {
    if (turn.watchdogTimer) {
      clearTimeout(turn.watchdogTimer)
      turn.watchdogTimer = undefined
    }
    turn.watchdogDeadlineAt = undefined
  }

  private syncTurnWatchdog(session: ManagedSession, refreshedToolCallId?: string): void {
    const turn = session.activeTurn
    if (!turn || turn.controller.signal.aborted) return
    const timeoutMs = this.effectiveStalledToolTimeoutMs()
    if (!timeoutMs) return
    const now = Date.now()
    const paused = session.promptActivity.isPaused()
    const watchable = findWatchableTools(session.translation.tools, turn.turnToolIds)
    if (paused) {
      if (turn.watchdogPausedAt === undefined) turn.watchdogPausedAt = now
      if (refreshedToolCallId) {
        turn.watchdogPendingRefresh ??= new Set()
        turn.watchdogPendingRefresh.add(refreshedToolCallId)
      }
    } else {
      if (turn.watchdogPausedAt !== undefined) {
        const pausedMs = Math.max(0, now - turn.watchdogPausedAt)
        turn.watchdogPausedAt = undefined
        for (const tool of watchable) {
          tool.lastActivityAt = Math.min(now, (tool.lastActivityAt ?? now) + pausedMs)
        }
      }
      if (turn.watchdogPendingRefresh) {
        for (const id of turn.watchdogPendingRefresh) {
          const refreshed = session.translation.tools.get(id)
          if (refreshed) refreshed.lastActivityAt = now
        }
        turn.watchdogPendingRefresh.clear()
      }
      if (refreshedToolCallId) {
        const refreshed = session.translation.tools.get(refreshedToolCallId)
        if (refreshed) refreshed.lastActivityAt = now
      }
    }
    turn.watchdogState = stepStalledToolWatchdog(turn.watchdogState, {
      type: 'SYNC',
      watchableToolIds: watchable.map((tool) => tool.toolCallId),
      paused,
    })
    this.armTurnWatchdogTimer(session, turn, timeoutMs, watchable, now)
  }

  private recordAgentProgressWithOpenTools(session: ManagedSession, turn: ActiveTurn, excludeToolCallId?: string): void {
    const now = Date.now()
    for (const tool of findWatchableTools(session.translation.tools, turn.turnToolIds)) {
      if (tool.toolCallId === excludeToolCallId) continue
      if (canToolBackground(tool)) {
        // Once the model emits visible text or completes another tool while an async-capable
        // command remains open, that command has backgrounded and is no longer blocking the turn.
        tool.backgrounded = true
        continue
      }
      if (turn.watchdogState.context.nudgedToolIds.includes(tool.toolCallId)) {
        tool.lastActivityAt = now
        turn.watchdogState = stepStalledToolWatchdog(turn.watchdogState, {
          type: 'PROGRESS',
          toolCallId: tool.toolCallId,
        })
      }
    }
  }

  private armTurnWatchdogTimer(
    session: ManagedSession,
    turn: ActiveTurn,
    timeoutMs: number,
    watchable: readonly TrackedAcpTool[],
    now = Date.now(),
  ): void {
    if (turn.watchdogState.value !== 'armed' || watchable.length === 0) {
      this.clearTurnWatchdog(turn)
      return
    }
    let earliestDeadlineAt = Infinity
    for (const tool of watchable) {
      const activityAt = tool.lastActivityAt ?? now
      if (tool.lastActivityAt === undefined) tool.lastActivityAt = activityAt
      const deadlineAt = activityAt + toolWatchdogTimeoutMs(tool, timeoutMs, this.promptTimeoutMs)
      if (deadlineAt < earliestDeadlineAt) earliestDeadlineAt = deadlineAt
    }
    const deadlineAt = earliestDeadlineAt
    // Do not reset an already-scheduled timer when unrelated notifications leave the deadline unchanged.
    if (turn.watchdogTimer && turn.watchdogDeadlineAt === deadlineAt) return
    this.clearTurnWatchdog(turn)
    turn.watchdogDeadlineAt = deadlineAt
    const delayMs = Math.max(0, deadlineAt - now)
    turn.watchdogTimer = setTimeout(() => this.onTurnWatchdogTimeout(session, turn, timeoutMs), delayMs)
    turn.watchdogTimer.unref?.()
  }

  private onTurnWatchdogTimeout(session: ManagedSession, turn: ActiveTurn, timeoutMs: number): void {
    turn.watchdogTimer = undefined
    turn.watchdogDeadlineAt = undefined
    if (this.sessions.get(session.sessionId) !== session || session.activeTurn !== turn) return
    if (turn.controller.signal.aborted || session.promptActivity.isPaused()) return
    const peer = this.peer
    if (!peer || peer.isClosed) return
    const now = Date.now()
    const watchable = findWatchableTools(session.translation.tools, turn.turnToolIds)
    const stalled = watchable.filter(
      (tool) => now - (tool.lastActivityAt ?? now) >= toolWatchdogTimeoutMs(tool, timeoutMs, this.promptTimeoutMs),
    )
    if (stalled.length === 0) {
      this.armTurnWatchdogTimer(session, turn, timeoutMs, watchable, now)
      return
    }
    const stalledTimeoutMs = Math.max(
      timeoutMs,
      ...stalled.map((tool) => toolWatchdogTimeoutMs(tool, timeoutMs, this.promptTimeoutMs)),
    )
    const canSteer = this.daemon.getSnapshot().context.capabilities.promptSteer
    turn.watchdogState = stepStalledToolWatchdog(turn.watchdogState, {
      type: 'TIMEOUT',
      stalledToolIds: stalled.map((tool) => tool.toolCallId),
      canSteer,
    })
    if (turn.watchdogState.context.action === 'nudge') {
      const note = formatStalledToolUpdateNote(stalledTimeoutMs)
      for (const tool of stalled) {
        tool.lastActivityAt = now
        const displayBase = tool.output && !tool.output.trim().startsWith('file://') ? tool.output : ''
        const text = displayBase ? `${displayBase}\n${note}` : note
        this.emit(session.runtimeId, {
          type: 'tool_execution_update',
          toolCallId: tool.toolCallId,
          toolName: tool.toolName,
          args: tool.args,
          partialResult: {
            content: [{ type: 'text', text }, ...(tool.images ?? [])],
            ...(tool.details !== undefined ? { details: tool.details } : {}),
          },
        })
      }
      this.steerActiveTurn(peer, session, turn, buildPromptBlocks(formatStalledToolNudge(stalled, stalledTimeoutMs)))
      turn.watchdogSteerRequest = turn.activeRequest
      this.armTurnWatchdogTimer(session, turn, timeoutMs, watchable, now)
      return
    }
    if (turn.watchdogState.context.action === 'abort') {
      const nudged = stalled.some((tool) => turn.watchdogState.context.nudgedToolIds.includes(tool.toolCallId))
      const message = formatPromptTimeoutError(
        `session/prompt: no response within ${stalledTimeoutMs}ms`,
        stalled,
        { nudged },
      )
      const watchdogError = new PromptTimeoutError(message)
      turn.watchdogError = watchdogError
      turn.controller.abort(watchdogError)
    }
  }

  private finishTools(session: ManagedSession) {
    for (const { toolCallId } of session.translation.tools.values()) {
      for (const event of translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'cancelled' }, session.translation)) this.emit(session.runtimeId, event)
    }
  }

  private retire(session: ManagedSession, replacing: boolean, error?: string) {
    if (this.sessions.get(session.sessionId) !== session) return
    this.sessions.delete(session.sessionId)
    if (session.activeTurn) this.clearTurnWatchdog(session.activeTurn)
    session.activeTurn?.controller.abort()
    this.finishTools(session)
    this.cancelPermissions(session.sessionId)
    this.daemon.send({ type: 'SESSION_CLOSED', sessionId: session.sessionId })
    if (!replacing) this.emit(session.runtimeId, { type: 'runtime_exit', expected: !error, code: error ? null : 0, signal: null, error })
  }

  async stopSession(runtimeId: string, replacing = false): Promise<void> {
    const sessionId = fromAntigravityRuntimeId(runtimeId)
    const session = sessionId ? this.sessions.get(sessionId) : undefined
    if (!sessionId || !session) return
    this.retire(session, replacing)
    if (this.peer && !this.peer.isClosed) {
      if (session.activeTurn) this.peer.notify('session/cancel', { sessionId })
      await this.peer.request('session/close', { sessionId }, { timeoutMs: 5_000 }).catch(() => undefined)
    }
  }

  listRuntimes(): RuntimeInfo[] {
    return [...this.sessions.values()].map((session) => this.buildRuntimeInfo(session))
  }

  async discoverModels(cwd: string = this.defaultCwd): Promise<ApexModelCatalog> {
    const peer = await this.ensureDaemonReady(cwd)
    const capabilities = this.daemon.getSnapshot().context.capabilities
    const sessionResult = await peer.request(
      'session/new',
      { cwd, mcpServers: [] },
      { timeoutMs: this.requestTimeoutMs, decode: decodeAcpNewSessionResult },
    )
    if (sessionResult.sessionId) {
      await peer.request('session/close', { sessionId: sessionResult.sessionId }, { timeoutMs: 5_000 }).catch(() => undefined)
    }
    return mapAcpModelsToCatalog(sessionResult, { apexVersion: this.clientVersion, acceptsImages: capabilities.image })
  }

  async dispose(): Promise<void> {
    if (this.daemon.getSnapshot().value !== 'stopped') this.daemon.send({ type: 'STOP' })
    this.cancelPermissions()
    for (const sessionId of [...this.sessions.keys()]) {
      await this.stopSession(toAntigravityRuntimeId(sessionId))
    }
    if (this.peer && !this.peer.isClosed) this.peer.close(new JsonRpcClosedError('Antigravity ACP client disposed'))
    this.child?.terminate()
    this.peer = undefined
    this.child = undefined
    if (this.daemon.getSnapshot().value === 'stopping') this.daemon.send({ type: 'STOPPED' })
  }

  private buildRuntimeInfo(session: ManagedSession): RuntimeInfo {
    const capabilities = this.daemon.getSnapshot().context.capabilities
    const modelId = session.translation.currentModelId
    return {
      runtimeId: session.runtimeId, harness: 'native', sessionId: session.sessionId, cwd: session.cwd,
      permissionMode: this.autoApprove ? 'full' : 'supervised',
      isStreaming: session.activeTurn !== undefined,
      model: modelId ? { provider: ANTIGRAVITY_PROVIDER_ID, id: modelId, name: modelId } : null,
      thinkingLevel: session.translation.currentThinkingLevel,
      availableThinkingLevels: session.availableThinkingLevels,
      imageInputSupported: capabilities.image, fastModeSupported: false, contextUsage: session.translation.contextUsage,
    }
  }
}
