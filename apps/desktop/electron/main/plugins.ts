import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HarnessId, PluginCatalog, ProcessOutcome, SkillRecord } from '../../src/types/api'
import { PI_MCP_ADAPTER_REQUIRED_DETAIL } from '../../src/lib/mcp-policy'
import { HARNESSES } from './harness'
import { createAdmissionQueue, createSingleFlight } from 'apex-core/lib/async'
import { resolveExecutable, type ExecutableSource } from './process-utils'
import { isRecord, requireString } from 'apex-core/validation'
import * as S from 'effect/Schema'
import { discoverPlugins } from './plugins/catalog'
import { readAtMost } from './plugins/file-io'
import type { SkillPreferencesStore } from './plugins/skill-preferences'
import { acquireSettingsLock, prepareProjectSettingsPath, removeMcpDefinition, settingsFingerprint, updateMcpSettings, updateMcpState, updatePackageState, validateCapabilityMutation, validateMcpConnection, validateMcpStateInput } from './plugins/mcp'
import type { ProjectSettingsPath } from './plugins/mcp'
import { executePiPluginInstall, executePiPluginRemove, validatePackageSource } from './plugins/package-execution'
import { validateExtensionInstallInput } from './plugins/extension-installation'

type PluginDiscovery = typeof discoverPlugins

const SkillStateInputSchema = S.Struct({
  skillId: S.String.check(S.isMinLength(1), S.isMaxLength(256)),
  skillPath: S.optional(S.String.check(S.isMinLength(1), S.isMaxLength(4096))),
  scope: S.Literals(['user', 'project']),
  projectPath: S.optional(S.String.check(S.isMinLength(1), S.isMaxLength(4096))),
  enabled: S.Boolean,
})

interface PluginServiceOptions {
  harness?: HarnessId
  agentDir?: string
  discover?: PluginDiscovery
  builtInSkills?: SkillRecord[] | (() => SkillRecord[] | Promise<SkillRecord[]>)
  skillPreferences?: SkillPreferencesStore
}

interface PiMcpAdapterState {
  source: string
  enabled: boolean
}

const MAX_ADAPTER_SETTINGS_BYTES = 4 * 1024 * 1024
const PI_MCP_ADAPTER_SOURCE = 'npm:pi-mcp-adapter'
const PI_MCP_ADMISSION_LOCK = '.gooeypi-pi-mcp-admission'
const EXACT_SEMANTIC_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

const MAX_CONCURRENT_PLUGIN_DISCOVERIES = 2
const MAX_QUEUED_PLUGIN_DISCOVERIES = 32
const MAX_KNOWN_PATH_OWNERS = 64
const MAX_KNOWN_PATHS_PER_OWNER = 4_096

function isOfficialPiMcpAdapterSource(source: string): boolean {
  if (source === PI_MCP_ADAPTER_SOURCE) return true
  const prefix = `${PI_MCP_ADAPTER_SOURCE}@`
  if (source.length > 200 || !source.startsWith(prefix)) return false
  const match = source.slice(prefix.length).match(EXACT_SEMANTIC_VERSION)
  if (!match) return false
  const prerelease = match[4]
  return prerelease === undefined || prerelease.split('.').every((identifier) => !/^\d+$/.test(identifier) || identifier === '0' || !identifier.startsWith('0'))
}

