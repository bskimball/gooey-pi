import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
  type Stats,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import {
  blankDesignBoard,
  decodeDesignBoard,
  encodeDesignBoard,
  isDesignBoardFile,
  MAX_BOARD_BYTES,
  type DesignBoardBundle,
  blankDesignHtml,
  cleanDesignFile,
  cleanWorkspaceSlug,
  collectRelativeAssets,
  DESIGN_PRESETS,
  designFrameKind,
  extractArtboardMeta,
  extractCssUrls,
  hasDiagnosticIssues,
  inlineStandaloneHtml,
  inspectDesignHtml,
  isDesignHtmlFile,
  isDesignImageFile,
  nextFramePosition,
  resolveRelativeAsset,
  sanitizeWorkspaceManifest,
  slugifyWorkspaceName,
  type DesignAssetPayload,
  type DesignBundle,
  type DesignFrameDiagnostics,
  type DesignFrameLayout,
  type DesignPreset,
  type DesignWorkspaceInfo,
  type DesignWorkspaceManifest,
} from 'apex-core/design'

const MANIFEST_FILE = 'workspace.json'
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024
const MAX_META_PREFIX_BYTES = 16 * 1024
const MAX_IMAGE_HEADER_BYTES = 64 * 1024
const MAX_HTML_BYTES = 16 * 1024 * 1024
const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024
const MAX_IMPORT_FOLDER_FILES = 500
const MAX_IMPORT_FOLDER_BYTES = 100 * 1024 * 1024
const MAX_BUNDLE_ASSETS = 80
const MAX_BUNDLE_TOTAL_BYTES = 48 * 1024 * 1024
const SKIP_FOLDER_ENTRIES = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.apex', '.pine'])

const ASSET_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
}

export class DesignConflictError extends Error {
  readonly code = 'DESIGN_CONFLICT'
  constructor(message: string) {
    super(message)
    this.name = 'DesignConflictError'
  }
}

export function revisionOf(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function mimeForPath(filePath: string): string {
  return ASSET_MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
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
  if (!isSameOrInside(realBase, abs)) throw new Error('Target lies outside confined directory')
  const relParts = relative(realBase, abs).split(sep).filter(Boolean)
  let cur = realBase
  for (const part of relParts) {
    cur = join(cur, part)
    if (!existsSync(cur)) break
    const st = lstatSync(cur)
    if (st.isSymbolicLink()) throw new Error('Symlink segment is not allowed inside designs directory')
    const realCur = realpathSync(cur)
    if (!isInside(realBase, realCur)) throw new Error('Resolved path escapes confined directory')
  }
}

/** Resolves an existing regular non-symlink file strictly inside `dir`, verifying size <= `maxBytes`. */
function readBoundedFileInDir(dir: string, relFile: string, maxBytes: number): { bytes: Buffer; mtimeMs: number } {
  const canonicalDir = realpathSync(dir)
  const target = resolve(canonicalDir, relFile)
  if (!isInside(canonicalDir, target)) throw new Error('Target lies outside workspace')
  assertNoSymlinkSegments(canonicalDir, target)
  const st = lstatSync(target)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`"${relFile}" is not a regular file`)
  if (st.size > maxBytes) throw new Error(`"${relFile}" exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`)
  const real = realpathSync(target)
  if (!isInside(canonicalDir, real)) throw new Error('Resolved file escapes workspace')
  return { bytes: readFileSync(real), mtimeMs: st.mtimeMs }
}

/** Reads at most `maxBytes` prefix from an existing regular non-symlink file strictly inside `dir`. */
function readFilePrefixInDir(dir: string, relFile: string, maxBytes: number): Buffer {
  const canonicalDir = realpathSync(dir)
  const target = resolve(canonicalDir, relFile)
  if (!isInside(canonicalDir, target)) throw new Error('Target lies outside workspace')
  assertNoSymlinkSegments(canonicalDir, target)
  const st = lstatSync(target)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`"${relFile}" is not a regular file`)
  const len = Math.min(st.size, maxBytes)
  const buf = Buffer.alloc(len)
  if (len === 0) return buf
  const fd = openSync(realpathSync(target), 'r')
  try {
    const n = readSync(fd, buf, 0, len, 0)
    return n === len ? buf : buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

/** Reads a regular non-symlink file from an arbitrary user-chosen import path with size checked BEFORE allocation. */
function readBoundedExternalFile(absPath: string, maxBytes: number): Buffer {
  const st = lstatSync(absPath)
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`"${basename(absPath)}" is not a regular file`)
  if (st.size > maxBytes) throw new Error(`"${basename(absPath)}" exceeds ${Math.round(maxBytes / 1024 / 1024)} MB limit`)
  return readFileSync(absPath)
}

/** Creates parent directories strictly inside `confinedDir`, rejecting any symlink segment. */
function ensureDirConfined(confinedDir: string, dir: string): string {
  const realBase = realpathSync(confinedDir)
  const abs = resolve(dir)
  if (!isSameOrInside(realBase, abs)) throw new Error('Target directory lies outside confined directory')
  const relParts = relative(realBase, abs).split(sep).filter(Boolean)
  let cur = realBase
  for (const part of relParts) {
    cur = join(cur, part)
    if (existsSync(cur)) {
      const st = lstatSync(cur)
      if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('Symlink or non-directory encountered in designs path')
      const real = realpathSync(cur)
      if (!isInside(realBase, real)) throw new Error('Directory escapes confined root')
    } else {
      mkdirSync(cur, { mode: 0o755 })
    }
  }
  return realpathSync(cur)
}

