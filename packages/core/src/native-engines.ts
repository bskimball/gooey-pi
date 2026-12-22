import { NATIVE_EXTERNAL_ENGINE_IDS, type NativeExternalEngineId } from './types/api'

interface NativeEngineDescriptor {
  /** Model-key provider (`<provider>/<model>`), `native://<provider>/` host and `<provider>:` runtime prefix. */
  readonly provider: string
  readonly name: string
  readonly label: string
  readonly defaultModel: string
  /** Vendors and bare lowercase model IDs this engine can run; anything else falls back to `defaultModel`. */
  readonly modelVendors: readonly string[]
  readonly modelIds: RegExp
  /** Every model has a fast tier, whatever its catalog entry says. */
  readonly alwaysFast: boolean
  /** Runs `/goal` itself. Other engines get it rewritten as a prompt. */
  readonly goalCommand: boolean
  /** The engine ships its own Computer Use, preferred over the MCP fallback. */
  readonly nativeComputerUse: boolean
  /** Runs shell commands in Windows PowerShell on win32. */
  readonly windowsPowerShell: boolean
  /** Built-in sub-agent tools, which Apex replaces with `apex_delegate_task`. */
  readonly subagentTools: string
  /** `prompt` resolves when the turn ends, not when it is admitted. */
  readonly promptSettlesAtTurnEnd: boolean
  /** Withholds the terminal events of an overflowed turn so Apex can retry it. */
  readonly defersOverflow: boolean
}

/**
 * The one place that describes Native engines. Look engines up here instead of comparing IDs:
 * a two-way `engine === x ? a : b` silently misroutes every engine added later.
 */
export const NATIVE_ENGINES = {
  'codex-app-server': {
    provider: 'codex',
    name: 'Codex',
    label: 'Codex App-Server',
    defaultModel: 'gpt-6.3-astra',
    modelVendors: ['codex', 'openai'],
    modelIds: /^(?:gpt-|o3|o4)|codex/,
    alwaysFast: true,
    goalCommand: false,
    nativeComputerUse: true,
    windowsPowerShell: true,
    subagentTools: 'spawn_agent',
    promptSettlesAtTurnEnd: false,
    defersOverflow: false,
  },
  'antigravity-acp': {
    provider: 'antigravity',
    name: 'Antigravity',
    label: 'Antigravity ACP',
    defaultModel: 'gemini-4-neon',
    modelVendors: ['antigravity', 'agy-acp', 'google-ai-ultra', 'google'],
    modelIds: /^(?:gemini-|antigravity)/,
    alwaysFast: false,
    goalCommand: true,
    nativeComputerUse: false,
    windowsPowerShell: false,
    subagentTools: 'invoke_subagent/define_subagent/start_subagent',
    promptSettlesAtTurnEnd: true,
    defersOverflow: true,
  },
  'claude-agent-sdk': {
    provider: 'claude',
    name: 'Claude',
    label: 'Claude Agent SDK',
    // Follows the user's plan, which may not include every model.
    defaultModel: 'default',
    modelVendors: ['claude', 'anthropic'],
    modelIds: /^(?:claude|opus|sonnet|haiku|fable)/,
    alwaysFast: false,
    goalCommand: false,
    nativeComputerUse: false,
    windowsPowerShell: false,
    subagentTools: 'Agent/Task',
    promptSettlesAtTurnEnd: false,
    defersOverflow: false,
  },
} as const satisfies Record<NativeExternalEngineId, NativeEngineDescriptor>

export type NativeProviderId = (typeof NATIVE_ENGINES)[NativeExternalEngineId]['provider']

export const NATIVE_PROVIDER_IDS: readonly NativeProviderId[] = NATIVE_EXTERNAL_ENGINE_IDS.map((id) => NATIVE_ENGINES[id].provider)

/** Used when neither the request, the model nor the session names an engine. */
export const DEFAULT_NATIVE_ENGINE = 'codex-app-server' satisfies NativeExternalEngineId

export function nativeEngineForProvider(provider: string | null | undefined): NativeExternalEngineId | undefined {
  return NATIVE_EXTERNAL_ENGINE_IDS.find((id) => NATIVE_ENGINES[id].provider === provider)
}

function engineForPrefix(value: string | null | undefined, prefix: (provider: NativeProviderId) => string) {
  return value ? NATIVE_EXTERNAL_ENGINE_IDS.find((id) => value.startsWith(prefix(NATIVE_ENGINES[id].provider))) : undefined
}

/** `codex/gpt-…` → Codex. Vendor keys such as `openai/…` belong to Pi and match nothing. */
export const nativeEngineForModelKey = (key: string | null | undefined) => engineForPrefix(key, (provider) => `${provider}/`)

export const nativeEngineForRuntimeId = (runtimeId: string | null | undefined) => engineForPrefix(runtimeId, (provider) => `${provider}:`)

export const nativeEngineForSessionFile = (file: string | null | undefined) => engineForPrefix(file, (provider) => `native://${provider}/`)

export function firstNativeEngine(...hints: Array<NativeExternalEngineId | 'pi' | undefined>): NativeExternalEngineId | undefined {
  return hints.find((hint) => hint !== undefined && hint !== 'pi')
}

/** Picks between hints that may disagree: a specific engine beats the default one, then the first hint wins. */
export function reconcileNativeEngines(...hints: Array<NativeExternalEngineId | 'pi' | undefined>): NativeExternalEngineId | undefined {
  const engines = hints.filter((hint): hint is NativeExternalEngineId => hint !== undefined && hint !== 'pi')
  return engines.find((engine) => engine !== DEFAULT_NATIVE_ENGINE) ?? engines[0]
}

/**
 * Maps a picker model key to one this engine can run. The picker may still hold another vendor's
 * model (a Gemini model when starting Codex), which falls back to the engine's flagship.
 */
export function resolveEngineModel(engine: NativeExternalEngineId, rawModel?: string): string {
  const descriptor: NativeEngineDescriptor = NATIVE_ENGINES[engine]
  const trimmed = rawModel?.trim()
  if (!trimmed) return descriptor.defaultModel
  const slash = trimmed.indexOf('/')
  const vendor = slash > 0 ? trimmed.slice(0, slash).toLowerCase() : ''
  const bareId = slash > 0 ? trimmed.slice(slash + 1) : trimmed
  return descriptor.modelVendors.includes(vendor) || descriptor.modelIds.test(bareId.toLowerCase()) ? bareId : descriptor.defaultModel
}
