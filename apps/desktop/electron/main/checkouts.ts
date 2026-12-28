import { resolve } from 'node:path'
import type { AppSettings, CheckoutAction, CheckoutCatalog, CheckoutChangeResult, CheckoutStrategy, ProjectRecord } from '../../src/types/api'
import { createAndSwitchGitBranch, createGitWorktree, isNotARepositoryFailure, listGitWorktrees, listLocalGitBranches, resolveGitRepositoryRoot, switchGitBranch, validateGitBranch } from './git'
import type { ProjectService } from './projects'
import type { WorktreeProvenance } from './worktree-provenance'
import { RepositoryUseError, type RepositoryUseGate } from './repository-use-gate'
import * as S from 'effect/Schema'
import { requireId } from 'apex-core/validation'
import { readApexConfig } from './apex-config'
import { copyWorktreeIncludes } from './worktree-include'
import { collectWorktreeSetupCommands } from './project-scripts'

const branch = S.Trim.check(S.isMinLength(1), S.isMaxLength(255), S.makeFilter(value => !value.includes('\0')))
const parseAction = S.decodeUnknownSync(S.Union([
  S.Struct({ strategy: S.Literal('worktree'), operation: S.Literal('open'),
    path: S.String.check(S.isMinLength(1), S.isMaxLength(4096), S.makeFilter(value => !value.includes('\0'))) }),
  S.Struct({ strategy: S.Literal('worktree'), operation: S.Literal('create'), branch }),
  S.Struct({ strategy: S.Literal('branch'), operation: S.Literals(['create', 'switch']), branch }),
]), { onExcessProperty: 'error' })

function strategyRefusal(strategy: CheckoutStrategy): CheckoutChangeResult {
  return { kind: 'refused', code: 'strategy-changed', message: `Checkout style changed to ${strategy === 'worktree' ? 'worktrees' : 'branches'}. Reopen the checkout menu and try again.` }
}

export class CheckoutService {
  constructor(
    private readonly strategy: () => AppSettings['checkoutStrategy'],
    private readonly projects: ProjectService,
    private readonly useGate: RepositoryUseGate,
    private readonly provenance?: WorktreeProvenance,
  ) {}

  async list(projectIdValue: unknown): Promise<CheckoutCatalog> {
    const project = await this.projects.resolveCheckoutProject(requireId(projectIdValue, 'project id'))
    const strategy = project.apexConfig?.defaultCheckoutStrategy ?? this.strategy()
    if (strategy === 'branch') {
      const checkouts = await listLocalGitBranches(project.primaryFolder)
      return { strategy, activeName: checkouts.find((branch) => branch.current)?.name ?? '', checkouts }
    }
    try {
      return { strategy, activePath: project.primaryFolder, checkouts: await listGitWorktrees(project.primaryFolder) }
    } catch (error) {
      if (isNotARepositoryFailure(error)) return { strategy, activePath: project.primaryFolder, checkouts: [] }
      throw error
    }
  }

  async execute(projectIdValue: unknown, actionValue: unknown): Promise<CheckoutChangeResult> {
    const projectId = requireId(projectIdValue, 'project id')
    const action = parseAction(actionValue)
    const project = await this.projects.resolveCheckoutProject(projectId)
    const strategy = project.apexConfig?.defaultCheckoutStrategy ?? this.strategy()
    if (action.strategy !== strategy) return strategyRefusal(strategy)
    if (action.strategy === 'worktree') return this.executeWorktree(project, action)
    try {
      const repositoryRoot = await resolveGitRepositoryRoot(project.primaryFolder)
      return await this.useGate.runBranchCheckout(repositoryRoot, async () => this.executeBranch(project, action))
    } catch (error) {
      if (error instanceof RepositoryUseError) return { kind: 'refused', code: 'active-work', message: error.message }
      throw error
    }
  }

  private async executeWorktree(
    project: ProjectRecord,
    action: Extract<CheckoutAction, { strategy: 'worktree' }>,
  ): Promise<CheckoutChangeResult> {
    const worktrees = await listGitWorktrees(project.primaryFolder)
    if (action.operation === 'open') {
      const path = resolve(action.path)
      const linked = worktrees.find((worktree) => resolve(worktree.path) === path)
      if (!linked) return { kind: 'refused', code: 'checkout-not-found', message: 'That worktree is no longer linked to this repository.' }
      if (resolve(project.primaryFolder) === path) {
        return { kind: 'unchanged', project, checkout: { strategy: 'worktree', path } }
      }
      const next = await this.projects.adoptCheckoutWorktree(project.id, project.primaryFolder, path)
      return { kind: 'applied', project: next, checkout: { strategy: 'worktree', path } }
    }
    const branch = await validateGitBranch(project.primaryFolder, action.branch)
    const targetPath = await this.projects.chooseCheckoutWorktreePath(project.primaryFolder, branch, worktrees)
    if (!targetPath) return { kind: 'cancelled' }
    await createGitWorktree(project.primaryFolder, targetPath, branch)
    const next = await this.projects.adoptCheckoutWorktree(project.id, project.primaryFolder, targetPath)
    try { this.provenance?.recordCreated(targetPath) }
    catch (error) { throw new Error(`Worktree was created and registered at ${targetPath}, but its provenance could not be saved: ${error instanceof Error ? error.message : String(error)}`) }
    const config = await readApexConfig(project.primaryFolder)
    const { copied, skipped } = await copyWorktreeIncludes(project.primaryFolder, targetPath, config.worktree?.include)
    return {
      kind: 'applied', project: next, checkout: { strategy: 'worktree', path: targetPath },
      worktreeSetup: { copiedFiles: copied, skippedFiles: skipped, setupCommands: collectWorktreeSetupCommands(config) },
    }
  }

  private async executeBranch(
    project: ProjectRecord,
    action: Extract<CheckoutAction, { strategy: 'branch' }>,
  ): Promise<CheckoutChangeResult> {
    const branch = await validateGitBranch(project.primaryFolder, action.branch)
    const outcome = action.operation === 'create'
      ? await createAndSwitchGitBranch(project.primaryFolder, branch)
      : await switchGitBranch(project.primaryFolder, branch)
    if (outcome.kind === 'not-found') {
      return { kind: 'refused', code: 'checkout-not-found', message: 'That local branch no longer exists.' }
    }
    if (outcome.kind === 'already-exists') {
      return { kind: 'refused', code: 'checkout-already-exists', message: 'That local branch already exists.' }
    }
    if (outcome.kind === 'dirty') {
      const detail = outcome.changedPaths.length ? ` ${outcome.changedPaths.length} changed path${outcome.changedPaths.length === 1 ? '' : 's'} must be resolved first.` : ''
      return { kind: 'refused', code: 'dirty-worktree', message: `Branch checkout requires a clean project. Apex did not modify your files.${detail}` }
    }
    if (outcome.kind === 'unchanged') return { kind: 'unchanged', project, checkout: { strategy: 'branch', branch } }
    return { kind: 'applied', project: await this.projects.refreshCheckoutProject(project.id), checkout: { strategy: 'branch', branch } }
  }
}
