import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import {
  cleanWidgetSlug,
  MAX_WIDGET_DESCRIPTION_CHARS,
  MAX_WIDGET_HTML_BYTES,
  MAX_WIDGET_STATE_BYTES,
  MAX_WIDGET_TITLE_CHARS,
  MAX_WIDGETS_PER_SCOPE,
  sanitizeWidgetManifest,
  serializeWidgetStateJson,
  slugifyWidgetTitle,
  type SaveWidgetInput,
  type WidgetBundle,
  type WidgetListing,
  type WidgetManifest,
  type WidgetRecord,
  type WidgetScope,
} from 'apex-core/widgets'

const MANIFEST_FILE = 'widget.json'
const HTML_FILE = 'index.html'
const STATE_FILE = 'state.json'
const MAX_MANIFEST_BYTES = 64 * 1024
export const MAX_WIDGET_SCAN_ENTRIES = 256

function revisionOf(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function realish(target: string): string {
  const abs = resolve(target)
  try {
    return realpathSync(abs)
  } catch {
    const parent = dirname(abs)
    if (parent === abs) return abs
    return join(realish(parent), basename(abs))
  }
}

function isInside(base: string, candidate: string): boolean {
  const rel = relative(base, candidate)
  if (!rel) return false
  return !rel.startsWith('..') && !rel.startsWith(sep) && !/^[a-zA-Z]:/.test(rel)
}

function isSameOrInside(base: string, candidate: string): boolean {
  return base === candidate || isInside(base, candidate)
}

/** Verifies every existing segment from `base` down to `target` is a real non-symlink inside `base`. */
function assertNoSymlinkSegments(base: string, target: string): void {
  const realBase = realpathSync(base)
  const abs = resolve(target)
  if (!isSameOrInside(realBase, abs)) throw new Error('Target lies outside confined widgets directory')
  const relParts = relative(realBase, abs).split(sep).filter(Boolean)
  let cur = realBase
  for (const part of relParts) {
    cur = join(cur, part)
    if (!existsSync(cur)) break
    const st = lstatSync(cur)
    if (st.isSymbolicLink()) throw new Error('Symlink segment is not allowed inside widgets directory')
    const realCur = realpathSync(cur)
    if (!isInside(realBase, realCur)) throw new Error('Resolved path escapes confined widgets directory')
  }
}

function readBoundedFileInDir(dir: string, relFile: string, maxBytes: number): { bytes: Buffer; mtimeMs: number } {
  const canonicalDir = realpathSync(dir)
  const target = resolve(canonicalDir, relFile)
  if (!isInside(canonicalDir, target)) throw new Error('Target lies outside widget directory')
  assertNoSymlinkSegments(canonicalDir, target)
  const st = lstatSync(target)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`"${relFile}" is not a regular file`)
  if (st.size > maxBytes) throw new Error(`"${relFile}" exceeds ${maxBytes} byte limit`)
  const real = realpathSync(target)
  if (!isInside(canonicalDir, real)) throw new Error('Resolved file escapes widget directory')
  return { bytes: readFileSync(real), mtimeMs: st.mtimeMs }
}

function ensureDirConfined(confinedDir: string, dir: string): string {
  const realBase = realpathSync(confinedDir)
  const abs = resolve(dir)
  if (!isSameOrInside(realBase, abs)) throw new Error('Target directory lies outside confined widgets directory')
  const relParts = relative(realBase, abs).split(sep).filter(Boolean)
  let cur = realBase
  for (const part of relParts) {
    cur = join(cur, part)
    if (existsSync(cur)) {
      const st = lstatSync(cur)
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Symlink or non-directory encountered in widgets path')
      const real = realpathSync(cur)
      if (!isInside(realBase, real)) throw new Error('Directory escapes confined widgets root')
    } else {
      mkdirSync(cur, { mode: 0o755 })
    }
  }
  return realpathSync(cur)
}

