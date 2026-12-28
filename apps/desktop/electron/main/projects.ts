import { HARNESSES } from './harness'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import { dialog, type OpenDialogOptions } from 'electron'
import { ProjectAuthorization, inferredId, projectRoots } from './project-authorization'
import { discoverProjectRepositories, IGNORED_PROJECT_DIRECTORIES, MAX_WORKSPACE_FOLDERS, parseCodeWorkspaceFile } from './multi-repo'
export type { FolderIdentityFilesystem } from './project-authorization'
export { IGNORED_PROJECT_DIRECTORIES, isBroadProjectRoot } from './multi-repo'
import { sortProjects } from '../../src/lib/project-order'
import type { GitWorktree, ProjectFileEntry, ProjectFileListing, ProjectRecord, ProjectScripts, SessionRecord } from '../../src/types/api'
import { markRootRemoval, releaseRootRemoval } from './projectRootRemovalMachine'
import { listGitWorktrees } from './git'
import { readApexConfig } from './apex-config'
import { collectWorktreeSetupCommands, discoverProjectScripts } from './project-scripts'
import { readWorkspaceText, writeWorkspaceText } from './workspace-text'
import { createWorkspaceDirectory, createWorkspaceFile, deleteWorkspacePath, duplicateWorkspacePath, renameWorkspacePath } from './workspace-files'
import { comparePaths, mapLimit } from 'apex-core/lib/async'
import type { FolderIdentity, PersistedProject } from './store'
import { rejectUnknownKeys, requireBoolean, requireExistingDirectory, requireId, requireInteger, requireRecord, requireString } from 'apex-core/validation'

const MAX_CONCURRENT_BRANCH_LOOKUPS = 4

interface SessionProjectStats {
  count: number
  earliestCreatedAt: string
  latestUpdatedAt: string
}

function aggregateSessionProjectStats(
  sessions: readonly SessionRecord[],
  canonicalSessionPaths: ReadonlyMap<string, string>,
): Map<string, SessionProjectStats> {
  const stats = new Map<string, SessionProjectStats>()
  for (const session of sessions) {
    const projectPath = canonicalSessionPaths.get(session.projectPath)!
    const current = stats.get(projectPath)
    if (!current) {
      stats.set(projectPath, {
        count: 1,
        earliestCreatedAt: session.createdAt,
        latestUpdatedAt: session.updatedAt,
      })
      continue
    }
    current.count += 1
    if (session.createdAt < current.earliestCreatedAt) current.earliestCreatedAt = session.createdAt
    if (session.updatedAt > current.latestUpdatedAt) current.latestUpdatedAt = session.updatedAt
  }
  return stats
}

function projectRecord(project: PersistedProject, sessionCount: number, gitBranch?: string): ProjectRecord {
  const { id, harness, name, path, primaryFolder, extraFolders, pinned, createdAt, lastOpenedAt, scripts } = project
  return {
    id, harness, name, path, primaryFolder, folders: projectRoots(project), extraFolders,
    pinned, createdAt, lastOpenedAt, scripts: scripts ? { ...scripts } : undefined, sessionCount, gitBranch,
  }
}

async function enrichScripts(record: ProjectRecord) {
  const config = await readApexConfig(record.primaryFolder)
  if (Object.keys(config).length) {
    record.apexConfig = {
      iconPath: config.iconPath,
      defaultCheckoutStrategy: config.defaultCheckoutStrategy,
      worktreeSetupCommands: collectWorktreeSetupCommands(config),
      worktreeTeardownCommands: [...config.worktree?.teardown ?? []],
      ignorePaths: [...config.ignorePaths ?? []],
    }
  }
  const discovered = await discoverProjectScripts(record.primaryFolder, config)
  if (discovered.length) record.discoveredScripts = discovered
  return record
}