function normalizedCapabilityIdentity(value: string): string {
  return value.toLowerCase().replace(/^@[^/]+\//, '').replace(/[^a-z0-9]+/g, '')
}

function dedupeAssociatedMcpPackages(skills: SkillRecord[]): SkillRecord[] {
  const mcpByScope = new Map(skills
    .filter((skill) => skill.kind === 'mcp' && skill.location !== 'bundled' && skill.location !== 'system')
    .map((skill) => [`${skill.location}:${normalizedCapabilityIdentity(skill.name)}`, skill] as const))
  const hiddenPackages = new Set<string>()
  const packageByMcpId = new Map<string, SkillRecord>()
  for (const skill of skills) {
    if (skill.kind !== 'package') continue
    const identities = skill.associatedMcpServers?.map(normalizedCapabilityIdentity)
      ?? [normalizedCapabilityIdentity(skill.name)]
    for (const identity of identities) {
      const mcp = mcpByScope.get(`${skill.location}:${identity}`)
      if (!mcp) continue
      hiddenPackages.add(skill.id)
      packageByMcpId.set(mcp.id, skill)
      break
    }
  }
  return skills.filter((skill) => !hiddenPackages.has(skill.id)).map((skill) => {
    const associatedPackage = packageByMcpId.get(skill.id)
    return associatedPackage?.source ? { ...skill, associatedPackageSource: associatedPackage.source } : skill
  })
}

const createDiscoveryQueue = () => createAdmissionQueue({
  maxConcurrent: MAX_CONCURRENT_PLUGIN_DISCOVERIES,
  maxPending: MAX_QUEUED_PLUGIN_DISCOVERIES,
  pendingLimitError: () => new TypeError('Too many plugin discoveries are pending'),
  closedError: () => new TypeError('Apex is shutting down'),
})
let discoveryQueue = createDiscoveryQueue()

export function beginPluginDiscoveryShutdown(): void {
  // Reject queued waiters; running discoveries finish normally. A fresh queue
  // keeps later callers working (only the quit path calls this in the app).
  discoveryQueue.close()
  discoveryQueue = createDiscoveryQueue()
}

export class PluginService {
  private readonly knownPathsByOwner = new Map<string, Set<string>>()
  private settingsMutation = Promise.resolve()
  private readonly discoveryInFlight = createSingleFlight<string, PluginCatalog>()
  private readonly agentDir: string
  private readonly discoverCatalog: PluginDiscovery
  private readonly builtInSkills: () => SkillRecord[] | Promise<SkillRecord[]>
  private readonly harness: HarnessId
  private readonly skillPreferences?: SkillPreferencesStore

  constructor(
    private readonly agentPath: ExecutableSource,
    private readonly authorizeProject: (path: string) => Promise<string>,
    options: PluginServiceOptions = {},
  ) {
    this.harness = options.harness ?? 'pi'
    if (this.harness !== 'pi' && this.harness !== 'native') throw new TypeError('Invalid harness')
    this.agentDir = options.agentDir ?? HARNESSES.pi.agentDir(homedir())
    this.discoverCatalog = options.discover ?? discoverPlugins
    this.skillPreferences = options.skillPreferences
    const builtInSkills = options.builtInSkills
    this.builtInSkills = typeof builtInSkills === 'function'
      ? builtInSkills
      : () => builtInSkills ?? []
  }

  private queueSettingsMutation(mutate: () => Promise<ProcessOutcome>): Promise<ProcessOutcome> {
    const operation = this.settingsMutation.then(mutate)
    this.settingsMutation = operation.then(() => undefined, () => undefined)
    return operation
  }

  list(projectPath?: unknown): Promise<PluginCatalog> {
    if (!projectPath) return this.listCanonical()
    const requested = requireString(projectPath, 'projectPath', { min: 1, max: 4096 })
    return this.authorizeProject(requested).then((safeProjectPath) => this.listCanonical(safeProjectPath))
  }

  private listCanonical(safeProjectPath?: string): Promise<PluginCatalog> {
    const key = safeProjectPath ? `project:${safeProjectPath}` : 'user'
    return this.discoveryInFlight.run(key, () => discoveryQueue.run(() => this.discover(safeProjectPath, key)))
  }

  private async discover(safeProjectPath: string | undefined, ownerKey: string): Promise<PluginCatalog> {
    const result = await this.discoverCatalog(this.agentDir, safeProjectPath, resolveExecutable(this.agentPath), this.harness)
    const builtInSkills = await this.builtInSkills()
    const piMcpState = this.harness === 'pi' ? await this.piMcpAdapterState() : undefined
    const harnessCapabilities: SkillRecord[] = this.harness === 'pi' ? [{
      id: 'gooeypi-pi-mcp',
      name: 'Pi MCP Adapter',
      description: piMcpState
        ? `MCP support is installed through Pi’s pi-mcp-adapter extension package${piMcpState.enabled ? '.' : ' and is currently disabled.'}`
        : 'Install Pi’s supported MCP adapter extension to manage local stdio servers. Network setup and authentication stay outside Apex.',
      kind: 'extension',
      location: 'system',
      enabled: piMcpState?.enabled ?? false,
      source: piMcpState?.source ?? 'npm:pi-mcp-adapter',
    }] : []
    const discovered = this.harness === 'pi'
      ? result.skills.filter((item) => !(item.kind === 'package' && isOfficialPiMcpAdapterSource(item.source ?? '')))
      : result.skills
    const fixed = [...builtInSkills, ...harnessCapabilities]
    const combinedBase = dedupeAssociatedMcpPackages([...fixed, ...discovered.filter((item) => !fixed.some((builtIn) => builtIn.id === item.id))])
      .map((item) => this.harness === 'pi' && !piMcpState?.enabled && item.kind === 'mcp' && item.availability?.available !== false
        ? { ...item, availability: { available: false, detail: PI_MCP_ADAPTER_REQUIRED_DETAIL } }
        : item)
    const combined = this.skillPreferences
      ? await Promise.all(combinedBase.map(async (item) => {
          if (item.kind !== 'skill' || (item.location !== 'user' && item.location !== 'project' && item.location !== 'bundled')) return item
          const enabled = await this.skillPreferences!.isEnabled({
            skillId: item.id,
            skillPath: item.path,
            location: item.location,
            projectPath: safeProjectPath,
          })
          return enabled === item.enabled ? item : { ...item, enabled }
        }))
      : combinedBase
    const knownPaths = combined.flatMap((item) => item.path ? [item.path] : []).slice(0, MAX_KNOWN_PATHS_PER_OWNER)
    // Delete-then-set keeps insertion order as LRU order for owner eviction.
    this.knownPathsByOwner.delete(ownerKey)
    this.knownPathsByOwner.set(ownerKey, new Set(knownPaths))
    while (this.knownPathsByOwner.size > MAX_KNOWN_PATH_OWNERS) {
      const oldest = this.knownPathsByOwner.keys().next().value
      if (oldest === undefined) break
      this.knownPathsByOwner.delete(oldest)
    }
    return { skills: combined, warnings: result.warnings }
  }

  authorizeReveal(pathValue: unknown): string {
    const requested = requireString(pathValue, 'plugin path', { min: 1, max: 4096 })
    let path: string
    try { path = realpathSync(requested) } catch { throw new TypeError('plugin path does not exist') }
    if (![...this.knownPathsByOwner.values()].some((knownPaths) => knownPaths.has(path))) {
      throw new TypeError('plugin path was not discovered')
    }
    return path
  }

  async install(sourceValue: unknown): Promise<ProcessOutcome> {
    const agentPath = resolveExecutable(this.agentPath)
    if (!agentPath) return { ok: false, reason: 'blocked', output: `${HARNESSES.pi.agentName} executable was not found` }
    const source = validatePackageSource(sourceValue)
    const settingsPath = join(this.agentDir, 'settings.json')
    const install = async (): Promise<ProcessOutcome> => {
      // Keep app coordination separate from the CLI-owned settings lock.
      const lockPath = `${settingsPath}.gooeypi`
      const release = await acquireSettingsLock(lockPath)
      try {
        return await executePiPluginInstall(agentPath, source)
      } finally {
        await release()
      }
    }
    return await this.queueSettingsMutation(() => (
      this.harness === 'pi' && isOfficialPiMcpAdapterSource(source)
        ? this.withPiMcpAdmission(install)
        : install()
    ))
  }

  async installExtension(inputValue: unknown): Promise<ProcessOutcome> {
    const input = validateExtensionInstallInput(inputValue)
    const safeProjectPath = input.scope === 'project'
      ? await this.authorizeProject(input.projectPath!)
      : undefined

    const agentPath = resolveExecutable(this.agentPath)
    if (!agentPath) return { ok: false, reason: 'blocked', output: `${HARNESSES.pi.agentName} executable was not found` }
    const projectSettings = safeProjectPath
      ? await prepareProjectSettingsPath(safeProjectPath, {
          segments: ['.pi'],
          filename: 'settings.json',
        })
      : undefined
    const settingsPath = projectSettings?.path ?? join(this.agentDir, 'settings.json')
    return await this.queueSettingsMutation(async (): Promise<ProcessOutcome> => {
      const lockPath = `${settingsPath}.gooeypi`
      const release = await acquireSettingsLock(lockPath, projectSettings?.verify)
      try {
        return await executePiPluginInstall(agentPath, input.source, safeProjectPath)
      } finally {
        await release()
      }
    })
  }

  async setMcpSupport(enabledValue: unknown): Promise<ProcessOutcome> {
    if (typeof enabledValue !== 'boolean') throw new TypeError('MCP support state must be a boolean')
    const settingsPath = join(this.agentDir, 'settings.json')
    return await this.queueSettingsMutation(() => this.withPiMcpAdmission(async () => {
      const releaseSettings = await acquireSettingsLock(`${settingsPath}.gooeypi`)
      try {
        const adapter = await this.piMcpAdapterState()
        if (enabledValue) {
          if (adapter?.enabled) return { ok: true, output: 'Pi MCP Adapter is already enabled.' }
          if (!adapter) {
            const agentPath = resolveExecutable(this.agentPath)
            if (!agentPath) return { ok: false, reason: 'blocked', output: 'Pi executable was not found' }
            return await executePiPluginInstall(agentPath, PI_MCP_ADAPTER_SOURCE)
          }
        } else if (!adapter?.enabled) {
          return { ok: true, output: 'Pi MCP Adapter is already disabled.' }
        }
        return await updatePackageState(settingsPath, {
          source: adapter!.source,
          action: enabledValue ? 'enable' : 'disable',
        }, (path) => this.settingsFingerprint(path), { agentName: 'Pi' })
      } finally {
        await releaseSettings()
      }
    }))
  }

  async connectMcp(inputValue: unknown): Promise<ProcessOutcome> {
    const input = validateMcpConnection(inputValue, this.harness)
    const piAdmissionFailure = await this.piMcpAdmissionFailure()
    if (piAdmissionFailure) return piAdmissionFailure
    let settingsTarget: string | ProjectSettingsPath
    if (input.scope === 'project') {
      const projectPath = await this.authorizeProject(requireString(input.projectPath, 'projectPath', { min: 1, max: 4096 }))
      settingsTarget = await prepareProjectSettingsPath(projectPath, {
        segments: ['.pi'], filename: 'mcp.json',
      })
    } else {
      settingsTarget = join(this.agentDir, 'mcp.json')
    }

    const options = {
      agentName: 'Pi',
      harness: this.harness,
      includeType: false,
      successMessage: `Saved MCP server definition “${input.name}”. Start a new Pi session to load it through pi-mcp-adapter.`,
    }
    const settingsPath = typeof settingsTarget === 'string' ? settingsTarget : settingsTarget.path
    const verify = typeof settingsTarget === 'string' ? undefined : settingsTarget.verify
    return await this.queueSettingsMutation(() => this.withPiMcpAdmission(async () => {
      const releaseSettings = await acquireSettingsLock(`${settingsPath}.gooeypi`, verify)
      try {
        const piAdmissionFailure = await this.piMcpAdmissionFailure()
        if (piAdmissionFailure) return piAdmissionFailure
        return await updateMcpSettings(
          settingsTarget,
          input,
          (path) => this.settingsFingerprint(path),
          options,
        )
      } finally {
        await releaseSettings()
      }
    }))
  }

  async setMcpEnabled(inputValue: unknown): Promise<ProcessOutcome> {
    const input = validateMcpStateInput(inputValue, this.harness)
    const piAdmissionFailure = await this.piMcpAdmissionFailure()
    if (piAdmissionFailure) return piAdmissionFailure
    let settingsTarget: string | ProjectSettingsPath
    if (input.scope === 'project') {
      const projectPath = await this.authorizeProject(requireString(input.projectPath, 'projectPath', { min: 1, max: 4096 }))
      settingsTarget = await prepareProjectSettingsPath(projectPath, {
        segments: ['.pi'], filename: 'mcp.json',
      })
    } else {
      settingsTarget = join(this.agentDir, 'mcp.json')
    }
    const agentName = HARNESSES.pi.agentName
    const settingsPath = typeof settingsTarget === 'string' ? settingsTarget : settingsTarget.path
    const verify = typeof settingsTarget === 'string' ? undefined : settingsTarget.verify
    return await this.queueSettingsMutation(() => this.withPiMcpAdmission(async () => {
      const releaseSettings = await acquireSettingsLock(`${settingsPath}.gooeypi`, verify)
      try {
        const piAdmissionFailure = await this.piMcpAdmissionFailure()
        if (piAdmissionFailure) return piAdmissionFailure
        return await updateMcpState(
          settingsTarget,
          input,
          (path) => this.settingsFingerprint(path),
          { agentName, harness: this.harness },
        )
      } finally {
        await releaseSettings()
      }
    }))
  }

  async mutateCapability(inputValue: unknown): Promise<ProcessOutcome> {
    const input = validateCapabilityMutation(inputValue, this.harness)
    if (input.kind === 'mcp' && input.action !== 'remove') {
      const piAdmissionFailure = await this.piMcpAdmissionFailure()
      if (piAdmissionFailure) return piAdmissionFailure
    }
    const safeProjectPath = input.scope === 'project'
      ? await this.authorizeProject(requireString(input.projectPath, 'projectPath', { min: 1, max: 4096 }))
      : undefined
    const projectSettings = safeProjectPath
      ? await prepareProjectSettingsPath(safeProjectPath, { segments: ['.pi'], filename: input.kind === 'mcp' ? 'mcp.json' : 'settings.json' })
      : undefined
    const settingsPath = projectSettings?.path ?? join(this.agentDir, input.kind === 'mcp' ? 'mcp.json' : 'settings.json')
    const agentName = HARNESSES.pi.agentName
    const mutate = async (): Promise<ProcessOutcome> => {
      const releaseSettings = await acquireSettingsLock(`${settingsPath}.gooeypi`, projectSettings?.verify)
      try {
        if (input.kind === 'mcp') {
          if (input.action !== 'remove') {
            const piAdmissionFailure = await this.piMcpAdmissionFailure()
            if (piAdmissionFailure) return piAdmissionFailure
            return await updateMcpState(projectSettings ?? settingsPath, { ...input, enabled: input.action === 'enable' }, (path) => this.settingsFingerprint(path), { agentName, harness: this.harness })
          }
          return await removeMcpDefinition(projectSettings ?? settingsPath, input, (path) => this.settingsFingerprint(path), { agentName })
        }

        if (input.action !== 'remove') return await updatePackageState(projectSettings ?? settingsPath, input, (path) => this.settingsFingerprint(path), { agentName })
        const agentPath = resolveExecutable(this.agentPath)
        if (!agentPath) return { ok: false, reason: 'blocked', output: `${agentName} executable was not found` }
        return await executePiPluginRemove(agentPath, input.source!, safeProjectPath)
      } finally {
        await releaseSettings()
      }
    }
    return await this.queueSettingsMutation(() => (
      this.harness === 'pi' && (input.kind === 'mcp' && input.action !== 'remove'
        || input.kind === 'package' && isOfficialPiMcpAdapterSource(input.source ?? ''))
        ? this.withPiMcpAdmission(mutate)
        : mutate()
    ))
  }

  /** Pi core has no MCP. Do not write adapter configuration until its package is actually installed. */
  private async piMcpAdapterState(): Promise<PiMcpAdapterState | undefined> {
    try {
      const { content, truncated } = await readAtMost(join(this.agentDir, 'settings.json'), MAX_ADAPTER_SETTINGS_BYTES)
      if (truncated) return undefined
      const value = JSON.parse(content) as unknown
      if (!isRecord(value) || !Array.isArray(value.packages)) return undefined
      for (const raw of value.packages) {
        const source = typeof raw === 'string' ? raw : isRecord(raw) && typeof raw.source === 'string' ? raw.source : ''
        if (!isOfficialPiMcpAdapterSource(source)) continue
        const enabled = typeof raw === 'string' || !['extensions', 'skills', 'prompts', 'themes']
          .every((key) => Array.isArray(raw[key]) && raw[key].length === 0)
        return { source, enabled }
      }
      return undefined
    } catch {
      return undefined
    }
  }

  private async piMcpAdapterInstalled(): Promise<boolean> { return (await this.piMcpAdapterState())?.enabled === true }

  private async piMcpAdmissionFailure(): Promise<ProcessOutcome | undefined> {
    if (this.harness !== 'pi' || await this.piMcpAdapterInstalled()) return undefined
    return { ok: false, reason: 'blocked', output: PI_MCP_ADAPTER_REQUIRED_DETAIL }
  }

  private async withPiMcpAdmission<T>(operation: () => Promise<T>): Promise<T> {
    if (this.harness !== 'pi') return await operation()
    const release = await acquireSettingsLock(join(this.agentDir, PI_MCP_ADMISSION_LOCK))
    try { return await operation() } finally { await release() }
  }

  async setSkillEnabled(rawInput: unknown): Promise<ProcessOutcome> {
    if (!this.skillPreferences) {
      return { ok: false, reason: 'blocked', output: 'Skill preferences storage is not configured.' }
    }
    const input = S.decodeUnknownSync(SkillStateInputSchema)(rawInput)
    const safeProjectPath = input.scope === 'project'
      ? await this.authorizeProject(requireString(input.projectPath, 'projectPath', { min: 1, max: 4096 }))
      : undefined
    await this.skillPreferences.setEnabled({
      skillId: input.skillId,
      skillPath: input.skillPath,
      scope: input.scope,
      projectPath: safeProjectPath,
      enabled: input.enabled,
    })
    return { ok: true, output: input.enabled ? 'Skill enabled.' : 'Skill disabled.' }
  }

  /** Revokes a removed project's revealable paths. */
  evictProjects(roots: readonly string[]): void {
    for (const root of roots) this.knownPathsByOwner.delete(`project:${root}`)
  }

  private settingsFingerprint(path: string): Promise<string> {
    return settingsFingerprint(path)
  }
}
