import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { decodeDesignBoard, isDesignBoardFile, MAX_BOARD_BYTES, sanitizeWorkspaceManifest, type DesignBoardDocument } from 'apex-core/design'
import {
  AssetId,
  applyStudioTransaction,
  blankStudioDocument,
  decodeStudioDocument,
  decodeStudioTransaction,
  encodeStudioDocument,
  encodeStudioTransaction,
  MAX_STUDIO_BYTES,
  STUDIO_DEFAULT_SLUG,
  StudioAssetEntry,
  StudioSlug,
  studioFromLegacyDesign,
  type Actor,
  type StudioDocument,
  type StudioOp,
  type StudioTransaction,
} from 'apex-studio/core'
import * as S from 'effect/Schema'

export class StudioConflictError extends Error {
  readonly code = 'STUDIO_CONFLICT'
  constructor(
    readonly expectedSeq: number,
    readonly actualSeq: number,
  ) {
    super(`Expected studio sequence ${expectedSeq}, found ${actualSeq}`)
    this.name = 'StudioConflictError'
  }
}

export class StudioSecurityError extends Error {
  readonly code = 'STUDIO_SECURITY'
  constructor(message: string) {
    super(message)
    this.name = 'StudioSecurityError'
  }
}

type Scope = 'project' | 'global'
type Target = { cwd?: string; slug?: string }

export interface StudioSummary {
  slug: string
  name: string
  path: string
  scope: Scope
  seq: number
  nodeCount: number
  createdAt: number
  updatedAt: number
}

export interface StudioStoreOptions {
  globalRoot?: string
  compactEvery?: number
}

const MAX_OP_LOG_BYTES = 64 * 1024 * 1024
const MAX_ASSET_BYTES = 32 * 1024 * 1024
const extensions = new Map<string, string[]>([
  ['image/png', ['png']],
  ['image/jpeg', ['jpg', 'jpeg']],
  ['image/webp', ['webp']],
  ['image/gif', ['gif']],
  ['image/avif', ['avif']],
  ['image/svg+xml', ['svg']],
  ['image/bmp', ['bmp']],
  ['image/x-icon', ['ico']],
  ['application/octet-stream', ['bin']],
  ['model/gltf-binary', ['glb']],
  ['model/gltf+json', ['gltf']],
  ['font/woff', ['woff']],
  ['font/woff2', ['woff2']],
  ['font/ttf', ['ttf']],
  ['font/otf', ['otf']],
  ['video/mp4', ['mp4']],
  ['video/webm', ['webm']],
])
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const validSlug = S.is(StudioSlug.check(S.makeFilter((s) => !s.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s))))
const decodeManifest = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      name: S.optional(S.String),
      createdAt: S.optional(S.Finite),
      updatedAt: S.optional(S.Finite),
      indexed: S.optional(S.Boolean),
      frames: S.Array(S.Unknown),
    }),
  ),
)
const assetRecord = S.fromJsonString(S.Struct({ asset: StudioAssetEntry, ext: S.String }))

function assetExtension(mime: string, ext?: string) {
  const allowed = extensions.get(mime)
  if (!allowed) throw new StudioSecurityError('Unsupported asset MIME type')
  const suffix = ext === undefined ? allowed[0] : ext.replace(/^\./, '').toLowerCase()
  if (!allowed.includes(suffix)) throw new StudioSecurityError('Invalid asset extension for MIME type')
  return suffix
}

// Check one component at a time, including dangling links. Never follow a link
// to decide that a missing file is safe to create.
function child(base: string, name: string, directory = false) {
  if (!name || name === '.' || name === '..' || /[\\/:\0]/.test(name) || /[. ]$/.test(name)) throw new StudioSecurityError('Unsafe path component')
  const path = join(base, name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat) {
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) throw new StudioSecurityError('Unsafe studio path: ' + path)
    if (relative(realpathSync(base), realpathSync(path)) !== name) throw new StudioSecurityError('Path escapes its directory or aliases another entry: ' + path)
  }
  return path
}

function directoryPath(base: string, ...parts: string[]) {
  return parts.reduce((parent, part) => child(parent, part, true), base)
}

function boundedRead(path: string, limit: number) {
  if (lstatSync(path).size > limit) throw new Error('File exceeds size limit: ' + path)
  return readFileSync(path)
}