function safeWriteBytes(confinedDir: string, target: string, bytes: Buffer): void {
  const realBase = realpathSync(confinedDir)
  const abs = resolve(target)
  if (!isInside(realBase, abs)) throw new Error('Target file lies outside widget directory')
  assertNoSymlinkSegments(realBase, dirname(abs))
  const realParent = ensureDirConfined(realBase, dirname(abs))
  const safeTarget = join(realParent, basename(abs))
  if (existsSync(safeTarget)) {
    const lstat = lstatSync(safeTarget)
    if (lstat.isSymbolicLink() || !lstat.isFile()) throw new Error('Refusing to overwrite symlink or non-file')
  }
  const tmp = `${safeTarget}.apex-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
  try {
    writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
    renameSync(tmp, safeTarget)
  } catch (error) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // Ignore temp file cleanup errors
    }
    throw error
  }
}

export interface WidgetsRootResolution {
  anchor: string
  root: string
  scope: WidgetScope
}

export type WidgetsStoreChangeEvent =
  | {
      kind: 'widget'
      cwd?: string
      slug?: string
      reason: 'widget-created' | 'widget-updated' | 'widget-deleted' | 'fs-changed'
    }
  | {
      kind: 'state'
      cwd?: string
      slug: string
      reason: 'state-updated' | 'state-cleared'
      source: 'self' | 'external'
      stateRevision: string
    }

export interface WriteWidgetStateOptions {
  source?: 'self' | 'external'
  silent?: boolean
}

interface WatchedWidgetRevision {
  revision: string
  stateRevision: string
}

export class WidgetsStoreService {
  private readonly globalRoot: string
  private readonly watchers = new Map<
    string,
    {
      watcher: FSWatcher
      timer: NodeJS.Timeout | null
      snapshot: Map<string, WatchedWidgetRevision>
    }
  >()
  private readonly listeners = new Set<(event: WidgetsStoreChangeEvent) => void>()

  constructor(options?: { globalRoot?: string }) {
    this.globalRoot = resolve(options?.globalRoot ?? join(homedir(), '.apex', 'widgets'))
  }

  onWidgetsChanged(listener: (event: WidgetsStoreChangeEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emitChanged(event: WidgetsStoreChangeEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Ignore listener errors
      }
    }
  }

  resolveRoot(cwd?: string): WidgetsRootResolution {
    if (cwd && typeof cwd === 'string' && cwd.trim()) {
      const abs = resolve(cwd.trim())
      if (!existsSync(abs) || !statSync(abs).isDirectory()) {
        throw new Error('Project directory is unavailable for Widgets')
      }
      const canonicalProject = realpathSync(abs)
      const apexDir = join(canonicalProject, '.apex')
      const widgetsDir = join(apexDir, 'widgets')
      if (existsSync(apexDir)) {
        const ast = lstatSync(apexDir)
        if (ast.isSymbolicLink() || !ast.isDirectory()) {
          throw new Error('Project .apex directory cannot be a symlink')
        }
        if (!isInside(canonicalProject, realpathSync(apexDir))) {
          throw new Error('Project .apex directory escapes project root')
        }
      }
      if (existsSync(widgetsDir)) {
        const wst = lstatSync(widgetsDir)
        if (wst.isSymbolicLink() || !wst.isDirectory()) {
          throw new Error('Project .apex/widgets directory cannot be a symlink')
        }
        if (!isInside(canonicalProject, realpathSync(widgetsDir))) {
          throw new Error('Project .apex/widgets directory escapes project root')
        }
      }
      return { anchor: canonicalProject, root: widgetsDir, scope: 'project' }
    }
    if (existsSync(this.globalRoot)) {
      const gst = lstatSync(this.globalRoot)
      if (gst.isSymbolicLink() || !gst.isDirectory()) {
        throw new Error('Global widgets root cannot be a symlink')
      }
    }
    return { anchor: dirname(this.globalRoot), root: this.globalRoot, scope: 'global' }
  }

  private ensureRootExists(cwd?: string): WidgetsRootResolution {
    const res = this.resolveRoot(cwd)
    if (res.scope === 'project') {
      ensureDirConfined(res.anchor, res.root)
    } else {
      mkdirSync(res.root, { recursive: true })
      const gst = lstatSync(res.root)
      if (gst.isSymbolicLink() || !gst.isDirectory()) {
        throw new Error('Global widgets root cannot be a symlink')
      }
    }
    return { ...res, root: realpathSync(res.root) }
  }

  authorizeGlobalPath(target: string): string {
    if (!existsSync(this.globalRoot)) throw new Error('Global widgets root does not exist')
    const base = realpathSync(this.globalRoot)
    const real = realish(target)
    if (!isSameOrInside(base, real)) throw new Error('Path is outside global widgets root')
    return real
  }

  private resolveWidgetDir(cwd: string | undefined, slug: string): { dir: string; root: string; scope: WidgetScope; slug: string } | undefined {
    const clean = cleanWidgetSlug(slug)
    if (!clean) return undefined
    const { root, scope } = this.resolveRoot(cwd)
    if (!existsSync(root)) return undefined
    const realBase = realpathSync(root)
    const candidate = join(realBase, clean)
    try {
      const st = lstatSync(candidate)
      if (!st.isDirectory() || st.isSymbolicLink()) return undefined
    } catch {
      return undefined
    }
    const real = realpathSync(candidate)
    if (!isInside(realBase, real)) return undefined
    return { dir: real, root: realBase, scope, slug: clean }
  }

  private resolveValidWidgetDir(cwd: string | undefined, slug: string): { dir: string; root: string; scope: WidgetScope; slug: string } | undefined {
    const resolved = this.resolveWidgetDir(cwd, slug)
    if (!resolved) return undefined
    if (!this.hasRegularFile(resolved.dir, HTML_FILE)) return undefined
    return resolved
  }

  private readManifest(dir: string, slug: string): WidgetManifest {
    const manifestPath = join(dir, MANIFEST_FILE)
    if (existsSync(manifestPath)) {
      try {
        const { bytes } = readBoundedFileInDir(dir, MANIFEST_FILE, MAX_MANIFEST_BYTES)
        const raw = JSON.parse(bytes.toString('utf8')) as unknown
        return sanitizeWidgetManifest(raw, slug)
      } catch {
        // Fall back to sanitized defaults without clobbering corrupt manifest on read
      }
    }
    return sanitizeWidgetManifest(null, slug)
  }

  private hasRegularFile(dir: string, filename: string): boolean {
    const target = resolve(dir, filename)
    if (!isInside(dir, target)) return false
    try {
      assertNoSymlinkSegments(dir, target)
      const st = lstatSync(target)
      return st.isFile() && !st.isSymbolicLink() && isInside(dir, realpathSync(target))
    } catch {
      return false
    }
  }

  private readWidgetRecord(dir: string, slug: string, scope: WidgetScope): WidgetRecord | null {
    if (!this.hasRegularFile(dir, HTML_FILE)) return null
    const manifest = this.readManifest(dir, slug)
    return {
      slug,
      title: manifest.title,
      ...(manifest.description ? { description: manifest.description } : {}),
      path: dir,
      scope,
      createdAt: manifest.createdAt,
      updatedAt: manifest.updatedAt,
      hasState: this.hasRegularFile(dir, STATE_FILE),
    }
  }

  private computeBundleRevision(htmlBytes: Buffer, manifest: Pick<WidgetManifest, 'title' | 'description'>): string {
    return revisionOf(
      Buffer.concat([
        htmlBytes,
        Buffer.from('\0', 'utf8'),
        Buffer.from(JSON.stringify({ title: manifest.title, description: manifest.description ?? null }), 'utf8'),
      ]),
    )
  }

  private readStateWithRevision(dir: string): { state: unknown; stateRevision: string } {
    if (!this.hasRegularFile(dir, STATE_FILE)) return { state: null, stateRevision: '' }
    try {
      const { bytes } = readBoundedFileInDir(dir, STATE_FILE, MAX_WIDGET_STATE_BYTES)
      return {
        state: JSON.parse(bytes.toString('utf8')) as unknown,
        stateRevision: revisionOf(bytes),
      }
    } catch {
      return { state: null, stateRevision: '' }
    }
  }

  private snapshotRoot(realRoot: string): Map<string, WatchedWidgetRevision> {
    const snapshot = new Map<string, WatchedWidgetRevision>()
    if (!existsSync(realRoot)) return snapshot
    try {
      const dir = opendirSync(realRoot)
      try {
        let inspected = 0
        while (inspected < MAX_WIDGET_SCAN_ENTRIES) {
          const entry = dir.readSync()
          if (!entry) break
          inspected += 1
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue
          const slug = cleanWidgetSlug(entry.name)
          if (!slug) continue
          const candidate = join(realRoot, slug)
          try {
            const st = lstatSync(candidate)
            if (!st.isDirectory() || st.isSymbolicLink()) continue
            const realDir = realpathSync(candidate)
            if (!isInside(realRoot, realDir)) continue
            if (!this.hasRegularFile(realDir, HTML_FILE)) continue
            const { bytes: htmlBytes } = readBoundedFileInDir(realDir, HTML_FILE, MAX_WIDGET_HTML_BYTES)
            const manifest = this.readManifest(realDir, slug)
            const { stateRevision } = this.readStateWithRevision(realDir)
            snapshot.set(slug, {
              revision: this.computeBundleRevision(htmlBytes, manifest),
              stateRevision,
            })
            if (snapshot.size >= MAX_WIDGETS_PER_SCOPE) break
          } catch {
            // Skip unreadable entry
          }
        }
      } finally {
        dir.closeSync()
      }
    } catch {
      // Ignore directory read errors
    }
    return snapshot
  }

  private syncWatcherSnapshot(realRoot: string, slug: string, next: WatchedWidgetRevision | null): void {
    const watched = this.watchers.get(realRoot)
    if (!watched) return
    if (next === null) watched.snapshot.delete(slug)
    else watched.snapshot.set(slug, next)
  }

  listWidgets(cwd?: string): WidgetListing {
    const { root, scope } = this.resolveRoot(cwd)
    if (!existsSync(root)) return { root, scope, widgets: [] }
    const realRoot = realpathSync(root)
    const widgets: WidgetRecord[] = []
    try {
      const dir = opendirSync(realRoot)
      try {
        let inspected = 0
        while (inspected < MAX_WIDGET_SCAN_ENTRIES) {
          const entry = dir.readSync()
          if (!entry) break
          inspected += 1
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue
          const slug = cleanWidgetSlug(entry.name)
          if (!slug) continue
          const candidate = join(realRoot, slug)
          try {
            const st = lstatSync(candidate)
            if (!st.isDirectory() || st.isSymbolicLink()) continue
            const realDir = realpathSync(candidate)
            if (!isInside(realRoot, realDir)) continue
            const record = this.readWidgetRecord(realDir, slug, scope)
            if (record) widgets.push(record)
          } catch {
            // Skip unreadable widget entry
          }
        }
      } finally {
        dir.closeSync()
      }
    } catch {
      // ignore directory read errors
    }
    widgets.sort((a, b) => b.updatedAt - a.updatedAt)
    return { root, scope, widgets: widgets.slice(0, MAX_WIDGETS_PER_SCOPE) }
  }

  readState(cwd: string | undefined, slug: string): unknown {
    const resolved = this.resolveValidWidgetDir(cwd, slug)
    if (!resolved) return null
    return this.readStateWithRevision(resolved.dir).state
  }

  readWidget(cwd: string | undefined, slug: string): WidgetBundle | null {
    const resolved = this.resolveValidWidgetDir(cwd, slug)
    if (!resolved) return null
    const record = this.readWidgetRecord(resolved.dir, resolved.slug, resolved.scope)
    if (!record) return null
    const { bytes, mtimeMs } = readBoundedFileInDir(resolved.dir, HTML_FILE, MAX_WIDGET_HTML_BYTES)
    const html = bytes.toString('utf8')
    const { state, stateRevision } = record.hasState
      ? this.readStateWithRevision(resolved.dir)
      : { state: null, stateRevision: '' }
    return {
      widget: record,
      html,
      state,
      mtimeMs,
      revision: this.computeBundleRevision(bytes, record),
      stateRevision,
    }
  }

  private uniqueSlug(root: string, preferred: string): string {
    const base = cleanWidgetSlug(preferred) ?? slugifyWidgetTitle(preferred)
    if (!existsSync(join(root, base))) return base
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base}-${i}`
      if (!existsSync(join(root, candidate))) return candidate
    }
    return `${base}-${Date.now().toString(36)}`
  }

  saveWidget(cwd: string | undefined, input: SaveWidgetInput): WidgetBundle {
    if (typeof input.html !== 'string') throw new TypeError('Widget HTML must be a string')
    const htmlBytes = Buffer.from(input.html, 'utf8')
    if (htmlBytes.length > MAX_WIDGET_HTML_BYTES) {
      throw new TypeError(`Widget HTML exceeds ${MAX_WIDGET_HTML_BYTES} byte limit`)
    }
    const { root, scope } = this.ensureRootExists(cwd)
    let slug: string
    if (input.slug !== undefined && input.slug.trim()) {
      const clean = cleanWidgetSlug(input.slug)
      if (!clean) throw new TypeError(`Invalid widget slug: "${input.slug}"`)
      slug = clean
    } else {
      slug = this.uniqueSlug(root, slugifyWidgetTitle(input.title?.trim() || 'Untitled Widget'))
    }

    const existingValid = this.resolveValidWidgetDir(cwd, slug)
    const isNew = !existingValid
    if (isNew) {
      const currentCount = this.listWidgets(cwd).widgets.length
      if (currentCount >= MAX_WIDGETS_PER_SCOPE) {
        throw new Error(`Widget limit reached (max ${MAX_WIDGETS_PER_SCOPE} widgets per scope)`)
      }
    }

    const dir = existingValid ? existingValid.dir : ensureDirConfined(root, join(root, slug))
    const prevManifest = existingValid ? this.readManifest(dir, slug) : undefined
    const now = Date.now()
    const title = (input.title?.trim() || prevManifest?.title || slug).slice(0, MAX_WIDGET_TITLE_CHARS)
    const description = input.description !== undefined
      ? (input.description.trim().slice(0, MAX_WIDGET_DESCRIPTION_CHARS) || undefined)
      : prevManifest?.description

    const manifest: WidgetManifest = {
      title,
      ...(description ? { description } : {}),
      createdAt: prevManifest?.createdAt ?? now,
      updatedAt: now,
    }

    safeWriteBytes(dir, join(dir, HTML_FILE), htmlBytes)
    safeWriteBytes(dir, join(dir, MANIFEST_FILE), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'))

    const bundle = this.readWidget(cwd, slug)
    if (!bundle) throw new Error(`Widget "${slug}" could not be read after save`)
    this.syncWatcherSnapshot(root, slug, {
      revision: bundle.revision,
      stateRevision: bundle.stateRevision ?? '',
    })
    this.emitChanged({
      kind: 'widget',
      ...(cwd ? { cwd } : {}),
      slug,
      reason: isNew ? 'widget-created' : 'widget-updated',
    })
    return { ...bundle, widget: { ...bundle.widget, scope } }
  }

  deleteWidget(cwd: string | undefined, slug: string): boolean {
    const clean = cleanWidgetSlug(slug)
    if (!clean) return false
    const resolved = this.resolveValidWidgetDir(cwd, clean)
    if (!resolved) return false
    const entry = join(resolved.root, clean)
    const st = lstatSync(entry)
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Refusing to delete symlinked widget')
    rmSync(entry, { recursive: true, force: true })
    this.syncWatcherSnapshot(resolved.root, clean, null)
    this.emitChanged({
      kind: 'widget',
      ...(cwd ? { cwd } : {}),
      slug: clean,
      reason: 'widget-deleted',
    })
    return true
  }

  writeState(
    cwd: string | undefined,
    slug: string,
    state: unknown,
    options?: WriteWidgetStateOptions,
  ): { bytes: number; updatedAt: number; stateRevision: string } {
    const resolved = this.resolveValidWidgetDir(cwd, slug)
    if (!resolved) throw new Error(`Widget "${slug}" not found`)
    const now = Date.now()
    const statePath = join(resolved.dir, STATE_FILE)
    const source = options?.source ?? 'external'

    if (state === null || state === undefined) {
      if (existsSync(statePath)) {
        assertNoSymlinkSegments(resolved.dir, statePath)
        const st = lstatSync(statePath)
        if (st.isSymbolicLink() || !st.isFile()) throw new Error('Refusing to remove symlinked state file')
        unlinkSync(statePath)
      }
      const watched = this.watchers.get(resolved.root)
      const prev = watched?.snapshot.get(resolved.slug)
      if (watched && prev) {
        watched.snapshot.set(resolved.slug, { ...prev, stateRevision: '' })
      }
      if (!options?.silent) {
        this.emitChanged({
          kind: 'state',
          ...(cwd ? { cwd } : {}),
          slug: resolved.slug,
          reason: 'state-cleared',
          source,
          stateRevision: '',
        })
      }
      return { bytes: 0, updatedAt: now, stateRevision: '' }
    }

    const { json, bytes } = serializeWidgetStateJson(state)
    const stateBytes = Buffer.from(json, 'utf8')
    const stateRevision = revisionOf(stateBytes)
    safeWriteBytes(resolved.dir, statePath, stateBytes)
    const watched = this.watchers.get(resolved.root)
    const prev = watched?.snapshot.get(resolved.slug)
    if (watched && prev) {
      watched.snapshot.set(resolved.slug, { ...prev, stateRevision })
    }
    if (!options?.silent) {
      this.emitChanged({
        kind: 'state',
        ...(cwd ? { cwd } : {}),
        slug: resolved.slug,
        reason: 'state-updated',
        source,
        stateRevision,
      })
    }
    return { bytes, updatedAt: now, stateRevision }
  }

  private reconcileWatchedRoot(realRoot: string, cwd: string | undefined): void {
    const entry = this.watchers.get(realRoot)
    if (!entry) return
    const prev = entry.snapshot
    const next = this.snapshotRoot(realRoot)
    entry.snapshot = next

    const structuralSlugs: string[] = []
    const externalStateChanges: Array<{ slug: string; stateRevision: string }> = []

    for (const [slug, prevRev] of prev) {
      const nextRev = next.get(slug)
      if (!nextRev || nextRev.revision !== prevRev.revision) {
        structuralSlugs.push(slug)
      } else if (nextRev.stateRevision !== prevRev.stateRevision) {
        externalStateChanges.push({ slug, stateRevision: nextRev.stateRevision })
      }
    }
    for (const slug of next.keys()) {
      if (!prev.has(slug)) {
        structuralSlugs.push(slug)
      }
    }

    if (structuralSlugs.length > 0) {
      this.emitChanged({
        kind: 'widget',
        ...(cwd ? { cwd } : {}),
        ...(structuralSlugs.length === 1 ? { slug: structuralSlugs[0] } : {}),
        reason: 'fs-changed',
      })
      return
    }

    for (const change of externalStateChanges) {
      this.emitChanged({
        kind: 'state',
        ...(cwd ? { cwd } : {}),
        slug: change.slug,
        reason: change.stateRevision ? 'state-updated' : 'state-cleared',
        source: 'external',
        stateRevision: change.stateRevision,
      })
    }
  }

  watchScope(cwd: string | undefined, active: boolean): void {
    const { root } = this.resolveRoot(cwd)
    const key = existsSync(root) ? realpathSync(root) : root
    if (!active) {
      const existing = this.watchers.get(key) ?? this.watchers.get(root)
      if (existing) {
        if (existing.timer) clearTimeout(existing.timer)
        try { existing.watcher.close() } catch { /* ignore */ }
        this.watchers.delete(key)
        this.watchers.delete(root)
      }
      return
    }
    if (this.watchers.has(key)) return
    if (!existsSync(key)) return
    try {
      const initialSnapshot = this.snapshotRoot(key)
      const watcher = watch(key, { recursive: process.platform === 'darwin' || process.platform === 'win32' }, (_eventType, filename) => {
        if (typeof filename === 'string' && filename.includes('.apex-')) return
        const entry = this.watchers.get(key)
        if (!entry) return
        if (entry.timer) clearTimeout(entry.timer)
        entry.timer = setTimeout(() => {
          entry.timer = null
          this.reconcileWatchedRoot(key, cwd)
        }, 150)
      })
      watcher.on('error', () => {
        this.watchScope(cwd, false)
      })
      this.watchers.set(key, { watcher, timer: null, snapshot: initialSnapshot })
    } catch {
      // Watching is best-effort
    }
  }

  dispose(): void {
    for (const [, entry] of this.watchers) {
      if (entry.timer) clearTimeout(entry.timer)
      try { entry.watcher.close() } catch { /* ignore */ }
    }
    this.watchers.clear()
    this.listeners.clear()
  }
}