export class ProjectService extends ProjectAuthorization {
  private async enrich(record: ProjectRecord, verifiedExtras: string[]) {
    await enrichScripts(record)
    record.repositories = await discoverProjectRepositories([record.primaryFolder, ...verifiedExtras], record.apexConfig?.ignorePaths)
    for (const repo of record.repositories) {
      if (repo.isPrimary) repo.branch = record.gitBranch
    }
    return record
  }

  async list(): Promise<ProjectRecord[]> {
    const { sessions, canonicalSessionPaths, persisted, discoveredSessionRoots } = await this.refreshAuthorization()
    const sessionStats = aggregateSessionProjectStats(sessions, canonicalSessionPaths)
    const records: ProjectRecord[] = []
    const branchTargets: Array<{ record: ProjectRecord; cwd: string; verifiedExtras: string[] }> = []

    const nestedWorktreePaths = new Set<string>()
    for (const { project } of persisted) {
      const root = resolve(project.path)
      for (const folder of project.folders) if (resolve(folder) !== root) nestedWorktreePaths.add(resolve(folder))
    }

    for (const { project, folders, primaryGranted, verifiedExtras } of persisted) {
      if (nestedWorktreePaths.has(resolve(project.path))) continue
      let sessionCount = 0
      for (const folder of folders) sessionCount += sessionStats.get(folder)?.count ?? 0
      const record = projectRecord(project, sessionCount)
      records.push(record)
      if (primaryGranted) branchTargets.push({ record, cwd: project.primaryFolder, verifiedExtras })
    }

    for (const { canonical } of discoveredSessionRoots) {
      const stats = sessionStats.get(canonical)
      const record: ProjectRecord = {
        id: inferredId(canonical),
        harness: this.harness,
        name: basename(canonical) || canonical,
        path: canonical,
        folders: [canonical],
        primaryFolder: canonical,
        pinned: false,
        createdAt: stats?.earliestCreatedAt ?? new Date().toISOString(),
        lastOpenedAt: stats?.latestUpdatedAt ?? new Date().toISOString(),
        sessionCount: stats?.count ?? 0,
        gitBranch: undefined,
        inferred: true,
        readOnly: true,
      }
      records.push(record)
    }

    // Branch enrichment runs after the swap: authorization must never wait on
    // git subprocesses.
    let branchLookupFailed = false
    await mapLimit(branchTargets, MAX_CONCURRENT_BRANCH_LOOKUPS, async (target) => {
      if (branchLookupFailed) return target
      try { target.record.gitBranch = await this.branchProvider(target.cwd) }
      catch (error) {
        // mapLimit owns all worker promises, so concurrent failures remain
        // handled. Stop admitting queued Git work once the first one fails.
        branchLookupFailed = true
        throw error
      }
      await this.enrich(target.record, target.verifiedExtras)
      return target
    })
    return sortProjects(records, 'recent')
  }

  async resolveCheckoutProject(idValue: unknown): Promise<ProjectRecord> {
    const id = requireId(idValue, 'project id')
    const project = (await this.list()).find((record) => record.id === id && !record.inferred && !record.readOnly)
    if (!project) throw new TypeError('Project is not explicitly granted to this harness')
    const primaryFolder = await this.authorizeCwd(project.primaryFolder)
    return { ...project, primaryFolder }
  }

  async refreshCheckoutProject(idValue: unknown): Promise<ProjectRecord> {
    return this.resolveCheckoutProject(idValue)
  }

  async adoptCheckoutWorktree(idValue: unknown, parentCwdValue: unknown, pathValue: unknown): Promise<ProjectRecord> {
    const id = requireId(idValue, 'project id')
    const project = await this.resolveCheckoutProject(id)
    const parentCwd = await this.authorizeCwd(requireString(parentCwdValue, 'cwd', { min: 1, max: 4096 }))
    if (resolve(project.primaryFolder) !== parentCwd) throw new TypeError('worktree parent project is not an authorized grant')
    const requested = resolve(requireString(pathValue, 'worktree path', { min: 1, max: 4096 }))
    const linked = (await listGitWorktrees(parentCwd)).find((worktree) => resolve(worktree.path) === requested)
    if (!linked) throw new TypeError('worktree path is not linked to the authorized Git repository')
    const { path, identity } = await this.captureFolderIdentity(linked.path)
    const next = await this.persistWorktree(parentCwd, path, identity)
    if (next.id !== id) throw new TypeError('worktree belongs to a different project grant')
    return next
  }

