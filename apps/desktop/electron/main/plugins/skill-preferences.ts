import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import * as S from 'effect/Schema'

const SkillPreferencesFileSchema = S.Struct({
  version: S.Literal(1),
  disabledGlobal: S.Array(S.String),
  disabledByProject: S.Record(S.String, S.Array(S.String)),
})

type SkillPreferencesFile = typeof SkillPreferencesFileSchema.Type

const EMPTY_PREFERENCES: SkillPreferencesFile = {
  version: 1,
  disabledGlobal: [],
  disabledByProject: {},
}

export function normalizeSkillProjectKey(projectPath: string): string {
  const resolved = resolve(projectPath).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function normalizeSkillKey(skillId: string, skillPath?: string): string {
  if (skillPath) {
    const resolved = resolve(skillPath)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return skillId.trim()
}

export class SkillPreferencesStore {
  private cached: SkillPreferencesFile | null = null
  private inFlightLoad: Promise<SkillPreferencesFile> | null = null
  private loadFailed = false
  private writeChain = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async load(): Promise<SkillPreferencesFile> {
    if (this.cached) return this.cached
    if (this.inFlightLoad) return this.inFlightLoad
    this.inFlightLoad = (async () => {
      try {
        const raw = await readFile(this.filePath, 'utf8')
        const parsed: unknown = JSON.parse(raw)
        this.cached = S.decodeUnknownSync(SkillPreferencesFileSchema)(parsed)
        this.loadFailed = false
        return this.cached
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code
        if (code === 'ENOENT') {
          this.cached = { version: 1, disabledGlobal: [], disabledByProject: {} }
          this.loadFailed = false
          return this.cached
        }
        this.loadFailed = true
        console.warn(`Skill preferences unreadable (${this.filePath}); preserving file on disk:`, error)
        return { version: 1, disabledGlobal: [], disabledByProject: {} }
      } finally {
        this.inFlightLoad = null
      }
    })()
    return this.inFlightLoad
  }

  async isEnabled(options: {
    skillId: string
    skillPath?: string
    location: 'user' | 'project' | 'bundled' | 'system'
    projectPath?: string
  }): Promise<boolean> {
    if (options.location === 'bundled' || options.location === 'system') return true
    const prefs = await this.load()
    const key = normalizeSkillKey(options.skillId, options.skillPath)
    const idKey = options.skillId.trim()
    if (options.location === 'project' && options.projectPath) {
      const projectKey = normalizeSkillProjectKey(options.projectPath)
      const disabled = prefs.disabledByProject[projectKey] ?? []
      return !disabled.includes(key) && !disabled.includes(idKey)
    }
    if (prefs.disabledGlobal.includes(key) || prefs.disabledGlobal.includes(idKey)) return false
    if (options.projectPath) {
      const projectKey = normalizeSkillProjectKey(options.projectPath)
      const disabled = prefs.disabledByProject[projectKey] ?? []
      if (disabled.includes(key) || disabled.includes(idKey)) return false
    }
    return true
  }

  async setEnabled(options: {
    skillId: string
    skillPath?: string
    scope: 'user' | 'project'
    projectPath?: string
    enabled: boolean
  }): Promise<void> {
    const run = this.writeChain.then(async () => {
      const current = await this.load()
      if (this.loadFailed) {
        throw new Error('Skill preferences file is unreadable; refusing to overwrite existing preferences.')
      }
      const key = normalizeSkillKey(options.skillId, options.skillPath)
      const idKey = options.skillId.trim()
      let next: SkillPreferencesFile
      if (options.scope === 'project' && options.projectPath) {
        const projectKey = normalizeSkillProjectKey(options.projectPath)
        const existing = current.disabledByProject[projectKey] ?? []
        const filtered = existing.filter((entry) => entry !== key && entry !== idKey)
        const updated = options.enabled ? filtered : [...filtered, key]
        const nextByProject = { ...current.disabledByProject }
        if (updated.length > 0) nextByProject[projectKey] = updated
        else delete nextByProject[projectKey]
        next = {
          version: 1,
          disabledGlobal: [...current.disabledGlobal],
          disabledByProject: nextByProject,
        }
      } else {
        const filtered = current.disabledGlobal.filter((entry) => entry !== key && entry !== idKey)
        next = {
          version: 1,
          disabledGlobal: options.enabled ? filtered : [...filtered, key],
          disabledByProject: { ...current.disabledByProject },
        }
      }
      await mkdir(dirname(this.filePath), { recursive: true })
      const tempPath = `${this.filePath}.tmp.${process.pid}.${Date.now()}`
      const encoded = S.encodeSync(SkillPreferencesFileSchema)(next)
      await writeFile(tempPath, `${JSON.stringify(encoded, null, 2)}\n`, 'utf8')
      await rename(tempPath, this.filePath)
      this.cached = next
    })
    this.writeChain = run.then(() => undefined, () => undefined)
    await run
  }
}

export const EMPTY_SKILL_PREFERENCES = EMPTY_PREFERENCES
