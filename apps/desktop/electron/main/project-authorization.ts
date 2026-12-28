import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { lstat, readFile, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import type { BrowserWindow } from 'electron'
import { homedir } from 'node:os'
import type { SessionRecord } from '../../src/types/api'
import { isBroadProjectRoot } from './multi-repo'
import { HARNESSES } from './harness'
import { isPiProject, type FolderIdentity, type JsonStateStore, type PersistedProject, type StoredProject } from './store'
import { markRootRemoval, releaseRootRemoval, type RootRemovals } from './projectRootRemovalMachine'
import { isPathWithin, requireExistingDirectory, requireExistingPath, requireId, requireString } from 'apex-core/validation'

export function projectRoots(project: StoredProject) {
  return [...project.folders, ...(project.extraFolders ?? [])]
}

export function inferredId(path: string): string {
  return `inferred-${createHash('sha256').update(path).digest('hex').slice(0, 24)}`
}

interface VerifiedFolderIdentity {
  path: string
  identity: FolderIdentity
}

interface FolderIdentityRefresh {
  configured: string
  canonical: string
  expected: FolderIdentity
  current: FolderIdentity
}

interface PersistedAuthorizationContext {
  project: PersistedProject
  folders: Set<string>
  verifiedExtras: string[]
  primaryGranted: boolean
}

interface AuthorizationContext {
  sessions: SessionRecord[]
  canonicalSessionPaths: Map<string, string>
  persisted: PersistedAuthorizationContext[]
  discoveredSessionRoots: Array<{ canonical: string; identity: FolderIdentity }>
}

export interface FolderIdentityFilesystem {
  lstat(path: string): Promise<BigIntStats>
  realpath(path: string): Promise<string>
}

const defaultFolderIdentityFilesystem: FolderIdentityFilesystem = {
  lstat: (path) => lstat(path, { bigint: true }),
  realpath,
}

function folderIdentitiesEqual(left: FolderIdentity, right: FolderIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs
}

/**
 * Device numbers can change when the same filesystem is remounted. Inode plus
 * birth time remains stable across that event and still rejects replacement.
 * Legacy grants lack birth time, so they may upgrade once when the canonical
 * path keeps its inode and the current filesystem proves that the directory
 * predates the grant. Exact device/inode matching is only enough on filesystems
 * that cannot provide a birth time.
 */
function isSameFolderIdentity(expected: FolderIdentity, current: FolderIdentity, grantedAt?: string): boolean {
  if (expected.ino !== current.ino) return false
  if (expected.birthtimeNs !== undefined) {
    if (current.birthtimeNs !== undefined) return expected.birthtimeNs === current.birthtimeNs
    return expected.dev === current.dev
  }
  if (current.birthtimeNs === undefined) return expected.dev === current.dev
  if (grantedAt === undefined) return false
  const grantedAtMs = Date.parse(grantedAt)
  if (!Number.isFinite(grantedAtMs)) return false
  try {
    // The object must predate the grant. A small allowance covers filesystems
    // whose birth time and the desktop clock have different precision.
    return BigInt(current.birthtimeNs) <= BigInt(Math.ceil(grantedAtMs + 5_000)) * 1_000_000n
  } catch { return false }
}

/**
 * One ProjectService instance exists per harness. Instances share the one
 * desktop state store but each sees, creates, and authorizes only records of
 * its own harness: a grant made for Pi never authorizes another harness's
 * cwd and vice versa. Dismissed inferred-project paths remain shared, matching
 * the single dismissedProjectPaths list in persisted state.
 */
export class ProjectAuthorization {
  // Reassigned wholesale (build-new-map-then-swap) so authorization reads are
  // never served from a partially repopulated map.
  protected authorizedRoots = new Map<string, FolderIdentity>()
  protected readOnlyRoots = new Map<string, FolderIdentity>()
  private quarantinedBroadRoots = new Set<string>()
  protected readonly rootRemovals: RootRemovals = new Map()
  protected readonly pendingRemovalIds = new Set<string>()
  protected authorizationRevision = 0
  private authorizationRefresh: { revision: number; promise: Promise<AuthorizationContext> } | undefined
  private canonicalHomeRoot: Promise<string> | undefined
  protected sessionProvider: () => Promise<SessionRecord[]> = async () => []
  protected branchProvider: (cwd: string) => Promise<string | undefined> = async () => undefined
  protected stopProjectProcesses: (roots: string[]) => Promise<void> = async () => undefined

  constructor(
    protected readonly store: JsonStateStore,
    protected readonly windowProvider: () => BrowserWindow | null,
    protected readonly harness: 'pi' = 'pi',
    private readonly identityFilesystem: FolderIdentityFilesystem = defaultFolderIdentityFilesystem,
  ) {}

  /** Persisted projects visible to this instance: exactly its own harness's records. */
  protected ownProjects(projects: readonly StoredProject[]): PersistedProject[] {
    return projects.filter(isPiProject)
  }

  protected async captureFolderIdentity(pathValue: string): Promise<{ path: string; identity: FolderIdentity }> {
    const configured = resolve(requireString(pathValue, 'project folder', { min: 1, max: 4096 }))
    const configuredInfo = await this.identityFilesystem.lstat(configured)
    if (!configuredInfo.isDirectory() || configuredInfo.isSymbolicLink()) throw new TypeError('Project folder must be a stable directory')
    const path = await this.identityFilesystem.realpath(configured)
    const canonicalInfo = await this.identityFilesystem.lstat(path)
    if (!canonicalInfo.isDirectory() || canonicalInfo.isSymbolicLink()) throw new TypeError('Project folder must be a stable directory')
    const toIdentity = (info: BigIntStats): FolderIdentity => ({
      dev: info.dev.toString(),
      ino: info.ino.toString(),
      birthtimeNs: info.birthtimeNs > 0n ? info.birthtimeNs.toString() : undefined,
    })
    const configuredIdentity = toIdentity(configuredInfo)
    const canonicalIdentity = toIdentity(canonicalInfo)
    if (!folderIdentitiesEqual(configuredIdentity, canonicalIdentity)) throw new TypeError('Project folder identity changed while it was being verified')
    return { path, identity: canonicalIdentity }
  }

  protected async isBroadRoot(path: string): Promise<boolean> {
    this.canonicalHomeRoot ??= this.identityFilesystem.realpath(resolve(homedir())).catch(() => resolve(homedir()))
    return isBroadProjectRoot(path, { homePath: await this.canonicalHomeRoot })
  }

  private async verifyFolderIdentity(pathValue: string, expected?: FolderIdentity, grantedAt?: string): Promise<VerifiedFolderIdentity | undefined> {
    if (!expected) return undefined
    try {
      const current = await this.captureFolderIdentity(pathValue)
      return isSameFolderIdentity(expected, current.identity, grantedAt) ? current : undefined
    } catch { return undefined }
  }

  /**
   * Refreshes only still-present grants whose persisted identity is exactly the
   * one that was verified. A concurrent removal or re-grant cannot be undone.
   */
  private async persistFolderIdentityRefreshes(
    refreshes: FolderIdentityRefresh[],
    authorizationRevision: number,
  ): Promise<Set<string>> {
    if (!refreshes.length || authorizationRevision !== this.authorizationRevision) return new Set()
    return this.store.update((state) => {
      if (authorizationRevision !== this.authorizationRevision) return new Set<string>()
      const refreshed = new Set<string>()
      for (const refresh of refreshes) {
        const project = state.projects.find((item) => item.harness === this.harness && projectRoots(item).some((folder) => resolve(folder) === refresh.configured))
        const key = project?.extraFolders?.includes(refresh.configured) ? 'extraFolderIdentities' : 'folderIdentities'
        const storedKey = project?.[key]?.[refresh.configured] ? refresh.configured : refresh.canonical
        const stored = project?.[key]?.[storedKey]
        if (!project || !stored) continue
        if (folderIdentitiesEqual(stored, refresh.current)) {
          refreshed.add(refresh.configured)
          continue
        }
        if (!folderIdentitiesEqual(stored, refresh.expected)) continue
        project[key] = { ...project[key], [storedKey]: refresh.current }
        refreshed.add(refresh.configured)
      }
      return refreshed
    })
  }

  /**
   * The one verify-and-authorize resolution for a persisted project folder:
   * lexical (configured) path, canonical path when it still exists, the
   * recorded identity for either spelling, and the verified canonical path
   * when the on-disk identity still matches the grant.
   */
  protected async resolveFolderAuthorization(
    project: PersistedProject,
    folder: string,
  ): Promise<{ configured: string; canonical: string; expected?: FolderIdentity; verified?: VerifiedFolderIdentity }> {
    const configured = resolve(folder)
    let canonical = configured
    try { canonical = await requireExistingDirectory(configured, 'project folder') } catch { /* Keep stale lexical path visible. */ }
    const identities = project.extraFolders?.includes(folder) ? project.extraFolderIdentities : project.folderIdentities
    const expected = identities?.[configured] ?? identities?.[canonical]
    const verified = await this.verifyFolderIdentity(configured, expected, project.createdAt)
    return { configured, canonical, expected, verified }
  }

  bindProviders(providers: {
    sessions(): Promise<SessionRecord[]>
    branch(cwd: string): Promise<string | undefined>
    stopProjectProcesses?(roots: string[]): Promise<void>
  }): void {
    this.sessionProvider = providers.sessions
    this.branchProvider = providers.branch
    this.stopProjectProcesses = providers.stopProjectProcesses ?? (async () => undefined)
  }

  private async migrateLegacyFolderIdentities(): Promise<void> {
    const legacyProjects = this.ownProjects(this.store.snapshot().projects).filter((project) => project.folderIdentities === undefined)
    if (!legacyProjects.length) return

    const captured = new Map<string, Record<string, FolderIdentity>>()
    for (const project of legacyProjects) {
      const identities: Record<string, FolderIdentity> = {}
      for (const folder of project.folders) {
        try {
          const current = await this.captureFolderIdentity(folder)
          if (await this.isBroadRoot(current.path)) continue
          identities[current.path] = current.identity
        } catch { /* Stale and symlinked legacy grants remain unauthorized. */ }
      }
      if (Object.keys(identities).length) captured.set(project.id, identities)
    }
    if (!captured.size) return

    await this.store.update((state) => {
      for (const project of state.projects) {
        const identities = captured.get(project.id)
        if (identities && project.folderIdentities === undefined) project.folderIdentities = identities
      }
    })
  }

  private async discoverValidSessionRoots(
    sessions: readonly SessionRecord[],
    dismissed: ReadonlySet<string>,
    represented: ReadonlySet<string>,
    authorizationRevision: number,
  ): Promise<Array<{ canonical: string; identity: FolderIdentity }>> {
    const rawPaths = [...new Set(sessions.map((session) => session.projectPath).filter((path): path is string => Boolean(path)))]
    const discovered: Array<{ canonical: string; identity: FolderIdentity }> = []
    const seen = new Set<string>()

    for (const projectPath of rawPaths) {
      if (authorizationRevision !== this.authorizationRevision) break
      try {
        const canonical = await requireExistingDirectory(projectPath, 'session project path')
        if (seen.has(canonical) || represented.has(canonical) || dismissed.has(canonical)) continue
        if (await this.isBroadRoot(canonical)) continue
        seen.add(canonical)
        const { identity } = await this.captureFolderIdentity(canonical)
        discovered.push({ canonical, identity })
      } catch {
        // Stale, unreadable, or non-directory session paths remain unauthorized
      }
    }

    return discovered
  }

  private async resolveDismissedProjectPaths(paths: readonly string[]): Promise<Set<string>> {
    return new Set(await Promise.all(paths.map(async (path) => {
      try { return await requireExistingDirectory(path, 'dismissed project path') } catch { return resolve(path) }
    })))
  }

  private async canonicalizeSessionPaths(sessions: readonly SessionRecord[]): Promise<Map<string, string>> {
    const sessionPaths = [...new Set(sessions.map((session) => session.projectPath))]
    const canonicalSessionPaths = new Map<string, string>()
    await Promise.all(sessionPaths.map(async (path) => {
      try { canonicalSessionPaths.set(path, await requireExistingDirectory(path, 'session project path')) }
      catch { canonicalSessionPaths.set(path, resolve(path)) }
    }))
    return canonicalSessionPaths
  }

  /**
   * Resolves the main repository of a linked Git worktree from its `.git`
   * pointer file. Returns undefined for a normal checkout, a bare repository,
   * or anything that does not parse as a bounded worktree pointer.
   */
  private async linkedWorktreeMainRepository(path: string): Promise<string | undefined> {
    const pointer = join(path, '.git')
    try {
      const info = await this.identityFilesystem.lstat(pointer)
      if (!info.isFile() || info.size > 4096n) return undefined
      const contents = await readFile(pointer, 'utf8')
      const match = /^gitdir:\s*(.+?)\s*$/m.exec(contents)
      if (!match) return undefined
      const gitDir = resolve(dirname(pointer), match[1])
      const worktrees = dirname(gitDir)
      if (basename(worktrees) !== 'worktrees') return undefined
      const mainGitDir = dirname(worktrees)
      if (basename(mainGitDir) !== '.git') return undefined
      return await requireExistingDirectory(dirname(mainGitDir), 'worktree main repository')
    } catch { return undefined }
  }

  /**
   * Folds a linked worktree that was granted as its own project back into the
   * project holding its main repository, so a worktree keeps showing under the
   * repository it belongs to instead of as a sibling project.
   */
  private async absorbLinkedWorktreeProjects(): Promise<void> {
    const own = this.ownProjects(this.store.snapshot().projects)
    if (own.length < 2) return
    const ownerByFolder = new Map<string, string>()
    for (const project of own) {
      for (const folder of new Set([project.path, ...project.folders])) {
        try { ownerByFolder.set(await requireExistingDirectory(folder, 'project folder'), project.id) }
        catch { /* stale folders never own a worktree */ }
      }
    }

    const absorptions = new Map<string, string>()
    for (const project of own) {
      let canonical: string
      try { canonical = await requireExistingDirectory(project.primaryFolder, 'project folder') }
      catch { continue }
      if (project.folders.length !== 1 || project.extraFolders?.length) continue
      const mainRepository = await this.linkedWorktreeMainRepository(canonical)
      if (!mainRepository) continue
      const parentId = ownerByFolder.get(mainRepository)
      if (!parentId || parentId === project.id) continue
      absorptions.set(project.id, parentId)
    }
    if (!absorptions.size) return

    await this.store.update((state) => {
      const byId = new Map(state.projects.map((project) => [project.id, project]))
      const absorbed = new Set<string>()
      for (const [childId, parentId] of absorptions) {
        const child = byId.get(childId)
        const parent = byId.get(parentId)
        if (!child || !parent || parent.harness !== child.harness) continue
        const folders = new Set(parent.folders.map((folder) => resolve(folder)))
        for (const folder of child.folders) folders.add(resolve(folder))
        parent.folders = [...folders]
        parent.folderIdentities = { ...parent.folderIdentities, ...child.folderIdentities }
        absorbed.add(childId)
      }
      if (absorbed.size) state.projects = state.projects.filter((project) => !absorbed.has(project.id))
    })
    this.authorizationRevision += 1
  }

  private async buildAuthorizationContext(authorizationRevision: number): Promise<AuthorizationContext> {
    await this.migrateLegacyFolderIdentities()
    await this.absorbLinkedWorktreeProjects()
    const nextAuthorized = new Map<string, FolderIdentity>()
    const nextReadOnly = new Map<string, FolderIdentity>()
    const nextQuarantinedBroadRoots = new Set<string>()
    const identityRefreshes: FolderIdentityRefresh[] = []
    const persisted: PersistedAuthorizationContext[] = []
    const represented = new Set<string>()

    for (const project of this.ownProjects(this.store.snapshot().projects)) {
      const verifiedExtras: string[] = []
      const folderSet = new Set<string>()
      let primaryGranted = false
      for (const folder of projectRoots(project)) {
        const { configured, canonical, expected, verified } = await this.resolveFolderAuthorization(project, folder)
        folderSet.add(canonical)
        represented.add(configured)
        represented.add(canonical)
        const authorizationPath = verified?.path ?? canonical
        if (await this.isBroadRoot(authorizationPath)) {
          nextQuarantinedBroadRoots.add(authorizationPath)
          continue
        }
        if (verified && expected) {
          if (configured === resolve(project.primaryFolder)) primaryGranted = true
          if (project.extraFolders?.includes(folder)) verifiedExtras.push(verified.path)
          nextAuthorized.set(configured, verified.identity)
          if (!folderIdentitiesEqual(expected, verified.identity)) {
            identityRefreshes.push({ configured, canonical, expected, current: verified.identity })
          }
        }
      }
      persisted.push({ project, folders: folderSet, primaryGranted, verifiedExtras })
    }

    const snapshot = this.store.snapshot()
    const dismissed = await this.resolveDismissedProjectPaths(snapshot.dismissedProjectPaths)
    const sessions = await this.sessionProvider()
    const canonicalSessionPaths = await this.canonicalizeSessionPaths(sessions)
    const discoveredSessionRoots = await this.discoverValidSessionRoots(sessions, dismissed, represented, authorizationRevision)
    for (const { canonical, identity } of discoveredSessionRoots) nextReadOnly.set(canonical, identity)

    if (authorizationRevision === this.authorizationRevision && identityRefreshes.length) {
      const refreshed = await this.persistFolderIdentityRefreshes(identityRefreshes, authorizationRevision)
      for (const refresh of identityRefreshes) if (!refreshed.has(refresh.configured)) nextAuthorized.delete(refresh.configured)
    }
    if (authorizationRevision === this.authorizationRevision) {
      this.authorizedRoots = nextAuthorized
      this.readOnlyRoots = nextReadOnly
      this.quarantinedBroadRoots = nextQuarantinedBroadRoots
    }
    return { sessions, canonicalSessionPaths, persisted, discoveredSessionRoots }
  }

  protected refreshAuthorization(force = false): Promise<AuthorizationContext> {
    if (force) this.authorizationRevision += 1
    const revision = this.authorizationRevision
    if (!force && this.authorizationRefresh?.revision === revision) return this.authorizationRefresh.promise
    const promise = this.buildAuthorizationContext(revision)
    const tracked = promise.then(
      (context) => {
        if (this.authorizationRefresh?.promise === tracked) this.authorizationRefresh = undefined
        return context
      },
      (error: unknown) => {
        if (this.authorizationRefresh?.promise === tracked) this.authorizationRefresh = undefined
        throw error
      },
    )
    this.authorizationRefresh = { revision, promise: tracked }
    return tracked
  }

  async remove(idValue: unknown): Promise<boolean> {
    this.authorizationRevision += 1
    const id = requireId(idValue, 'project id')
    const removalId = randomUUID()
    const roots: string[] = []
    const marked: string[] = []
    const mark = (root: string): void => {
      if (marked.includes(root)) return
      marked.push(root)
      markRootRemoval(this.rootRemovals, root, removalId)
    }
    try {
      this.pendingRemovalIds.add(id)

      const projects = this.ownProjects(this.store.snapshot().projects)
      const persisted = projects.find((project) => project.id === id)
      const independentlyGranted = new Set(projects.filter(project => project.id !== id).flatMap(projectRoots))
      const persistedPaths: string[] = []
      if (persisted) {
        for (const folder of projectRoots(persisted)) {
          // A linked folder can also be the root of a separate project.
          if (independentlyGranted.has(folder) && (persisted.extraFolders?.includes(folder) ||
            projects.some(project => project.id !== id && project.extraFolders?.includes(folder)))) continue
          const configured = resolve(folder)
          persistedPaths.push(configured)
          mark(configured)
          this.authorizedRoots.delete(configured)
          this.readOnlyRoots.delete(configured)
          // Linked grants are always canonical. A replacement symlink does not grant its target.
          if (persisted.extraFolders?.includes(folder)) continue
          try {
            const canonical = await requireExistingDirectory(configured, 'project folder')
            if (canonical !== configured) {
              persistedPaths.push(canonical)
              mark(canonical)
              this.authorizedRoots.delete(canonical)
              this.readOnlyRoots.delete(canonical)
            }
          } catch { /* Keep the lexical path dismissed even when it is stale. */ }
        }
      }

      let inferredPath: string | undefined
      if (!persisted) {
        // Synchronously match any known in-memory root for this inferred ID before awaiting
        for (const root of [...this.readOnlyRoots.keys(), ...this.authorizedRoots.keys()]) {
          if (inferredId(root) === id) {
            inferredPath = root
            mark(root)
            this.readOnlyRoots.delete(root)
            this.authorizedRoots.delete(root)
            break
          }
        }

        if (!inferredPath) {
          const sessions = await this.sessionProvider()
          for (const pathValue of [...new Set(sessions.map((session) => session.projectPath).filter((p): p is string => Boolean(p)))]) {
            try {
              const path = await requireExistingDirectory(pathValue, 'session project path')
              if (inferredId(path) === id && !(await this.isBroadRoot(path))) {
                inferredPath = path
                mark(path)
                this.readOnlyRoots.delete(path)
                this.authorizedRoots.delete(path)
                break
              }
            } catch { /* Not a removable inferred project. */ }
          }
        }
      }

      roots.push(...(persisted ? persistedPaths : inferredPath ? [inferredPath] : []))
      if (roots.length) {
        await this.stopProjectProcesses([...new Set(roots)])
      }
      return await this.store.update((state) => {
        const index = state.projects.findIndex((project) => project.id === id && project.harness === this.harness)
        const paths = [...new Set([...persistedPaths, ...marked, ...(inferredPath ? [inferredPath] : [])])]
        if (!paths.length && index < 0) return false
        if (index >= 0) state.projects.splice(index, 1)
        const removed = new Set(paths)
        state.projects = state.projects.filter((project) => {
          if (project.harness !== this.harness) return true
          project.folders = project.folders.filter((folder) => !removed.has(resolve(folder)))
          if (project.extraFolders) {
            project.extraFolders = project.extraFolders.filter(folder => !removed.has(resolve(folder)))
            for (const path of removed) delete project.extraFolderIdentities?.[path]
          }
          if (!project.folders.length) return false
          if (removed.has(resolve(project.primaryFolder))) project.primaryFolder = project.folders[0]
          if (removed.has(resolve(project.path))) project.path = project.primaryFolder
          if (project.folderIdentities) {
            for (const folder of Object.keys(project.folderIdentities)) {
              if (removed.has(resolve(folder))) delete project.folderIdentities[folder]
            }
          }
          return true
        })
        const dismissed = new Set(state.dismissedProjectPaths.map((path) => resolve(path)))
        for (const path of paths) dismissed.add(path)
        state.dismissedProjectPaths = [...dismissed]
        return true
      })
    } finally {
      try {
        // Fail closed: a rebuild superseded by a concurrent grant must not leave removed roots authorized.
        for (const root of marked) {
          this.authorizedRoots.delete(root)
          this.readOnlyRoots.delete(root)
        }
        await this.refreshAuthorization(true)
      } finally {
        for (const root of marked) releaseRootRemoval(this.rootRemovals, root, removalId)
        this.pendingRemovalIds.delete(id)
      }
    }
  }

  /** Grants cannot re-authorize a root while a removal owns its mark. */
  protected assertNotRemoving(path: string): void {
    if (this.rootRemovals.has(path)) throw new TypeError('project is being removed; add it again after the removal finishes')
  }

  private async authorizedRootFor(path: string, options: { readOnly?: boolean } = {}): Promise<string> {
    const isReadOnly = options.readOnly === true
    const isPendingRemoval = this.pendingRemovalIds.has(inferredId(path)) || [...this.rootRemovals.keys()].some((root) => isPathWithin(root, path))
    let refreshedAuthorization = false
    if (!isPendingRemoval && !this.authorizedRoots.size && (!isReadOnly || !this.readOnlyRoots.size)) {
      await this.refreshAuthorization()
      refreshedAuthorization = true
    }
    const authorizationRevision = this.authorizationRevision
    const snapshot = this.store.snapshot()
    const dismissed = await this.resolveDismissedProjectPaths(snapshot.dismissedProjectPaths)
    const ownPersistedFolders = new Set(this.ownProjects(snapshot.projects).flatMap((p) => projectRoots(p).map((f) => resolve(f))))

    const checkRoots = async (map: Map<string, FolderIdentity>, isReadOnlyMap: boolean): Promise<string | undefined> => {
      const roots: string[] = []
      for (const [configured, expected] of map) {
        if (this.rootRemovals.has(configured) || this.pendingRemovalIds.has(inferredId(configured))) continue
        if (isReadOnlyMap && dismissed.has(configured) && !ownPersistedFolders.has(configured)) {
          map.delete(configured)
          continue
        }
        const verified = await this.verifyFolderIdentity(configured, expected)
        if (!verified) { map.delete(configured); continue }
        if (isReadOnlyMap && dismissed.has(verified.path) && !ownPersistedFolders.has(configured)) {
          map.delete(configured)
          continue
        }
        if (!folderIdentitiesEqual(expected, verified.identity)) {
          if (!isReadOnlyMap) {
            const refreshed = await this.persistFolderIdentityRefreshes([{
              configured,
              canonical: verified.path,
              expected,
              current: verified.identity,
            }], authorizationRevision)
            if (!refreshed.has(configured)) { map.delete(configured); continue }
          }
          // Read-only roots are re-captured by the next discovery pass; refreshing in place would only hide drift.
          if (!isReadOnlyMap) map.set(configured, verified.identity)
        }
        if (this.rootRemovals.has(verified.path) || this.pendingRemovalIds.has(inferredId(verified.path))) continue
        roots.push(verified.path)
      }
      return roots.filter((root) => isPathWithin(root, path)).sort((a, b) => b.length - a.length)[0]
    }

    let authorizedRoot = await checkRoots(this.authorizedRoots, false)
    if (!authorizedRoot && isReadOnly) {
      authorizedRoot = await checkRoots(this.readOnlyRoots, true)
    }

    if (authorizationRevision !== this.authorizationRevision) {
      throw new TypeError('project authorization changed while the request was being checked')
    }

    if (!authorizedRoot && isReadOnly && !isPendingRemoval && !refreshedAuthorization) {
      await this.refreshAuthorization()
      if (authorizationRevision !== this.authorizationRevision) {
        throw new TypeError('project authorization changed while the request was being checked')
      }
      authorizedRoot = await checkRoots(this.authorizedRoots, false)
      if (!authorizedRoot) {
        authorizedRoot = await checkRoots(this.readOnlyRoots, true)
      }
    }

    if (!authorizedRoot) {
      const productName = HARNESSES[this.harness].productName
      if ([...this.rootRemovals.keys()].some((root) => isPathWithin(root, path)) || this.pendingRemovalIds.has(inferredId(path))) {
        throw new TypeError(`path is not inside an added ${productName} project because its project is being removed`)
      }
      if ([...this.quarantinedBroadRoots].some((root) => isPathWithin(root, path))) {
        throw new TypeError(`path is covered by an unsafe broad ${productName} project grant; remove it and add a narrower project folder`)
      }
      throw new TypeError(`path is not inside an added ${productName} project or its folder identity changed`)
    }
    return authorizedRoot
  }

  /** Resolve collaboration against one explicit, currently verified project grant. */
  async collaborationScope(value: string): Promise<{ projectId: string; folders: string[] }> {
    const cwd = await requireExistingDirectory(value, 'cwd')
    const revision = this.authorizationRevision
    const projects = this.ownProjects(this.store.snapshot().projects)
    const fingerprint = JSON.stringify(projects)
    const candidates: Array<{ projectId: string; folders: string[] }> = []
    if ([...this.rootRemovals.keys()].some((root) => isPathWithin(root, cwd)) || this.pendingRemovalIds.has(inferredId(cwd))) {
      throw new TypeError('project is being removed')
    }
    for (const project of projects) {
      if (this.pendingRemovalIds.has(project.id)) {
        if (projectRoots(project).some((folder) => isPathWithin(resolve(folder), cwd))) throw new TypeError('project is being removed')
        continue
      }
      const folders: string[] = []
      let primaryGranted = false
      for (const folder of projectRoots(project)) {
        const { configured, canonical, verified } = await this.resolveFolderAuthorization(project, folder)
        if (!verified || await this.isBroadRoot(verified.path)) {
          // A stale grant cannot become a route through an overlapping parent grant.
          if (isPathWithin(configured, cwd) || isPathWithin(canonical, cwd)) throw new TypeError('project folder identity changed')
          continue
        }
        if (this.rootRemovals.has(configured) || this.rootRemovals.has(verified.path) || this.pendingRemovalIds.has(inferredId(verified.path))) continue
        folders.push(verified.path)
        if (configured === resolve(project.primaryFolder)) primaryGranted = true
      }
      if (folders.some((folder) => isPathWithin(folder, cwd))) {
        if (!primaryGranted) throw new TypeError('project primary folder is not currently granted')
        candidates.push({ projectId: project.id, folders: [...new Set(folders)] })
      }
    }
    if ([...this.rootRemovals.keys()].some((root) => isPathWithin(root, cwd)) || candidates.some(({ projectId }) => this.pendingRemovalIds.has(projectId))) {
      throw new TypeError('project is being removed')
    }
    if (revision !== this.authorizationRevision || fingerprint !== JSON.stringify(this.ownProjects(this.store.snapshot().projects))) {
      throw new TypeError('project authorization changed while the request was being checked')
    }
    if (candidates.length !== 1) throw new TypeError('cwd must belong to exactly one explicitly granted project')
    return candidates[0]
  }

  async authorizePath(value: string): Promise<string> {
    const path = await requireExistingPath(value)
    await this.authorizedRootFor(path, { readOnly: true })
    return path
  }

  async authorizeProjectRoot(value: string): Promise<string> {
    const path = await requireExistingDirectory(value, 'project path')
    return await this.authorizedRootFor(path, { readOnly: false })
  }

  async authorizeCwd(value: string): Promise<string> {
    const cwd = await requireExistingDirectory(value, 'cwd')
    await this.authorizedRootFor(cwd, { readOnly: false })
    return cwd
  }

  async authorizeReadOnlyCwd(value: string): Promise<string> {
    const cwd = await requireExistingDirectory(value, 'cwd')
    await this.authorizedRootFor(cwd, { readOnly: true })
    return cwd
  }
}
