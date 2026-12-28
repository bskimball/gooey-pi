import { isProjectPreviewUrl } from 'apex-core/project-preview'
import type { DiscoveredProjectScript, ProjectRecord, ProjectScripts } from '@/types/api'

export class ProjectScriptBusyError extends Error {
  constructor() {
    super('Another project script is already starting or running.')
    this.name = 'ProjectScriptBusyError'
  }
}

export function activeProjectScriptKind<T extends string>(run: { projectId: string; kind: T } | undefined, projectId?: string): T | undefined {
  return run && run.projectId === projectId ? run.kind : undefined
}

export function setupNeedsRun(scripts?: ProjectScripts): boolean {
  if (!scripts?.setup.trim()) return false
  return scripts.setupLastRun !== scripts.setup
}

export type RunnableScript = DiscoveredProjectScript & { hookCommands?: string[] }

export function scriptTarget({ name, command, previewUrl, autoOpenPreview, hookCommands }: RunnableScript) {
  return { command, label: name, previewUrl, autoOpenPreview, hookCommands }
}

export function autoPreview(target: { previewUrl?: string; autoOpenPreview?: boolean }) {
  return target.autoOpenPreview === true && target.previewUrl && isProjectPreviewUrl(target.previewUrl) ? target.previewUrl : undefined
}

export function availableProjectScripts(project: Pick<ProjectRecord, 'discoveredScripts' | 'scripts' | 'apexConfig' | 'inferred' | 'readOnly'>): RunnableScript[] {
  const scripts: RunnableScript[] = [...project.discoveredScripts ?? []]
  const legacyRun = project.scripts?.run.trim()
  if (legacyRun && !scripts.some((script) => script.command.trim() === legacyRun)) {
    scripts.unshift({ name: scripts.some(script => script.name === 'run') ? 'Saved run' : 'run', command: legacyRun })
  }
  if (project.apexConfig && !project.readOnly && !project.inferred) {
    const addHook = (name: string, commands: string[]) => {
      if (!commands.length) return
      while (scripts.some(script => script.name === name)) name += ' (hook)'
      scripts.push({ name, command: commands.join('\n'), hookCommands: commands })
    }
    addHook('Worktree setup', project.apexConfig.worktreeSetupCommands)
    addHook('Worktree teardown', project.apexConfig.worktreeTeardownCommands)
  }
  return scripts
}

export function resolveSelectedProjectScript(
  scripts: readonly DiscoveredProjectScript[],
  preferredName?: string | null,
): DiscoveredProjectScript | undefined {
  if (scripts.length === 0) return undefined
  if (preferredName) {
    const matched = scripts.find((script) => script.name === preferredName)
    if (matched) return matched
  }
  return scripts[0]
}