/** Atomically writes bytes strictly inside `confinedDir` (never following symlinks on any segment or target). */
function safeWriteBytes(confinedDir: string, target: string, bytes: Buffer): void {
  const realBase = realpathSync(confinedDir)
  const abs = resolve(target)
  if (!isInside(realBase, abs)) throw new Error('Target file lies outside workspace')
  assertNoSymlinkSegments(realBase, dirname(abs))
  const realParent = ensureDirConfined(realBase, dirname(abs))
  const safeTarget = join(realParent, basename(abs))
  if (existsSync(safeTarget)) {
    const lstat = lstatSync(safeTarget)
    if (lstat.isSymbolicLink() || !lstat.isFile()) throw new Error('Refusing to overwrite symlink or non-file')
  }
  const tmp = `${safeTarget}.apex-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(tmp, bytes)
  renameSync(tmp, safeTarget)
}

/** Reads intrinsic pixel dimensions from PNG, GIF, JPEG, WebP, or SVG bytes without external deps. */
export function readImageDimensions(bytes: Buffer, ext: string): { width: number; height: number } | undefined {
  const lower = ext.toLowerCase()
  if (lower === '.png' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = bytes.readUInt32BE(16)
    const height = bytes.readUInt32BE(20)
    if (width > 0 && height > 0) return { width, height }
  }
  if (lower === '.gif' && bytes.length >= 10 && bytes.subarray(0, 3).toString('ascii') === 'GIF') {
    const width = bytes.readUInt16LE(6)
    const height = bytes.readUInt16LE(8)
    if (width > 0 && height > 0) return { width, height }
  }
  if ((lower === '.jpg' || lower === '.jpeg') && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) break
      const marker = bytes[offset + 1]
      const length = bytes.readUInt16BE(offset + 2)
      if (length < 2) break
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb)) {
        const height = bytes.readUInt16BE(offset + 5)
        const width = bytes.readUInt16BE(offset + 7)
        if (width > 0 && height > 0) return { width, height }
        break
      }
      offset += 2 + length
    }
  }
  if (lower === '.webp' && bytes.length >= 30 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    const chunk = bytes.subarray(12, 16).toString('ascii')
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16)
      const height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16)
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = bytes.readUInt16LE(26) & 0x3fff
      const height = bytes.readUInt16LE(28) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits = bytes.readUInt32LE(21)
      const width = (bits & 0x3fff) + 1
      const height = ((bits >> 14) & 0x3fff) + 1
      if (width > 0 && height > 0) return { width, height }
    }
  }
  if (lower === '.svg') {
    const text = bytes.subarray(0, 4096).toString('utf8')
    const vb = /viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/i.exec(text)
    if (vb) {
      const width = Math.round(Number(vb[1]))
      const height = Math.round(Number(vb[2]))
      if (width > 0 && height > 0) return { width, height }
    }
    const w = /\bwidth\s*=\s*["'](\d+(?:\.\d+)?)/i.exec(text)
    const h = /\bheight\s*=\s*["'](\d+(?:\.\d+)?)/i.exec(text)
    if (w && h) {
      const width = Math.round(Number(w[1]))
      const height = Math.round(Number(h[1]))
      if (width > 0 && height > 0) return { width, height }
    }
  }
  return undefined
}

function canvasImageSize(natural?: { width: number; height: number }): { width: number; height: number } {
  if (!natural) return { width: 800, height: 600 }
  const maxDim = 1200
  const scale = Math.min(1, maxDim / Math.max(natural.width, natural.height))
  return {
    width: Math.max(160, Math.round(natural.width * scale)),
    height: Math.max(120, Math.round(natural.height * scale)),
  }
}

export interface DesignRootResolution {
  /** Anchor directory that designsRoot MUST remain canonically inside (project root or home/.apex). */
  anchor: string
  root: string
  scope: 'project' | 'global'
}

export class DesignStoreService {
  private readonly globalRoot: string
  private readonly watchers = new Map<string, { watcher: FSWatcher; timer: NodeJS.Timeout | null }>()
  private readonly localChanges = new Map<string, Stats | undefined>()
  private clearLocalChanges?: NodeJS.Timeout
  private readonly listeners = new Set<(event: { cwd?: string; workspace: string; reason: string; file?: string }) => void>()

  constructor(options?: { globalRoot?: string }) {
    this.globalRoot = resolve(options?.globalRoot ?? join(homedir(), '.apex', 'designs'))
  }

  onWorkspaceChanged(listener: (event: { cwd?: string; workspace: string; reason: string; file?: string }) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emitChanged(cwd: string | undefined, workspace: string, reason: string, file?: string): void {
    for (const listener of this.listeners) {
      try {
        listener({ ...(cwd ? { cwd } : {}), workspace, reason, ...(file ? { file } : {}) })
      } catch {
        // Ignore listener errors
      }
    }
  }

  /**
   * Resolves the designs root anchored to the canonical project directory (when `cwd` is given)
   * or the global root, rejecting any symlinked `.apex` or `.apex/designs` directory that escapes.
   */
  resolveRoot(cwd?: string): DesignRootResolution {
    if (cwd && typeof cwd === 'string' && cwd.trim()) {
      const abs = resolve(cwd.trim())
      if (!existsSync(abs) || !statSync(abs).isDirectory()) {
        throw new Error('Project directory is unavailable for Design workspaces')
      }
      const canonicalProject = realpathSync(abs)
      const apexDir = join(canonicalProject, '.apex')
      const designsDir = join(apexDir, 'designs')
      if (existsSync(apexDir)) {
        const ast = lstatSync(apexDir)
        if (ast.isSymbolicLink() || !ast.isDirectory()) {
          throw new Error('Project .apex directory cannot be a symlink')
        }
        if (!isInside(canonicalProject, realpathSync(apexDir))) {
          throw new Error('Project .apex directory escapes project root')
        }
      }
      if (existsSync(designsDir)) {
        const dst = lstatSync(designsDir)
        if (dst.isSymbolicLink() || !dst.isDirectory()) {
          throw new Error('Project .apex/designs directory cannot be a symlink')
        }
        if (!isInside(canonicalProject, realpathSync(designsDir))) {
          throw new Error('Project .apex/designs directory escapes project root')
        }
      }
      return { anchor: canonicalProject, root: designsDir, scope: 'project' }
    }
    if (existsSync(this.globalRoot)) {
      const gst = lstatSync(this.globalRoot)
      if (gst.isSymbolicLink() || !gst.isDirectory()) {
        throw new Error('Global designs root cannot be a symlink')
      }
    }
    return { anchor: dirname(this.globalRoot), root: this.globalRoot, scope: 'global' }
  }

  private ensureRootExists(cwd?: string): DesignRootResolution {
    const res = this.resolveRoot(cwd)
    if (res.scope === 'project') {
      ensureDirConfined(res.anchor, res.root)
    } else {
      mkdirSync(res.root, { recursive: true })
      const gst = lstatSync(res.root)
      if (gst.isSymbolicLink() || !gst.isDirectory()) {
        throw new Error('Global designs root cannot be a symlink')
      }
    }
    return { ...res, root: realpathSync(res.root) }
  }

  authorizeGlobalPath(target: string): string {
    if (!existsSync(this.globalRoot)) throw new Error('Global designs root does not exist')
    const base = realpathSync(this.globalRoot)
    const real = realish(target)
    if (!isSameOrInside(base, real)) throw new Error('Path is outside global designs root')
    return real
  }

  resolveWorkspaceDir(cwd: string | undefined, slug: string): { dir: string; root: string; scope: 'project' | 'global' } | undefined {
    const clean = cleanWorkspaceSlug(slug)
    if (!clean) return undefined
    const { root, scope } = this.resolveRoot(cwd)
    if (!existsSync(root)) return undefined
    const realBase = realpathSync(root)
    const candidate = join(realBase, clean)
    try {
      const lstat = lstatSync(candidate)
      if (!lstat.isDirectory() || lstat.isSymbolicLink()) return undefined
    } catch {
      return undefined
    }
    const real = realpathSync(candidate)
    if (!isInside(realBase, real)) return undefined
    return { dir: real, root: realBase, scope }
  }

  private defaultHtmlFrameDims(dir: string, file: string, preset?: DesignPreset): { width: number; height: number; label?: string; preset?: DesignPreset } {
    if (preset && preset !== 'auto') {
      const p = DESIGN_PRESETS.find((item) => item.id === preset)
      if (p?.width && p?.height) return { width: p.width, height: p.height, preset }
    }
    try {
      const raw = readFilePrefixInDir(dir, file, MAX_META_PREFIX_BYTES).toString('utf8')
      const meta = extractArtboardMeta(raw)
      if (meta.width && meta.height) {
        return { width: meta.width, height: meta.height, ...(meta.label ? { label: meta.label } : {}) }
      }
      if (meta.label) return { width: 1024, height: 768, label: meta.label }
    } catch {
      // default dimensions
    }
    return { width: 1024, height: 768 }
  }

  private writeManifest(dir: string, slug: string, scope: 'project' | 'global', manifest: DesignWorkspaceManifest): DesignWorkspaceInfo {
    const clean = sanitizeWorkspaceManifest(manifest, manifest.name || slug)
    safeWriteBytes(dir, join(dir, MANIFEST_FILE), Buffer.from(`${JSON.stringify(clean, null, 2)}\n`, 'utf8'))
    return {
      slug,
      name: clean.name,
      path: dir,
      scope,
      createdAt: clean.createdAt,
      updatedAt: clean.updatedAt,
      ...(clean.indexed ? { indexed: true } : {}),
      frames: clean.frames,
    }
  }

  readWorkspace(cwd: string | undefined, slug: string): DesignWorkspaceInfo | null {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!resolved) return null
    const { dir, scope } = resolved
    let parsedManifest: DesignWorkspaceManifest
    const manifestPath = join(dir, MANIFEST_FILE)
    let dirty = false
    let manifestCorrupt = false

    if (existsSync(manifestPath)) {
      try {
        const { bytes } = readBoundedFileInDir(dir, MANIFEST_FILE, MAX_MANIFEST_BYTES)
        const raw = JSON.parse(bytes.toString('utf8')) as unknown
        parsedManifest = sanitizeWorkspaceManifest(raw, slug)
      } catch {
        // Preserve malformed or transiently partial manifests untouched on disk!
        manifestCorrupt = true
        parsedManifest = sanitizeWorkspaceManifest(null, slug)
      }
    } else {
      parsedManifest = sanitizeWorkspaceManifest(null, slug)
      dirty = true
    }

    // Prune frames whose files no longer exist as regular non-symlink files inside dir
    const existingFrames: DesignFrameLayout[] = []
    for (const frame of parsedManifest.frames) {
      try {
        const target = resolve(dir, frame.file)
        if (!isInside(dir, target)) { dirty = true; continue }
        assertNoSymlinkSegments(dir, target)
        const st = lstatSync(target)
        if (st.isFile() && !st.isSymbolicLink() && isInside(dir, realpathSync(target))) {
          existingFrames.push(frame)
        } else {
          dirty = true
        }
      } catch {
        dirty = true
      }
    }

    // Auto-discover top-level HTML files and boards for non-indexed workspaces
    if (!parsedManifest.indexed) {
      const known = new Set(existingFrames.map((f) => f.file))
      try {
        const entries = readdirSync(dir, { withFileTypes: true })
          .filter((e) => e.isFile() && !e.isSymbolicLink() && (isDesignHtmlFile(e.name) || isDesignBoardFile(e.name)))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b))
        for (const name of entries) {
          const clean = cleanDesignFile(name)
          if (!clean || known.has(clean)) continue
          const pos = nextFramePosition(existingFrames)
          const dims = this.frameDimensions(dir, clean)
          existingFrames.push({
            file: clean,
            kind: isDesignBoardFile(clean) ? 'whiteboard' : 'html',
            ...(dims.label ? { label: dims.label } : {}),
            x: pos.x,
            y: pos.y,
            width: dims.width,
            height: dims.height,
            ...(dims.preset ? { preset: dims.preset } : {}),
          })
          known.add(clean)
          dirty = true
        }
      } catch {
        // Ignore directory read errors
      }
    }

    if (dirty && !manifestCorrupt) {
      try {
        return this.writeManifest(dir, slug, scope, {
          ...parsedManifest,
          updatedAt: Date.now(),
          frames: existingFrames,
        })
      } catch {
        // Fall through with in-memory view
      }
    }

    return {
      slug,
      name: parsedManifest.name,
      path: dir,
      scope,
      createdAt: parsedManifest.createdAt,
      updatedAt: parsedManifest.updatedAt,
      ...(parsedManifest.indexed ? { indexed: true } : {}),
      frames: existingFrames,
    }
  }

  listWorkspaces(cwd?: string): { root: string; scope: 'project' | 'global'; workspaces: DesignWorkspaceInfo[] } {
    const { root, scope } = this.resolveRoot(cwd)
    if (!existsSync(root)) return { root, scope, workspaces: [] }
    const workspaces: DesignWorkspaceInfo[] = []
    try {
      const entries = readdirSync(root, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue
        const slug = cleanWorkspaceSlug(entry.name)
        if (!slug) continue
        const info = this.readWorkspace(cwd, slug)
        if (info) workspaces.push(info)
      }
    } catch {
      // ignore
    }
    workspaces.sort((a, b) => b.updatedAt - a.updatedAt)
    return { root, scope, workspaces }
  }

  private uniqueSlug(root: string, preferred: string): string {
    const base = cleanWorkspaceSlug(preferred) ?? slugifyWorkspaceName(preferred)
    if (!existsSync(join(root, base))) return base
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base}-${i}`
      if (!existsSync(join(root, candidate))) return candidate
    }
    return `${base}-${Date.now().toString(36)}`
  }

  private frameDimensions(dir: string, file: string, preset?: DesignPreset): { width: number; height: number; label?: string; preset?: DesignPreset } {
    if (!isDesignBoardFile(file)) return this.defaultHtmlFrameDims(dir, file, preset)
    try {
      const { width, height } = decodeDesignBoard(readBoundedFileInDir(dir, file, MAX_BOARD_BYTES).bytes.toString('utf8'))
      return { width, height }
    } catch {
      return { width: 1024, height: 768 }
    }
  }

  private uniqueFileName(dir: string, preferred: string): string {
    const ext = isDesignBoardFile(preferred) ? preferred.slice(-'.board.json'.length) : extname(preferred)
    const stem =
      basename(preferred, ext)
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'artboard'
    const first = `${stem}${ext}`
    if (!existsSync(join(dir, first))) return first
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${first === 'whiteboard.board.json' ? 'board' : stem}-${i}${ext}`
      if (!existsSync(join(dir, candidate))) return candidate
    }
    return `${stem}-${Date.now().toString(36)}${ext}`
  }

  createWorkspace(
    cwd: string | undefined,
    opts: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean; indexed?: boolean } = {},
  ): DesignWorkspaceInfo {
    const { root, scope } = this.ensureRootExists(cwd)
    const name = opts.name?.trim() || 'Untitled Design'
    let slug: string
    if (opts.slug) {
      const clean = cleanWorkspaceSlug(opts.slug)
      if (!clean) throw new Error(`Invalid workspace slug: "${opts.slug}"`)
      slug = clean
    } else {
      slug = this.uniqueSlug(root, slugifyWorkspaceName(name))
    }

    // Exclusive creation: never overwrite an existing workspace directory
    const targetDir = join(root, slug)
    try {
      mkdirSync(targetDir, { mode: 0o755 })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'EEXIST') throw new Error(`Design workspace "${slug}" already exists`)
      throw error
    }
    const dir = realpathSync(targetDir)
    if (!isInside(root, dir)) throw new Error('Workspace directory escapes designs root')

    const now = Date.now()
    const frames: DesignFrameLayout[] = []

    if (opts.blank !== false) {
      const preset = opts.preset && opts.preset !== 'auto' ? opts.preset : undefined
      const presetInfo = DESIGN_PRESETS.find((p) => p.id === preset)
      const width = presetInfo?.width ?? 1024
      const height = presetInfo?.height ?? 768
      const file = 'index.html'
      const html = blankDesignHtml({ title: name, preset, width, height })
      safeWriteBytes(dir, join(dir, file), Buffer.from(html, 'utf8'))
      frames.push({
        file,
        kind: 'html',
        label: name,
        x: 0,
        y: 0,
        width,
        height,
        ...(preset ? { preset } : {}),
      })
    }

    const info = this.writeManifest(dir, slug, scope, {
      name,
      createdAt: now,
      updatedAt: now,
      ...(opts.indexed ? { indexed: true } : {}),
      frames,
    })
    this.emitChanged(cwd, slug, 'workspace-created')
    return info
  }

  renameWorkspace(cwd: string | undefined, slug: string, nextName: string): DesignWorkspaceInfo {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)
    const name = nextName.trim().slice(0, 120)
    if (!name) throw new Error('Workspace name cannot be empty')
    const info = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames: cur.frames,
    })
    this.emitChanged(cwd, cur.slug, 'workspace-renamed')
    return info
  }

  deleteWorkspace(cwd: string | undefined, slug: string): boolean {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!resolved) return false
    const entry = join(resolved.root, cleanWorkspaceSlug(slug)!)
    const st = lstatSync(entry)
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Refusing to delete symlinked workspace')
    rmSync(entry, { recursive: true, force: true })
    this.emitChanged(cwd, slug, 'workspace-deleted')
    return true
  }

  saveAppCapture(cwd: string | undefined, slug: string, bytes: Buffer, html: (png: string) => string) {
    if (bytes.length > MAX_IMPORT_FILE_BYTES) throw new Error('Apex snapshot exceeds 25 MB.')
    const stem = 'apex-snapshot-' + randomUUID()
    const png = stem + '.png'
    const file = stem + '.html'
    const content = html(png)
    if (Buffer.byteLength(content) > MAX_HTML_BYTES) throw new Error('Too many elements in the Apex window.')
    const workspace = this.readWorkspace(cwd, slug) ?? this.createWorkspace(cwd, { slug, name: slug, blank: false })
    const target = join(workspace.path, png)
    safeWriteBytes(workspace.path, target, bytes)
    try {
      return this.addFrame(cwd, slug, { file, html: content + `<!-- apex-snapshot ${png} ${revisionOf(content)} -->` })
    } catch (error) {
      rmSync(join(workspace.path, file), { force: true })
      rmSync(target, { force: true })
      throw error
    }
  }

  addFrame(
    cwd: string | undefined,
    slug: string,
    opts: { kind?: 'html' | 'whiteboard'; file?: string; label?: string; preset?: DesignPreset; html?: string } = {},
  ): { workspace: DesignWorkspaceInfo; frame: DesignFrameLayout } {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)

    const desired = opts.file ? cleanDesignFile(opts.file) : undefined
    if (opts.file && !desired) throw new Error('Invalid frame path')
    const file = desired
      ? existsSync(join(resolved.dir, desired))
        ? this.uniqueFileName(resolved.dir, desired)
        : desired
      : this.uniqueFileName(resolved.dir, opts.kind === 'whiteboard' ? 'whiteboard.board.json' : 'artboard.html')
    const kind = designFrameKind(file)
    if (!kind || (opts.kind && kind !== opts.kind)) throw new Error(`Unsupported design frame file "${file}"`)

    const preset = opts.preset && opts.preset !== 'auto' ? opts.preset : undefined
    const presetInfo = DESIGN_PRESETS.find((p) => p.id === preset)
    const width = presetInfo?.width ?? 1024
    const height = presetInfo?.height ?? 768
    const label = opts.label?.trim() || basename(file, kind === 'whiteboard' ? file.slice(-'.board.json'.length) : extname(file))

    if (kind === 'whiteboard') {
      safeWriteBytes(resolved.dir, join(resolved.dir, file), Buffer.from(encodeDesignBoard(blankDesignBoard(width, height))))
    } else if (kind === 'html') {
      const content = opts.html ?? blankDesignHtml({ title: label, preset, width, height })
      safeWriteBytes(resolved.dir, join(resolved.dir, file), Buffer.from(content, 'utf8'))
    }

    const pos = nextFramePosition(cur.frames)
    const dims = kind === 'html' ? this.defaultHtmlFrameDims(resolved.dir, file, preset) : kind === 'whiteboard' ? { width, height } : { width: 800, height: 600 }
    const frame: DesignFrameLayout = {
      file,
      kind,
      label: opts.label?.trim() || dims.label || label,
      x: pos.x,
      y: pos.y,
      width: dims.width,
      height: dims.height,
      ...(preset ? { preset } : {}),
    }
    const workspace = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames: [...cur.frames, frame],
    })
    this.recordFrameChanges(resolved.dir, [file])
    this.emitChanged(cwd, cur.slug, 'frame-added')
    return { workspace, frame }
  }

  /** Registers existing files inside a workspace directory as frames (used by agent `design open` with `file`/`files`). */
  registerExistingFrames(cwd: string | undefined, slug: string, files: readonly string[], preset?: DesignPreset): DesignWorkspaceInfo {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)
    const frames = [...cur.frames]
    const known = new Set(frames.map((f) => f.file))
    let changed = false

    for (const raw of files) {
      const clean = cleanDesignFile(raw)
      if (!clean || known.has(clean)) continue
      const kind = designFrameKind(clean)
      if (!kind) continue
      const target = resolve(resolved.dir, clean)
      if (!isInside(resolved.dir, target)) continue
      try {
        assertNoSymlinkSegments(resolved.dir, target)
        const st = lstatSync(target)
        if (!st.isFile() || st.isSymbolicLink()) continue
      } catch {
        continue
      }
      const pos = nextFramePosition(frames)
      let dims: { width: number; height: number; label?: string; preset?: DesignPreset }
      if (kind === 'image') {
        const prefix = readFilePrefixInDir(resolved.dir, clean, MAX_IMAGE_HEADER_BYTES)
        dims = canvasImageSize(readImageDimensions(prefix, extname(clean)))
      } else {
        dims = this.frameDimensions(resolved.dir, clean, preset)
      }
      frames.push({
        file: clean,
        kind,
        ...(dims.label ? { label: dims.label } : {}),
        x: pos.x,
        y: pos.y,
        width: dims.width,
        height: dims.height,
        ...(dims.preset ? { preset: dims.preset } : {}),
      })
      known.add(clean)
      changed = true
    }

    if (!changed) return cur
    const updated = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames,
    })
    this.emitChanged(cwd, cur.slug, 'frames-registered')
    return updated
  }

  updateFrame(
    cwd: string | undefined,
    slug: string,
    file: string,
    patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>,
  ): DesignWorkspaceInfo {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)
    const clean = cleanDesignFile(file)
    if (!clean) throw new Error(`Invalid frame path: ${file}`)

    const frames = cur.frames.map((f) => {
      if (f.file !== clean) return f
      const next: DesignFrameLayout = { ...f }
      if (typeof patch.x === 'number' && Number.isFinite(patch.x)) next.x = Math.round(patch.x)
      if (typeof patch.y === 'number' && Number.isFinite(patch.y)) next.y = Math.round(patch.y)
      if (typeof patch.width === 'number' && Number.isFinite(patch.width)) next.width = Math.max(120, Math.min(8192, Math.round(patch.width)))
      if (typeof patch.height === 'number' && Number.isFinite(patch.height)) next.height = Math.max(120, Math.min(8192, Math.round(patch.height)))
      if (patch.label !== undefined) next.label = patch.label.trim().slice(0, 120) || undefined
      if (patch.preset !== undefined) next.preset = patch.preset
      return next
    })

    const workspace = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames,
    })
    this.recordFrameChanges(resolved.dir, [])
    this.emitChanged(cwd, cur.slug, 'frame-updated')
    return workspace
  }

  renameFrame(cwd: string | undefined, slug: string, file: string, to: string): { workspace: DesignWorkspaceInfo; file: string } {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)
    const fromClean = cleanDesignFile(file)
    const toClean = cleanDesignFile(to)
    if (!fromClean || !toClean) throw new Error('Invalid frame file name')
    if (isDesignBoardFile(toClean) !== isDesignBoardFile(fromClean) || !designFrameKind(toClean)) throw new Error(`Unsupported frame extension for "${toClean}"`)
    if (!cur.frames.some((f) => f.file === fromClean)) throw new Error(`Frame "${fromClean}" is not registered in workspace "${slug}"`)
    if (fromClean === toClean) return { workspace: cur, file: toClean }

    const fromTarget = resolve(resolved.dir, fromClean)
    const toTarget = resolve(resolved.dir, toClean)
    if (!isInside(resolved.dir, fromTarget) || !isInside(resolved.dir, toTarget)) {
      throw new Error('Frame path escapes workspace')
    }
    assertNoSymlinkSegments(resolved.dir, fromTarget)
    assertNoSymlinkSegments(resolved.dir, dirname(toTarget))
    if (existsSync(toTarget)) throw new Error(`"${toClean}" already exists in this workspace`)

    const { bytes } = readBoundedFileInDir(resolved.dir, fromClean, isDesignBoardFile(fromClean) ? MAX_BOARD_BYTES : MAX_IMPORT_FILE_BYTES)
    safeWriteBytes(resolved.dir, toTarget, bytes)
    rmSync(fromTarget, { force: true })
    const frames = cur.frames.map((f) => (f.file === fromClean ? { ...f, file: toClean } : f))
    const workspace = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames,
    })
    this.recordFrameChanges(resolved.dir, [fromClean, toClean])
    this.emitChanged(cwd, cur.slug, 'frame-renamed')
    return { workspace, file: toClean }
  }

  duplicateFrame(cwd: string | undefined, slug: string, file: string): { workspace: DesignWorkspaceInfo; frame: DesignFrameLayout } {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)
    const clean = cleanDesignFile(file)
    const source = cur.frames.find((f) => f.file === clean)
    if (!clean || !source) throw new Error(`Frame "${file}" not found`)
    const { bytes } = readBoundedFileInDir(resolved.dir, clean, source.kind === 'whiteboard' ? MAX_BOARD_BYTES : MAX_IMPORT_FILE_BYTES)
    if (source.kind === 'whiteboard') decodeDesignBoard(bytes.toString('utf8'))
    const nextFile = this.uniqueFileName(resolved.dir, clean)
    safeWriteBytes(resolved.dir, join(resolved.dir, nextFile), bytes)
    const pos = nextFramePosition(cur.frames)
    const frame: DesignFrameLayout = {
      ...source,
      file: nextFile,
      label: source.label ? `${source.label} Copy` : undefined,
      x: pos.x,
      y: pos.y,
    }
    const workspace = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames: [...cur.frames, frame],
    })
    this.recordFrameChanges(resolved.dir, [nextFile])
    this.emitChanged(cwd, cur.slug, 'frame-duplicated')
    return { workspace, frame }
  }

  deleteFrame(cwd: string | undefined, slug: string, file: string): DesignWorkspaceInfo {
    const cur = this.readWorkspace(cwd, slug)
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!cur || !resolved) throw new Error(`Design workspace "${slug}" not found`)
    const clean = cleanDesignFile(file)
    if (!clean) throw new Error(`Invalid frame path: ${file}`)
    if (!cur.frames.some((f) => f.file === clean)) throw new Error(`Frame "${clean}" is not registered in workspace "${slug}"`)
    const target = resolve(resolved.dir, clean)
    if (!isInside(resolved.dir, target)) throw new Error('Frame path escapes workspace')
    if (existsSync(target)) {
      assertNoSymlinkSegments(resolved.dir, target)
      const st = lstatSync(target)
      if (!st.isFile() || st.isSymbolicLink()) throw new Error('Refusing to delete symlink or non-file')
      rmSync(target, { force: true })
    }
    const frames = cur.frames.filter((f) => f.file !== clean)
    const workspace = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames,
    })
    this.recordFrameChanges(resolved.dir, [clean])
    this.emitChanged(cwd, cur.slug, 'frame-deleted')
    return workspace
  }

  private boardPath(cwd: string | undefined, slug: string, file: string) {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    const clean = cleanDesignFile(file)
    if (!resolved || !clean || !isDesignBoardFile(clean)) throw new Error('Invalid whiteboard path')
    return { dir: resolved.dir, clean }
  }

  readBoard(cwd: string | undefined, slug: string, file: string): DesignBoardBundle {
    const { dir, clean } = this.boardPath(cwd, slug, file)
    const { bytes, mtimeMs } = readBoundedFileInDir(dir, clean, MAX_BOARD_BYTES)
    return { file: clean, mtimeMs, revision: revisionOf(bytes), document: decodeDesignBoard(bytes.toString('utf8')) }
  }

  writeBoard(cwd: string | undefined, slug: string, file: string, document: unknown, expectedRevision: string) {
    const { dir, clean } = this.boardPath(cwd, slug, file)
    const bytes = Buffer.from(encodeDesignBoard(document))
    const current = readBoundedFileInDir(dir, clean, MAX_BOARD_BYTES)
    if (revisionOf(current.bytes) !== expectedRevision) throw new DesignConflictError('Whiteboard was modified on disk since it was loaded.')
    const target = join(dir, clean)
    safeWriteBytes(dir, target, bytes)
    this.recordFrameChanges(dir, [clean])
    this.emitChanged(cwd, slug, 'board-written', clean)
    return { mtimeMs: lstatSync(target).mtimeMs, revision: revisionOf(bytes) }
  }

  saveBoardSnapshot(cwd: string | undefined, slug: string, file: string, bytes: Uint8Array) {
    const { dir, clean } = this.boardPath(cwd, slug, file)
    readBoundedFileInDir(dir, clean, MAX_BOARD_BYTES)
    if (bytes.length > MAX_IMPORT_FILE_BYTES || !Buffer.from(bytes.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('Invalid or oversized PNG')
    const path = join(dir, '.exports', randomUUID() + '.png')
    safeWriteBytes(dir, path, Buffer.from(bytes))
    return path
  }

  readBundle(cwd: string | undefined, slug: string, file: string): DesignBundle {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!resolved) throw new Error(`Design workspace "${slug}" not found`)
    const clean = cleanDesignFile(file)
    if (!clean || isDesignBoardFile(clean)) throw new Error(`Invalid design file path: ${file}`)
    const { bytes, mtimeMs } = readBoundedFileInDir(resolved.dir, clean, MAX_HTML_BYTES)
    const html = bytes.toString('utf8')
    const revision = revisionOf(bytes)

    const assets: Record<string, DesignAssetPayload> = {}
    const queue = collectRelativeAssets(html, clean)
    const visited = new Set<string>()
    let totalBytes = 0

    while (queue.length && Object.keys(assets).length < MAX_BUNDLE_ASSETS) {
      const rel = queue.shift()!
      if (visited.has(rel)) continue
      visited.add(rel)
      try {
        const remaining = MAX_BUNDLE_TOTAL_BYTES - totalBytes
        if (remaining <= 0) break
        const { bytes: assetBytes } = readBoundedFileInDir(resolved.dir, rel, remaining)
        totalBytes += assetBytes.length
        const mime = mimeForPath(rel)
        assets[rel] = { mime, data: assetBytes.toString('base64') }
        if (mime.startsWith('text/css')) {
          const css = assetBytes.toString('utf8')
          for (const url of extractCssUrls(css)) {
            const nested = resolveRelativeAsset(rel, url)
            if (nested && !visited.has(nested)) queue.push(nested)
          }
        }
      } catch {
        // Ignore missing, oversized, or symlinked asset
      }
    }

    const marker = /<!-- apex-snapshot (apex-snapshot-[a-f0-9-]{36}\.png) ([a-f0-9]{64}) -->$/.exec(html)
    const snapshotFile = marker && assets[marker[1]] && revisionOf(html.slice(0, marker.index)) === marker[2] ? marker[1] : undefined
    return { file: clean, html, assets, mtimeMs, revision, ...(snapshotFile && { snapshotFile }) }
  }

  readImageAsset(cwd: string | undefined, slug: string, file: string): DesignAssetPayload {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!resolved) throw new Error(`Design workspace "${slug}" not found`)
    const clean = cleanDesignFile(file)
    if (!clean || !isDesignImageFile(clean)) throw new Error(`Invalid image file path: ${file}`)
    const { bytes } = readBoundedFileInDir(resolved.dir, clean, MAX_IMPORT_FILE_BYTES)
    return {
      mime: mimeForPath(clean),
      data: bytes.toString('base64'),
    }
  }

  writeHtml(
    cwd: string | undefined,
    slug: string,
    file: string,
    html: string,
    expectedRevision?: string,
  ): { mtimeMs: number; revision: string } {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!resolved) throw new Error(`Design workspace "${slug}" not found`)
    const clean = cleanDesignFile(file)
    if (!clean || !isDesignHtmlFile(clean)) throw new Error(`Invalid HTML file path: ${file}`)
    const bytes = Buffer.from(html, 'utf8')
    if (bytes.length > MAX_HTML_BYTES) throw new Error('HTML content exceeds 16 MB limit')

    const target = resolve(resolved.dir, clean)
    if (expectedRevision !== undefined && existsSync(target)) {
      const current = readBoundedFileInDir(resolved.dir, clean, MAX_HTML_BYTES)
      const currentRev = revisionOf(current.bytes)
      if (currentRev !== expectedRevision) {
        throw new DesignConflictError(`"${clean}" was modified on disk since it was loaded.`)
      }
    }

    safeWriteBytes(resolved.dir, target, bytes)
    const stat = lstatSync(target)
    return { mtimeMs: stat.mtimeMs, revision: revisionOf(bytes) }
  }

  importFileBytes(
    cwd: string | undefined,
    opts: { workspace?: string; name: string; bytes: Buffer },
  ): { workspace: DesignWorkspaceInfo; frame: DesignFrameLayout } {
    const rawName = basename(opts.name).replace(/[/\\:\0]/g, '-').trim()
    const kind = designFrameKind(rawName)
    if (!kind) {
      throw new Error(`Cannot load "${rawName}": only whiteboard (.board.json), HTML (.html) and image files (PNG, JPG, WebP, GIF, SVG, AVIF) are supported.`)
    }
    if (opts.bytes.length > MAX_IMPORT_FILE_BYTES) {
      throw new Error(`"${rawName}" exceeds the 25 MB import limit.`)
    }
    if (kind === 'whiteboard') decodeDesignBoard(opts.bytes.toString('utf8'))
    let cur = opts.workspace ? this.readWorkspace(cwd, opts.workspace) : null
    if (!cur) {
      const stem = rawName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim() || 'Imported Design'
      cur = this.createWorkspace(cwd, { name: stem, blank: false })
    }
    const resolved = this.resolveWorkspaceDir(cwd, cur.slug)!
    const file = this.uniqueFileName(resolved.dir, rawName)
    safeWriteBytes(resolved.dir, join(resolved.dir, file), opts.bytes)

    const pos = nextFramePosition(cur.frames)
    const dims: { width: number; height: number; label?: string } = kind === 'image' ? canvasImageSize(readImageDimensions(opts.bytes, extname(file))) : this.frameDimensions(resolved.dir, file)
    const frame: DesignFrameLayout = {
      file,
      kind,
      ...(dims.label ? { label: dims.label } : {}),
      x: pos.x,
      y: pos.y,
      width: dims.width,
      height: dims.height,
    }
    const workspace = this.writeManifest(resolved.dir, cur.slug, resolved.scope, {
      name: cur.name,
      createdAt: cur.createdAt,
      updatedAt: Date.now(),
      ...(cur.indexed ? { indexed: true } : {}),
      frames: [...cur.frames, frame],
    })
    this.emitChanged(cwd, cur.slug, 'file-imported')
    return { workspace, frame }
  }

  importFilePaths(
    cwd: string | undefined,
    slug: string | undefined,
    paths: readonly string[],
  ): { workspace: DesignWorkspaceInfo; frames: DesignFrameLayout[] } {
    if (!paths.length) throw new Error('No files selected to import')
    let activeSlug = slug
    let workspace: DesignWorkspaceInfo | null = null
    const frames: DesignFrameLayout[] = []
    for (const filePath of paths) {
      const abs = resolve(filePath)
      if (!existsSync(abs)) continue
      const bytes = readBoundedExternalFile(abs, MAX_IMPORT_FILE_BYTES)
      const res = this.importFileBytes(cwd, { workspace: activeSlug, name: basename(abs), bytes })
      workspace = res.workspace
      activeSlug = res.workspace.slug
      frames.push(res.frame)
    }
    if (!workspace) throw new Error('No supported HTML or image files were found to import')
    return { workspace, frames }
  }

  importFolder(cwd: string | undefined, sourceDir: string, customName?: string): DesignWorkspaceInfo {
    if (!sourceDir || typeof sourceDir !== 'string' || sourceDir.includes('\0')) {
      throw new Error('A folder path is required.')
    }
    const srcReal = realpathSync(resolve(sourceDir))
    if (!statSync(srcReal).isDirectory()) {
      throw new Error('The selected path is not a folder.')
    }
    const rootIndex = join(srcReal, 'index.html')
    if (!existsSync(rootIndex) || lstatSync(rootIndex).isSymbolicLink() || !lstatSync(rootIndex).isFile()) {
      throw new Error('Folder import requires an index.html file at the folder root.')
    }

    const toCopy: Array<{ rel: string; abs: string; size: number }> = []
    let totalBytes = 0
    const walk = (dir: string, relPrefix: string) => {
      const entries = readdirSync(dir, { withFileTypes: true })
      for (const entry of entries) {
        if (SKIP_FOLDER_ENTRIES.has(entry.name) || entry.isSymbolicLink()) continue
        const abs = join(dir, entry.name)
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          walk(abs, rel)
        } else if (entry.isFile()) {
          if (toCopy.length >= MAX_IMPORT_FOLDER_FILES) {
            throw new Error(`Folder contains more than ${MAX_IMPORT_FOLDER_FILES} files.`)
          }
          const st = lstatSync(abs)
          if (st.isSymbolicLink() || !st.isFile()) continue
          if (st.size > MAX_IMPORT_FILE_BYTES) {
            throw new Error(`"${rel}" exceeds the 25 MB per-file import limit.`)
          }
          totalBytes += st.size
          if (totalBytes > MAX_IMPORT_FOLDER_BYTES) {
            throw new Error(`Folder exceeds the ${Math.round(MAX_IMPORT_FOLDER_BYTES / 1024 / 1024)} MB import limit.`)
          }
          toCopy.push({ rel, abs, size: st.size })
        }
      }
    }
    walk(srcReal, '')

    const name = customName?.trim() || basename(srcReal) || 'Imported Folder'
    const ws = this.createWorkspace(cwd, { name, blank: false, indexed: true })
    const resolved = this.resolveWorkspaceDir(cwd, ws.slug)!
    for (const item of toCopy) {
      safeWriteBytes(resolved.dir, join(resolved.dir, item.rel), readBoundedExternalFile(item.abs, MAX_IMPORT_FILE_BYTES))
    }
    const dims = this.defaultHtmlFrameDims(resolved.dir, 'index.html')
    const info = this.writeManifest(resolved.dir, ws.slug, resolved.scope, {
      name: ws.name,
      createdAt: ws.createdAt,
      updatedAt: Date.now(),
      indexed: true,
      frames: [{
        file: 'index.html',
        kind: 'html',
        label: dims.label || name,
        x: 0,
        y: 0,
        width: dims.width,
        height: dims.height,
      }],
    })
    this.emitChanged(cwd, ws.slug, 'folder-imported')
    return info
  }

  buildStandaloneHtml(cwd: string | undefined, slug: string, file: string): string {
    const bundle = this.readBundle(cwd, slug, file)
    return inlineStandaloneHtml(bundle.html, bundle.file, bundle.assets)
  }

  preflightWorkspace(cwd: string | undefined, slug: string): Record<string, DesignFrameDiagnostics> {
    const ws = this.readWorkspace(cwd, slug)
    if (!ws) return {}
    const out: Record<string, DesignFrameDiagnostics> = {}
    for (const frame of ws.frames) {
      if (frame.kind !== 'html') continue
      try {
        const bundle = this.readBundle(cwd, ws.slug, frame.file)
        const diag = inspectDesignHtml(bundle.html, bundle.file, bundle.assets)
        const meta = extractArtboardMeta(bundle.html)
        if (meta.width && meta.height && (meta.width !== frame.width || meta.height !== frame.height)) {
          const warnings = [...(diag.warnings ?? [])]
          warnings.push(
            `Frame is ${frame.width}×${frame.height} in workspace.json while <meta name="apex-artboard"> declares ${meta.width}×${meta.height}.`,
          )
          diag.warnings = warnings
        }
        if (hasDiagnosticIssues(diag)) out[frame.file] = diag
      } catch (error) {
        out[frame.file] = {
          errors: [error instanceof Error ? error.message : String(error)],
        }
      }
    }
    return out
  }

  writeExportBytes(cwd: string | undefined, slug: string, fileName: string, bytes: Buffer): string {
    const resolved = this.resolveWorkspaceDir(cwd, slug)
    if (!resolved) throw new Error(`Design workspace "${slug}" not found`)
    const safeName = basename(fileName).replace(/[^a-zA-Z0-9._-]+/g, '-')
    const target = join(resolved.dir, 'exports', safeName)
    safeWriteBytes(resolved.dir, target, bytes)
    return realpathSync(target)
  }

  // Store mutations already emit a specific frame event. Ignore their fs.watch echoes
  // only while the file still matches the write, so concurrent external edits win.
  private recordFrameChanges(dir: string, files: string[]): void {
    if (!this.watchers.has(dir)) return
    for (const file of [MANIFEST_FILE, ...files]) {
      const path = join(dir, file)
      try {
        this.localChanges.set(path, lstatSync(path, { throwIfNoEntry: false }))
      } catch {
        this.localChanges.delete(path)
      }
    }
    clearTimeout(this.clearLocalChanges)
    this.clearLocalChanges = setTimeout(() => this.localChanges.clear(), 1000)
  }

  private ignoreFileChange(path: string, checkDirectory: boolean): boolean {
    const local = this.localChanges.has(path)
    if (!local && !checkDirectory) return false
    const written = this.localChanges.get(path)
    try {
      const actual = lstatSync(path, { throwIfNoEntry: false })
      if (checkDirectory && actual?.isDirectory()) return true
      if (!local) return false
      return written?.ino === actual?.ino && written?.ctimeMs === actual?.ctimeMs && written?.mtimeMs === actual?.mtimeMs && written?.size === actual?.size
    } catch {
      return false
    }
  }

  watchWorkspace(cwd: string | undefined, slug: string | null): void {
    this.dispose()
    if (slug === null) return
    const workspace = slug ? this.resolveWorkspaceDir(cwd, slug) : undefined
    this.watchRoot(cwd)
    if (!workspace) return
    const changed = () => this.emitChanged(cwd, slug, 'disk-changed')
    if (this.watchDirectory(workspace.dir, changed, { recursive: true })) return
    const assets = join(workspace.dir, 'assets')
    const watchAssets = () => {
      if (this.watchers.has(assets)) return
      try {
        if (lstatSync(assets, { throwIfNoEntry: false })?.isDirectory()) this.watchDirectory(assets, changed)
      } catch { /* assets may have disappeared */ }
    }
    this.watchDirectory(workspace.dir, () => {
      watchAssets()
      changed()
    })
    watchAssets()
  }

  private watchRoot(cwd?: string): void {
    const { root, anchor, scope } = this.resolveRoot(cwd)
    const parent = dirname(root)
    const dir = existsSync(root) ? root : existsSync(parent) ? parent : anchor
    if (scope === 'global' && dir !== root) return
    const expected = dir === root ? undefined : basename(dir === parent ? root : parent)
    const reanchor = () => {
      this.stopWatching(dir)
      if (dir === anchor) return
      try { this.watchRoot(cwd) } catch { /* confined path invalid or deleted */ }
    }
    this.watchDirectory(dir, () => {
      if (expected) {
        // Revalidate confinement before following newly created directories.
        try { this.watchRoot(cwd) } catch { return }
        if (!existsSync(root)) return
      } else if (!existsSync(dir)) {
        reanchor()
      }
      this.emitChanged(cwd, '', 'root-changed')
    }, {
      root: {
        expected,
        onError: () => {
          reanchor()
          this.emitChanged(cwd, '', 'root-changed')
        },
      },
    })
  }

  private watchDirectory(
    key: string,
    changed: () => void,
    { root, recursive = false }: { root?: { expected?: string; onError: () => void }; recursive?: boolean } = {},
  ): boolean {
    try {
      const watcher = watch(key, { persistent: false, recursive }, (eventType, filename) => {
        if (filename?.includes('.apex-')) return
        if (root) {
          // Directory timestamp changes on Windows do not change the workspace list.
          if (eventType === 'change' || (filename && root.expected && filename !== root.expected)) return
        } else if (filename) {
          if (/^\.?exports(?:[\\/]|$)/i.test(filename)) return
          if (this.ignoreFileChange(join(key, filename), process.platform === 'win32' && eventType === 'change')) return
        }
        const entry = this.watchers.get(key)
        if (entry?.watcher !== watcher) return
        if (entry.timer) clearTimeout(entry.timer)
        entry.timer = setTimeout(() => {
          entry.timer = null
          if (root?.expected) this.stopWatching(key)
          changed()
        }, 180)
      })
      watcher.on('error', () => {
        if (this.watchers.get(key)?.watcher !== watcher) return
        this.stopWatching(key)
        root?.onError()
      })
      this.watchers.set(key, { watcher, timer: null })
      return true
    } catch {
      return false
    }
  }

  private stopWatching(key: string): void {
    const entry = this.watchers.get(key)
    if (!entry) return
    this.watchers.delete(key)
    if (entry.timer) clearTimeout(entry.timer)
    try { entry.watcher.close() } catch { /* ignore */ }
  }

  dispose(): void {
    clearTimeout(this.clearLocalChanges)
    this.localChanges.clear()
    for (const key of this.watchers.keys()) this.stopWatching(key)
  }
}
