import { nativeEngineDescriptor } from 'apex-core/native-engines'
import type {
  ApexEventEnvelope,
  ApexModelCatalog,
  NativeEngineStatus,
  NativeExternalEngineId,
  NativePermissionMode,
  RuntimeInfo,
  TranscriptMessage,
} from 'apex-core/types/api'
import type { NativeComputerUse } from '../mcp-hub/service'
import type { ApexNativeMcpBridge } from './mcp-bridge'

export interface EngineLaunch {
  cwd: string
  /** Backend session to resume; omitted for a new one. */
  sessionId?: string
  model: string
  thinking?: string
  fast?: boolean
  permissionMode: NativePermissionMode
  instructions: string
  isSubagent: boolean
  /** False for sub-agents and coordinators, which have no composer to predict for. */
  predictions: boolean
  tenant: ReturnType<ApexNativeMcpBridge['registerTenant']>
  /** MCP servers the Apex hub offers, for engines that would also load them from their own config. */
  hubServers?: readonly string[]
  parentTurnId?: string
  parentBackendId?: string
}

export interface EngineThreadSummary {
  id: string
  cwd?: string
  model?: string
  title?: string
  preview?: string
  createdAt?: number
  updatedAt?: number
}

export interface EngineDriverHost {
  onEvent: (envelope: ApexEventEnvelope) => void
  /** Throws once the manager is disposed, so a late call cannot respawn a daemon. */
  assertActive: () => void
}

/**
 * What the manager needs from one engine. Drivers create their client on first use and speak
 * backend runtime IDs; the manager owns public IDs, transcripts, permissions and continuity.
 */
export interface NativeEngineDriver {
  readonly started: boolean
  /** The configured policy asks for approvals when a session names no permission mode. */
  readonly supervisedByDefault: boolean
  /** The model list depends on the workspace, so its cwd must be authorized and passed. */
  readonly workspaceCatalog: boolean
  /** The client reports `runtime_exit` for a stop itself. */
  readonly reportsStop: boolean
  /** Throws when the engine is not installed. */
  executable(): string
  daemon(): { value: unknown; lastError?: string | null } | undefined
  listRuntimes(): RuntimeInfo[]
  start(launch: EngineLaunch): Promise<RuntimeInfo>
  /** Resolves false when there was nothing to stop. */
  stop(backendId: string): Promise<boolean>
  /** Retires a backend whose public thread lives on. Resolves false on failure. */
  detach(backendId: string): Promise<boolean>
  command(backendId: string, command: Record<string, unknown> & { type: string }): Promise<Record<string, unknown>>
  listModels(cwd?: string): Promise<ApexModelCatalog>
  sessionCwd(sessionId: string): Promise<string>
  /** Threads started outside Apex, for engines that can list them. */
  listThreads?(): Promise<readonly EngineThreadSummary[]>
  /** Backend history, for engines that can replay it. */
  readThread?(sessionId: string, cwd?: string): Promise<TranscriptMessage[]>
  computerUse?(backendId: string): Promise<NativeComputerUse>
  /** Slash commands the engine runs itself, beyond the ones Apex provides. */
  commands?(backendId: string): ReadonlyArray<{ name: string; description: string }>
  dispose(): Promise<void>
}

export function probeExecutable(resolver: () => string): { available: boolean; path: string | null } {
  try {
    return { available: true, path: resolver() }
  } catch {
    return { available: false, path: null }
  }
}

const daemonStates: ReadonlySet<unknown> = new Set<NativeEngineStatus['daemonState']>([
  'idle', 'starting', 'ready', 'restarting', 'stopping', 'stopped', 'failed',
])
const isDaemonState = (value: unknown): value is NativeEngineStatus['daemonState'] => daemonStates.has(value)

/** Without a driver, reports the engine as unavailable. */
export function engineStatus(id: NativeExternalEngineId, driver?: NativeEngineDriver): NativeEngineStatus {
  const { label, defaultModel } = nativeEngineDescriptor(id)
  const probe = driver ? probeExecutable(() => driver.executable()) : { available: false, path: null }
  const daemon = driver?.daemon()
  return {
    id,
    label,
    defaultModel,
    available: probe.available || Boolean(driver?.started),
    executablePath: probe.path,
    daemonState: isDaemonState(daemon?.value) ? daemon.value : 'idle',
    activeThreads: driver?.listRuntimes().length ?? 0,
    lastError: daemon?.lastError ?? null,
  }
}