  async chooseCheckoutWorktreePath(cwdValue: unknown, branchValue: unknown, worktrees: readonly GitWorktree[]): Promise<string | undefined> {
    const cwd = await this.authorizeCwd(requireString(cwdValue, 'cwd', { min: 1, max: 4096 }))
    const branch = requireString(branchValue, 'branch', { min: 1, max: 255, trim: true })
    const current = worktrees.find((worktree) => worktree.current) ?? worktrees.find((worktree) => resolve(worktree.path) === cwd)
    if (!current) throw new Error('Git worktree list did not include the current worktree')
    const safeBranch = branch.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^\.+|\.+$/g, '').slice(0, 120) || 'worktree'
    const defaultPath = join(dirname(current.path), `${basename(current.path)}-${safeBranch}`)
    const parent = this.windowProvider()
    const options = { title: 'Create Git worktree', buttonLabel: 'Create Worktree', defaultPath }
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return undefined
    const targetPath = resolve(requireString(result.filePath, 'worktree path', { min: 1, max: 4096 }))
    if (await this.isBroadRoot(targetPath)) throw new TypeError('Broad filesystem roots cannot be added as worktrees')
    return targetPath
  }

  /**
   * Grants `path` to this harness: undismisses it, refreshes or creates the
   * owning persisted project, publishes the authorization, and returns the
   * enriched record. `knownSessions` reuses an already-loaded session list.
   */
  private async grantProjectFolder(path: string, identity: FolderIdentity, knownSessions?: readonly SessionRecord[]): Promise<ProjectRecord> {
    if (await this.isBroadRoot(path)) throw new TypeError('Broad filesystem roots cannot be added as projects')
    this.assertNotRemoving(path)
    const now = new Date().toISOString()
    const sessions = knownSessions ?? await this.sessionProvider()
    const gitBranch = await this.branchProvider(path)
    const project = await this.store.update((state): PersistedProject => {
      this.assertNotRemoving(path)
      state.dismissedProjectPaths = state.dismissedProjectPaths.filter((item) => resolve(item) !== path)
      const existing = this.ownProjects(state.projects).find((item) => resolve(item.path) === path || item.folders.some((folder) => resolve(folder) === path))
      if (existing) {
        existing.lastOpenedAt = now
        existing.folderIdentities = { ...existing.folderIdentities, [path]: identity }
        return existing
      }
      const created: PersistedProject = {
        id: randomUUID(),
        harness: this.harness,
        name: basename(path) || path,
        path,
        folders: [path],
        primaryFolder: path,
        pinned: false,
        createdAt: now,
        lastOpenedAt: now,
        folderIdentities: { [path]: identity },
      }
      state.projects.push(created)
      return created
    })
    this.assertNotRemoving(path)
    if (!this.store.snapshot().projects.some((item) => item.id === project.id && item.folders.includes(path))) {
      throw new TypeError('project was removed while granting access')
    }
    this.authorizationRevision += 1
    this.authorizedRoots.set(path, identity)
    const granted = new Set(projectRoots(project).map(folder => resolve(folder)))
    const count = sessions.filter(session => granted.has(resolve(session.projectPath))).length
    return this.enrich(projectRecord(project, count, gitBranch), await this.verifiedExtras(project))
  }

  private async persistWorktree(parentCwd: string, path: string, identity: FolderIdentity): Promise<ProjectRecord> {
    if (await this.isBroadRoot(path)) throw new TypeError('Broad filesystem roots cannot be added as projects')
    this.assertNotRemoving(path)
    const now = new Date().toISOString()
    let parentId: string | undefined
    for (const item of this.ownProjects(this.store.snapshot().projects)) {
      for (const candidate of new Set([item.path, ...item.folders])) {
        try {
          if (await requireExistingDirectory(candidate, 'project folder') === parentCwd) {
            parentId = item.id
            break
          }
        } catch { /* missing configured folders do not identify the parent grant */ }
      }
      if (parentId) break
    }
    if (!parentId) throw new TypeError('worktree parent project is not an authorized grant')
    const sessions = await this.sessionProvider()
    const gitBranch = await this.branchProvider(path)
    const project = await this.store.update((state): PersistedProject => {
      this.assertNotRemoving(path)
      state.dismissedProjectPaths = state.dismissedProjectPaths.filter((item) => resolve(item) !== path)
      const own = this.ownProjects(state.projects)
      const parent = own.find((item) => item.id === parentId)
      if (!parent) throw new TypeError('worktree parent project is not an authorized grant')
      const absorbed = own.filter((item) => item.id !== parent.id && (resolve(item.path) === path || item.folders.some((folder) => resolve(folder) === path)))
      const folders = new Set(parent.folders.map((folder) => resolve(folder)))
      folders.add(path)
      const identities = { ...parent.folderIdentities, [path]: identity }
      for (const item of absorbed) {
        for (const folder of item.folders) folders.add(resolve(folder))
        Object.assign(identities, item.folderIdentities)
        identities[path] = identity
      }
      parent.folders = [...folders]
      parent.primaryFolder = path
      parent.lastOpenedAt = now
      parent.folderIdentities = identities
      if (absorbed.length) {
        const absorbedSet = new Set(absorbed.map((item) => item.id))
        state.projects = state.projects.filter((item) => !absorbedSet.has(item.id))
      }
      return parent
    })
    this.assertNotRemoving(path)
    if (!this.store.snapshot().projects.some((item) => item.id === project.id && item.folders.includes(path))) {
      throw new TypeError('project was removed while granting access')
    }
    this.authorizationRevision += 1
    this.authorizedRoots.set(path, identity)
    const granted = new Set(projectRoots(project).map((folder) => resolve(folder)))
    const count = sessions.filter(session => granted.has(resolve(session.projectPath))).length
    return this.enrich(projectRecord(project, count, gitBranch), await this.verifiedExtras(project))
  }

  private async verifiedExtras(project: PersistedProject) {
    const folders = project.extraFolders ?? []
    const verifiedPaths = await mapLimit(folders, 4, async folder => {
      const { verified } = await this.resolveFolderAuthorization(project, folder)
      return verified && !await this.isBroadRoot(verified.path) ? verified.path : null
    })
    return folders.filter(folder => verifiedPaths.includes(folder))
  }

  private async grantedProject(id: string) {
    const project = this.ownProjects(this.store.snapshot().projects).find(item => item.id === id)
    if (!project || this.pendingRemovalIds.has(id)) throw new TypeError('Project is not explicitly granted')
    const { verified } = await this.resolveFolderAuthorization(project, project.primaryFolder)
    if (!verified || await this.isBroadRoot(verified.path)) throw new TypeError('Project folder identity changed')
    this.assertNotRemoving(verified.path)
    return project
  }

  async listRepositories(projectId: string) {
    const project = await this.grantedProject(requireId(projectId))
    const config = await readApexConfig(project.primaryFolder)
    const repos = await discoverProjectRepositories([project.primaryFolder, ...await this.verifiedExtras(project)], config.ignorePaths)
    await mapLimit(repos, MAX_CONCURRENT_BRANCH_LOOKUPS, async repo => {
      repo.branch = await this.branchProvider(repo.path)
      return repo
    })
    return repos
  }

  private async pick(options: OpenDialogOptions) {
    const parent = this.windowProvider()
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
    return result.canceled || result.filePaths.length !== 1 ? undefined : result.filePaths[0]
  }

  private async captureGrant(folder: string) {
    const grant = await this.captureFolderIdentity(folder)
    if (await this.isBroadRoot(grant.path)) throw new TypeError('Broad filesystem roots cannot be added as projects')
    this.assertNotRemoving(grant.path)
    return grant
  }

  private attach(project: PersistedProject, path: string, identity: FolderIdentity) {
    this.assertNotRemoving(path)
    if (this.pendingRemovalIds.has(project.id)) throw new TypeError('Project is being removed')
    if (project.folders.includes(path)) return
    const folders = new Set(project.extraFolders)
    folders.add(path)
    if (folders.size >= MAX_WORKSPACE_FOLDERS) throw new RangeError('A workspace supports up to 32 folders')
    project.extraFolders = [...folders]
    project.extraFolderIdentities = { ...project.extraFolderIdentities, [path]: identity }
  }

  async addFolder(projectId: string, folderPath?: string) {
    const id = requireId(projectId)
    const folder = folderPath ?? await this.pick({ title: 'Add folder', properties: ['openDirectory'] })
    if (folder === undefined) return null
    const { path, identity } = await this.captureGrant(folder)
    const current = await this.grantedProject(id)
    await this.store.update(state => {
      const project = this.ownProjects(state.projects).find(item => item.id === id)
      if (!project || project.primaryFolder !== current.primaryFolder) throw new TypeError('Project changed')
      this.attach(project, path, identity)
      state.dismissedProjectPaths = state.dismissedProjectPaths.filter(item => resolve(item) !== path)
    })
    this.authorizationRevision++
    return this.resolveCheckoutProject(id)
  }

  async removeFolder(projectId: string, folderPath: string) {
    const id = requireId(projectId)
    const path = resolve(requireString(folderPath, 'folder path', { min: 1, max: 4096 }))
    const project = this.ownProjects(this.store.snapshot().projects).find(item => item.id === id)
    if (!project?.extraFolders?.includes(path) || project.folders.includes(path)) throw new TypeError('Only linked folders can be removed')
    this.assertNotRemoving(path)
    const removal = randomUUID()
    markRootRemoval(this.rootRemovals, path, removal)
    this.authorizationRevision++
    const shared = this.ownProjects(this.store.snapshot().projects).some(item => item.id !== id && projectRoots(item).includes(path))
    try {
      if (!shared) await this.stopProjectProcesses([path])
      await this.store.update(state => {
        const target = this.ownProjects(state.projects).find(item => item.id === id)
        if (!target?.extraFolders?.includes(path)) throw new TypeError('Linked folder changed')
        target.extraFolders = target.extraFolders.filter(folder => folder !== path)
        delete target.extraFolderIdentities?.[path]
        if (!this.ownProjects(state.projects).some(item => projectRoots(item).includes(path))) state.dismissedProjectPaths.push(path)
      })
    } finally {
      if (!shared) {
        this.authorizedRoots.delete(path)
        this.readOnlyRoots.delete(path)
      }
      this.authorizationRevision++
      releaseRootRemoval(this.rootRemovals, path, removal)
    }
    return this.resolveCheckoutProject(id)
  }

  async importCodeWorkspace(filePath?: string) {
    const file = filePath ?? await this.pick({ title: 'Import workspace', properties: ['openFile'], filters: [{ name: 'VS Code workspace', extensions: ['code-workspace'] }] })
    if (file === undefined) return null
    const { name, primaryFolder, extraFolders, skipped } = await parseCodeWorkspaceFile(file)
    const primary = await this.captureGrant(primaryFolder)
    const extras = await mapLimit(extraFolders, 4, folder => this.captureGrant(folder))
    extras.sort((a, b) => extraFolders.indexOf(a.path) - extraFolders.indexOf(b.path))
    const paths = new Set([primary.path, ...extras.map(extra => extra.path)])
    if (filePath === undefined) {
      const result = await dialog.showMessageBox({
        type: 'question', message: 'Grant project access to these folders?',
        detail: [...paths, ...(skipped ? [skipped + ' entries skipped'] : [])].join('\n'),
        buttons: ['Import', 'Cancel'], cancelId: 1, defaultId: 1,
      })
      if (result.response !== 0) return null
    }
    const id = await this.store.update(state => {
      const path = primary.path
      this.assertNotRemoving(path)
      const now = new Date().toISOString()
      let project = this.ownProjects(state.projects).find(item => item.primaryFolder === path)
      if (!project) {
        project = { id: randomUUID(), harness: this.harness, name, path, primaryFolder: path, folders: [path], pinned: false, createdAt: now, lastOpenedAt: now }
        state.projects.push(project)
      }
      if (this.pendingRemovalIds.has(project.id)) throw new TypeError('Project is being removed')
      project.name = name
      project.lastOpenedAt = now
      project.folderIdentities = { ...project.folderIdentities, [path]: primary.identity }
      for (const extra of extras) this.attach(project, extra.path, extra.identity)
      state.dismissedProjectPaths = state.dismissedProjectPaths.filter(item => !paths.has(resolve(item)))
      return project.id
    })
    this.authorizationRevision++
    return this.resolveCheckoutProject(id)
  }

  async add(): Promise<ProjectRecord | null> {
    const folder = await this.pick({ title: 'Add project folder', properties: ['openDirectory', 'createDirectory'] })
    if (!folder) return null
    const { path, identity } = await this.captureFolderIdentity(folder)
    return this.grantProjectFolder(path, identity)
  }

  async grantInferred(pathValue: unknown): Promise<ProjectRecord> {
    const { path, identity } = await this.captureFolderIdentity(String(pathValue))
    if (await this.isBroadRoot(path)) throw new TypeError('Broad filesystem roots cannot be inferred as projects')
    const sessions = await this.sessionProvider()
    let discovered = false
    for (const session of sessions) {
      try {
        if (await requireExistingDirectory(session.projectPath, 'session project path') === path) { discovered = true; break }
      } catch { /* Ignore stale session project paths. */ }
    }
    if (!discovered) throw new TypeError(`Project path was not discovered from a ${HARNESSES[this.harness].productName} session`)
    return this.grantProjectFolder(path, identity, sessions)
  }

  async touch(idValue: unknown): Promise<boolean> {
    const id = requireId(idValue, 'project id')
    return this.store.update((state) => {
      const project = state.projects.find((item) => item.id === id && item.harness === this.harness)
      if (!project) return false
      project.lastOpenedAt = new Date().toISOString()
      return true
    })
  }

  async setPinned(idValue: unknown, pinnedValue: unknown): Promise<boolean> {
    const id = requireId(idValue, 'project id')
    const pinned = requireBoolean(pinnedValue, 'pinned')
    return this.store.update((state) => {
      const project = state.projects.find((item) => item.id === id && item.harness === this.harness)
      if (!project) return false
      project.pinned = pinned
      return true
    })
  }

  async updateScripts(idValue: unknown, scriptsValue: unknown): Promise<ProjectScripts> {
    const id = requireId(idValue, 'project id')
    const input = requireRecord(scriptsValue, 'project scripts')
    rejectUnknownKeys(input, ['setup', 'run'], 'project scripts')
    const setup = requireString(input.setup, 'setup script', { max: 64 * 1024, trim: true })
    const run = requireString(input.run, 'run script', { max: 64 * 1024, trim: true })
    return this.store.update((state) => {
      const project = state.projects.find((item) => item.id === id && item.harness === this.harness)
      if (!project) throw new Error('Project is not explicitly granted to this harness')
      const previous = project.scripts
      project.scripts = {
        setup,
        run,
        setupLastRun: previous?.setupLastRun,
        setupLastExitCode: previous?.setupLastExitCode,
      }
      if (previous?.setup !== setup) {
        project.scripts.setupLastRun = undefined
        project.scripts.setupLastExitCode = undefined
      }
      return { ...project.scripts }
    })
  }

  async markSetupStarted(idValue: unknown, setupValue: unknown): Promise<ProjectScripts> {
    const id = requireId(idValue, 'project id')
    const setup = requireString(setupValue, 'setup script', { min: 1, max: 64 * 1024 })
    return this.store.update((state) => {
      const project = state.projects.find((item) => item.id === id && item.harness === this.harness)
      if (!project?.scripts || project.scripts.setup !== setup) throw new Error('Project setup script changed before it could start')
      project.scripts.setupLastRun = setup
      project.scripts.setupLastExitCode = undefined
      return { ...project.scripts }
    })
  }

  async finishSetup(idValue: unknown, setupValue: unknown, exitCodeValue: unknown): Promise<ProjectScripts | undefined> {
    const id = requireId(idValue, 'project id')
    const setup = requireString(setupValue, 'setup script', { min: 1, max: 64 * 1024 })
    const exitCode = requireInteger(exitCodeValue, 'setup exit code', -2_147_483_648, 2_147_483_647)
    return this.store.update((state) => {
      const project = state.projects.find((item) => item.id === id && item.harness === this.harness)
      if (!project?.scripts || project.scripts.setup !== setup || project.scripts.setupLastRun !== setup) return undefined
      project.scripts.setupLastExitCode = exitCode
      return { ...project.scripts }
    })
  }

  readTextFile(root: unknown, path: unknown, options?: unknown) {
    return readWorkspaceText(this, root, path, options)
  }

  writeTextFile(root: unknown, path: unknown, text: unknown, expectedRevision: unknown) {
    return writeWorkspaceText(this, root, path, text, expectedRevision)
  }

  createFile(root: unknown, path: unknown, text?: unknown) {
    return createWorkspaceFile(this, root, path, text)
  }

  createDirectory(root: unknown, path: unknown) {
    return createWorkspaceDirectory(this, root, path)
  }

  renamePath(root: unknown, oldPath: unknown, newPath: unknown) {
    return renameWorkspacePath(this, root, oldPath, newPath)
  }

  duplicatePath(root: unknown, path: unknown) {
    return duplicateWorkspacePath(this, root, path)
  }

  deletePath(root: unknown, path: unknown) {
    return deleteWorkspacePath(this, root, path)
  }

  async listFiles(rootValue: unknown): Promise<ProjectFileListing> {
    const root = await this.authorizeReadOnlyCwd(rootValue as string)
    const entries: ProjectFileEntry[] = []
    let skipped = 0
    const maxEntries = 5_000
    const concurrency = 8
    let level = [root]
    while (level.length && entries.length < maxEntries) {
      const next: string[] = []
      // Bound retained directory contents as well as in-flight reads.
      for (let start = 0; start < level.length && entries.length < maxEntries; start += concurrency) {
        const batch = level.slice(start, start + concurrency)
        const results = await mapLimit(batch, concurrency, async (directory) => {
          try {
            return { directory, children: await readdir(directory, { withFileTypes: true }) }
          } catch {
            skipped += 1
            return null
          }
        })
        // mapLimit returns in completion order. Merge in tree order before applying the cap.
        results.sort((a, b) => batch.indexOf(a.directory) - batch.indexOf(b.directory))
        for (const { directory, children } of results) {
          if (entries.length >= maxEntries) break
          children.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || comparePaths(a.name, b.name))
          for (const child of children) {
            if (entries.length >= maxEntries) break
            const folder = child.isDirectory()
            if (child.isSymbolicLink() || (folder ? IGNORED_PROJECT_DIRECTORIES.has(child.name) : !child.isFile())) continue
            const absolute = join(directory, child.name)
            const path = relative(root, absolute)
            entries.push({ path: process.platform === 'win32' ? path.replaceAll('\\', '/') : path, type: folder ? 'directory' : 'file' })
            if (folder) next.push(absolute)
          }
        }
      }
      level = next
    }
    return { entries, skipped }
  }

}