function atomicWrite(path: string, data: string | Uint8Array) {
  const temp = join(dirname(path), randomUUID() + '.tmp')
  try {
    writeFileSync(temp, data, { flag: 'wx', flush: true })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

function checkpoint(path: string, json: string) {
  const log = child(path, 'ops.ndjson')
  atomicWrite(child(path, 'studio.json'), json)
  // If interrupted here, replay skips the already checkpointed prefix.
  writeFileSync(log, '')
}

function apply(document: StudioDocument, transaction: StudioTransaction) {
  if (transaction.seq !== document.seq + 1) throw new Error('Non-contiguous studio sequence ' + transaction.seq)
  const result = applyStudioTransaction(document, transaction)
  if (result.document.meta.slug !== document.meta.slug) throw new Error('Cannot change studio slug through an operation')
  return result
}

// Only malformed JSON at EOF without a newline is a recoverable torn write.
// Preserve the original log until a successful commit, including on conflict.
function replay(snapshot: StudioDocument, log: string) {
  const bytes = existsSync(log) ? boundedRead(log, MAX_OP_LOG_BYTES) : Buffer.alloc(0)
  let studio = snapshot
  let replayedOps = 0
  let lastSeq = -1
  let offset = 0
  let line = 0
  while (offset < bytes.length) {
    line++
    const end = bytes.indexOf(10, offset)
    const raw = bytes.toString('utf8', offset, end < 0 ? bytes.length : end)
    try {
      if (end < 0 && S.decodeUnknownOption(S.fromJsonString(S.Unknown))(raw)._tag === 'None') break
      const transaction = decodeStudioTransaction(raw, { onExcessProperty: 'error' })
      if (transaction.seq <= lastSeq || (replayedOps > 0 && transaction.seq <= snapshot.seq)) throw new Error('Non-increasing studio sequence ' + transaction.seq)
      lastSeq = transaction.seq
      if (transaction.seq > snapshot.seq) {
        studio = apply(studio, transaction).document
        replayedOps++
      }
    } catch (cause) {
      throw new Error(`Corrupt ops.ndjson at line ${line}: ${String(cause)}`, { cause })
    }
    offset = end < 0 ? bytes.length : end + 1
  }
  return { studio, replayedOps, logBytes: offset, tornAt: offset < bytes.length ? offset : undefined, needsNewline: offset > 0 && bytes[offset - 1] !== 10 }
}

export class StudioStore {
  private readonly globalRoot: string
  private readonly compactEvery: number

  constructor(options: StudioStoreOptions = {}) {
    this.globalRoot = resolve(options.globalRoot ?? join(homedir(), '.apex', 'studios'))
    this.compactEvery = options.compactEvery ?? 200
    if (!Number.isSafeInteger(this.compactEvery) || this.compactEvery < 1) throw new RangeError('compactEvery must be a positive integer')
  }

  resolveRoot(cwd?: string): { root: string; scope: Scope } {
    if (cwd !== undefined) {
      if (!cwd.trim() || !lstatSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new StudioSecurityError('Invalid project directory')
      return { root: directoryPath(realpathSync(cwd), '.apex', 'studios'), scope: 'project' }
    }
    const parent = dirname(this.globalRoot)
    const base = parent === dirname(parent) ? parent : child(dirname(parent), basename(parent), true)
    return { root: child(base, basename(this.globalRoot), true), scope: 'global' }
  }

  private locate({ cwd, slug = STUDIO_DEFAULT_SLUG }: Target) {
    if (!validSlug(slug)) throw new StudioSecurityError('Invalid studio slug')
    const { root, scope } = this.resolveRoot(cwd)
    return { path: child(root, slug, true), slug, scope }
  }

  listStudios(cwd?: string): StudioSummary[] {
    const { root } = this.resolveRoot(cwd)
    if (!existsSync(root)) return []
    const summaries: StudioSummary[] = []
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const slug = entry.name
      if (!entry.isDirectory() || !validSlug(slug)) continue
      const { path, scope } = this.locate({ cwd, slug })
      if (!existsSync(child(path, 'studio.json'))) continue
      const { studio } = this.openStudio({ cwd, slug, createIfMissing: false })
      const { name, createdAt, updatedAt } = studio.meta
      summaries.push({ slug, name, path, scope, seq: studio.seq, nodeCount: Object.keys(studio.nodes).length, createdAt, updatedAt })
    }
    return summaries
  }

  private load(options: Target & { name?: string; createIfMissing?: boolean }) {
    const { path, scope, slug } = this.locate(options)
    const file = child(path, 'studio.json')
    const log = child(path, 'ops.ndjson')
    const missing = !existsSync(file)
    if (missing && options.createIfMissing === false) throw new Error('Studio does not exist: ' + slug)
    const snapshot = missing ? blankStudioDocument(slug, options.name ?? slug) : decodeStudioDocument(boundedRead(file, MAX_STUDIO_BYTES).toString('utf8'))
    if (snapshot.meta.slug !== slug) throw new StudioSecurityError('Studio snapshot slug does not match directory')
    return { path, scope, log, file, missing, snapshot, ...replay(snapshot, log) }
  }

  openStudio(options: Target & { name?: string; createIfMissing?: boolean } = {}) {
    const { studio, path, scope, replayedOps, missing, file, snapshot } = this.load(options)
    if (missing) {
      mkdirSync(path, { recursive: true })
      atomicWrite(file, encodeStudioDocument(snapshot))
    }
    return { studio, path, scope, replayedOps }
  }

  commitTransaction(options: Target & { txId?: string; undoOf?: string; actor: Actor; label: string; ops: readonly StudioOp[]; expectedSeq?: number; at?: number }) {
    const { studio, replayedOps, path, file, log, missing, snapshot, logBytes, tornAt, needsNewline } = this.load(options)
    const { expectedSeq, txId = randomUUID(), undoOf, actor, label, ops, at = Date.now() } = options
    if (expectedSeq !== undefined && expectedSeq !== studio.seq) throw new StudioConflictError(expectedSeq, studio.seq)
    const transaction = { txId, ...(undoOf !== undefined ? { undoOf } : {}), actor, label, ops, at, seq: studio.seq + 1 }
    const result = apply(studio, transaction)
    // Validate graph and byte budget before accepting a change into the log.
    const json = encodeStudioDocument(result.document)
    const line = (needsNewline ? '\n' : '') + encodeStudioTransaction(transaction) + '\n'
    if (Buffer.byteLength(line) + logBytes > MAX_OP_LOG_BYTES) {
      mkdirSync(path, { recursive: true })
      checkpoint(path, json)
      return { ...result, transaction, compacted: true }
    }
    if (missing) {
      mkdirSync(path, { recursive: true })
      atomicWrite(file, encodeStudioDocument(snapshot))
    }
    if (tornAt !== undefined) truncateSync(log, tornAt)
    appendFileSync(log, line, { flush: true })
    const compacted = replayedOps + 1 >= this.compactEvery
    if (compacted) checkpoint(path, json)
    return { ...result, transaction, compacted }
  }

  compactStudio(options: Target): StudioDocument {
    const { studio, path } = this.openStudio({ ...options, createIfMissing: false })
    checkpoint(path, encodeStudioDocument(studio))
    return studio
  }

  // Staging bytes is independent of the undoable register_asset operation.
  // A sidecar retains dimensions and the validated suffix across restarts.
  putAsset(options: Target & { bytes: Uint8Array; mime: string; ext?: string; width?: number; height?: number }) {
    const { bytes, mime, width, height } = options
    if (bytes.byteLength > MAX_ASSET_BYTES) throw new RangeError('Asset exceeds 32 MiB limit')
    const ext = assetExtension(mime, options.ext)
    const id = hash(bytes)
    const asset = StudioAssetEntry.make({ id, sha256: id, bytes: bytes.byteLength, mime, ...(width !== undefined && { width }), ...(height !== undefined && { height }) })
    const { path: studioPath } = this.openStudio(options)
    const dir = child(studioPath, 'assets', true)
    mkdirSync(dir, { recursive: true })
    const stored = this.loadAsset(dir, id)
    if (stored) {
      if (stored.asset.mime !== mime) throw new Error('Asset already stored with different MIME type')
      return { asset: stored.asset, path: stored.path, deduplicated: true }
    }
    const path = child(dir, id + '.' + ext)
    const deduplicated = existsSync(path)
    if (deduplicated) {
      if (hash(boundedRead(path, MAX_ASSET_BYTES)) !== id) throw new Error('Asset digest mismatch')
    } else atomicWrite(path, bytes)
    atomicWrite(child(dir, id + '.meta.json'), S.encodeSync(assetRecord)({ asset, ext }))
    return { asset, path, deduplicated }
  }

  private loadAsset(dir: string, id: string) {
    const record = child(dir, id + '.meta.json')
    if (!existsSync(record)) return null
    const { asset, ext } = S.decodeUnknownSync(assetRecord)(boundedRead(record, 4096).toString('utf8'))
    if (asset.id !== id || asset.sha256 !== id) throw new StudioSecurityError('Invalid asset metadata')
    const path = child(dir, id + '.' + assetExtension(asset.mime, ext))
    if (!existsSync(path)) return null
    const bytes = boundedRead(path, MAX_ASSET_BYTES)
    if (bytes.length !== asset.bytes || hash(bytes) !== id) throw new Error('Asset digest mismatch')
    return { asset, bytes, path }
  }

  readAsset(options: Target & { assetId: string }): { asset: StudioAssetEntry; bytes: Buffer } | null {
    const { assetId } = options
    if (!S.is(AssetId)(assetId) || assetId.includes('..')) throw new StudioSecurityError('Invalid asset ID')
    const { path } = this.locate(options)
    const dir = child(path, 'assets', true)
    if (!existsSync(dir)) return null
    const { studio } = this.openStudio({ ...options, createIfMissing: false })
    const entry = Object.hasOwn(studio.assets, assetId) ? studio.assets[assetId] : undefined
    const id = entry?.sha256 ?? assetId
    if (!/^[a-f0-9]{64}$/.test(id)) return null
    const stored = this.loadAsset(dir, id)
    if (stored && entry && (entry.bytes !== stored.asset.bytes || entry.mime !== stored.asset.mime)) throw new Error('Registered asset metadata mismatch')
    return stored && { asset: entry ?? stored.asset, bytes: stored.bytes }
  }

  importLegacyDesign({ cwd, designDir, targetSlug }: { cwd?: string; designDir: string; targetSlug?: string }) {
    const { root } = this.resolveRoot(cwd)
    const designs = child(dirname(root), 'designs', true)
    const source = resolve(cwd ?? '.', designDir)
    if (!designDir.trim() || !existsSync(designs) || !existsSync(dirname(source)) || relative(realpathSync(dirname(source)), realpathSync(designs)) !== '')
      throw new StudioSecurityError('Expected a workspace inside .apex/designs')
    const dir = child(designs, basename(source), true)
    const file = child(dir, 'workspace.json')
    if (!existsSync(file)) throw new StudioSecurityError('Missing legacy design workspace')
    const { slug, path } = this.locate({ cwd, slug: targetSlug ?? basename(dir) })
    if (existsSync(path)) throw new Error('Studio already exists: ' + slug)
    const raw = decodeManifest(boundedRead(file, 2 * 1024 * 1024).toString('utf8'))
    const manifest = sanitizeWorkspaceManifest(raw, basename(dir))
    if (manifest.frames.length !== raw.frames.length) throw new StudioSecurityError('Invalid or duplicate design frame')
    const boardsByFile: Record<string, DesignBoardDocument> = {}
    const files = new Set([...manifest.frames.map((frame) => frame.file), ...readdirSync(dir).filter(isDesignBoardFile)])
    for (const fileName of files) {
      const parts = fileName.split('/')
      const name = parts.pop()!
      const sourceFile = child(directoryPath(dir, ...parts), name)
      if (isDesignBoardFile(fileName)) boardsByFile[fileName] = decodeDesignBoard(boundedRead(sourceFile, MAX_BOARD_BYTES).toString('utf8'))
    }
    const document = studioFromLegacyDesign({ slug, manifest, boardsByFile })
    mkdirSync(path, { recursive: true })
    atomicWrite(child(path, 'studio.json'), encodeStudioDocument(document))
    return { document, path }
  }

  deleteStudio(options: { cwd?: string; slug: string }): boolean {
    if (!validSlug(options.slug)) throw new StudioSecurityError('Deletion requires an explicit studio slug')
    const { path } = this.locate(options)
    if (!existsSync(path)) return false
    rmSync(path, { recursive: true })
    return true
  }
}
