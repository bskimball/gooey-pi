import { randomBytes } from 'node:crypto'
import { type FileHandle, open, realpath, stat as fileStat } from 'node:fs/promises'
import { extname, isAbsolute, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import type { Session } from 'electron'
import type { WorkspaceMediaAsset, WorkspaceVideoMimeType } from 'apex-core/types/api'
import { isPathWithin, requireString } from 'apex-core/validation'
import type { ProjectService } from './projects'

export const WORKSPACE_MEDIA_SCHEME = 'apex-media'
export const MAX_WORKSPACE_MEDIA_BYTES = 200 * 1024 * 1024
export const DEFAULT_MAX_WORKSPACE_MEDIA_TOKENS = 128

const MEDIA_MIME_BY_EXTENSION: Readonly<Record<string, WorkspaceVideoMimeType>> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
}

const MP4_BOX_TYPES = new Set(['ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide'])
const QUICKTIME_BOX_TYPES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot', 'junk', 'pict'])

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
}

export interface WorkspaceMediaOwner {
  id: number
  session?: Session | null
  isDestroyed?(): boolean
  getURL?(): string
  mainFrame?: { url?: string } | null
  once?(event: 'destroyed', listener: () => void): unknown
}

export interface OwnerIssuanceGeneration {
  ownerWebContentsId: number
  ownerGeneration: number
  clearGeneration: number
  sessionGeneration: number
}

export interface RegisteredWorkspaceMedia {
  token: string
  filePath: string
  realPath: string
  workspaceRoot: string
  mimeType: WorkspaceVideoMimeType
  dev: bigint
  ino: bigint
  size: number
  mtimeMs: number
  mtimeNs: bigint
  ownerWebContentsId: number
  owner: WorkspaceMediaOwner
  authorizeWorkspace?: (cwd: string) => Promise<string>
  session: Session | null
  createdAt: number
}

export interface WorkspaceMediaProtocolOptions {
  session?: Session | null
  maxBytes?: number
  trustedRendererUrl?: string | (() => string)
  authorizeWorkspace?: (cwd: string) => Promise<string>
}

export function workspaceMediaUrl(token: string): string {
  return `${WORKSPACE_MEDIA_SCHEME}://asset/${token}`
}

export function parseWorkspaceMediaToken(rawUrl: string): string | null {
  if (rawUrl.length > 512) return null
  try {
    const url = new URL(rawUrl)
    if (
      url.protocol !== `${WORKSPACE_MEDIA_SCHEME}:` ||
      url.hostname !== 'asset' ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return null
    }
    const match = /^\/([A-Za-z0-9_-]{16,128})$/.exec(url.pathname)
    return match ? match[1] : null
  } catch {
    return null
  }
}

/**
 * Extracts a canonical origin string for standard web URLs (`http:`, `https:`),
 * privileged custom Electron schemes (`prime-work://app`, `apex-app://...`),
 * and local `file://` renderer URLs. Rejects opaque/null/data/about/blob URLs.
 */
export function canonicalMediaOrigin(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return null
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    if (protocol === 'about:' || protocol === 'blob:' || protocol === 'data:' || protocol === 'javascript:') {
      return null
    }
    if (protocol === 'file:') {
      return `file://${parsed.pathname}`
    }
    if (parsed.origin && parsed.origin !== 'null') {
      return parsed.origin.toLowerCase()
    }
    if (parsed.host) {
      return `${protocol}//${parsed.host.toLowerCase()}`
    }
    return null
  } catch {
    return null
  }
}

export function hasValidVideoMagicBytes(mimeType: WorkspaceVideoMimeType, header: Uint8Array): boolean {
  if (mimeType === 'video/webm') {
    return (
      header.length >= 4 &&
      header[0] === 0x1a &&
      header[1] === 0x45 &&
      header[2] === 0xdf &&
      header[3] === 0xa3
    )
  }
  if (header.length < 8) return false
  const boxSize = ((header[0] << 24) | (header[1] << 16) | (header[2] << 8) | header[3]) >>> 0
  if (boxSize !== 0 && boxSize !== 1 && boxSize < 8) return false
  const fourcc = String.fromCharCode(header[4], header[5], header[6], header[7])
  return mimeType === 'video/quicktime' ? QUICKTIME_BOX_TYPES.has(fourcc) : MP4_BOX_TYPES.has(fourcc)
}

function normalizeMediaPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.startsWith('file:')) {
    try {
      return fileURLToPath(trimmed)
    } catch {
      throw new Error('The media URL is not a valid local file URL.')
    }
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed) && !/^[a-z]:[\\/]/i.test(trimmed)) {
    throw new Error('Remote or non-file media URLs are not supported.')
  }
  const withoutHashOrQuery = trimmed.replace(/[?#].*$/, '')
  try {
    const decoded = decodeURIComponent(withoutHashOrQuery)
    if (decoded.includes('\0')) throw new Error('The media path contains a NUL byte.')
    return decoded
  } catch (error) {
    if (error instanceof Error && error.message.includes('NUL')) throw error
    return withoutHashOrQuery
  }
}

/**
 * Capability-scoped LRU token registry mapping opaque `apex-media://asset/<token>`
 * URLs to authorized workspace media files bound to an owning renderer WebContents,
 * Electron Session, and validated file identity (`dev`/`ino`).
 * Raw filesystem paths are never accepted by the protocol.
 */
export class WorkspaceMediaRegistry {
  private readonly maxTokens: number
  private readonly entries = new Map<string, RegisteredWorkspaceMedia>()
  private readonly watchedOwners = new WeakSet<object>()
  private readonly ownerGenerations = new Map<number, number>()
  private readonly sessionGenerations = new WeakMap<Session, number>()
  private clearGeneration = 0
  private disposed = false

  constructor(options?: { maxTokens?: number }) {
    const limit = options?.maxTokens ?? DEFAULT_MAX_WORKSPACE_MEDIA_TOKENS
    this.maxTokens = Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_MAX_WORKSPACE_MEDIA_TOKENS
  }

  get size(): number {
    return this.entries.size
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  ownerGeneration(webContentsId: number): number {
    return this.ownerGenerations.get(webContentsId) ?? 0
  }

  captureOwnerGeneration(owner: WorkspaceMediaOwner): OwnerIssuanceGeneration {
    if (this.disposed) {
      throw new Error('Workspace media registry has been disposed.')
    }
    if (owner.isDestroyed?.()) {
      throw new Error('Workspace media owner has been destroyed.')
    }
    return {
      ownerWebContentsId: owner.id,
      ownerGeneration: this.ownerGenerations.get(owner.id) ?? 0,
      clearGeneration: this.clearGeneration,
      sessionGeneration: owner.session ? (this.sessionGenerations.get(owner.session) ?? 0) : 0,
    }
  }

  isGenerationCurrent(owner: WorkspaceMediaOwner, captured: OwnerIssuanceGeneration): boolean {
    if (this.disposed || owner.isDestroyed?.()) return false
    if (owner.id !== captured.ownerWebContentsId) return false
    if ((this.ownerGenerations.get(owner.id) ?? 0) !== captured.ownerGeneration) return false
    if (this.clearGeneration !== captured.clearGeneration) return false
    const currentSessionGen = owner.session ? (this.sessionGenerations.get(owner.session) ?? 0) : 0
    return currentSessionGen === captured.sessionGeneration
  }

  issue(input: {
    realPath: string
    workspaceRoot: string
    mimeType: WorkspaceVideoMimeType
    dev: bigint
    ino: bigint
    size: number
    mtimeMs: number
    mtimeNs: bigint
    owner: WorkspaceMediaOwner
    authorizeWorkspace?: (cwd: string) => Promise<string>
    generation?: OwnerIssuanceGeneration
  }): string {
    if (this.disposed) {
      throw new Error('Workspace media registry has been disposed.')
    }
    if (input.owner.isDestroyed?.()) {
      throw new Error('Workspace media owner has been destroyed.')
    }
    if (input.generation && !this.isGenerationCurrent(input.owner, input.generation)) {
      throw new Error('Workspace media owner was revoked before resolution completed.')
    }

    const targetSession = input.owner.session ?? null
    for (const [existingToken, existing] of this.entries) {
      if (
        existing.ownerWebContentsId === input.owner.id &&
        existing.realPath === input.realPath &&
        existing.workspaceRoot === input.workspaceRoot &&
        existing.mimeType === input.mimeType &&
        existing.session === targetSession
      ) {
        if (existing.dev === input.dev && existing.ino === input.ino) {
          existing.size = input.size
          existing.mtimeMs = input.mtimeMs
          existing.mtimeNs = input.mtimeNs
          existing.owner = input.owner
          if (input.authorizeWorkspace) existing.authorizeWorkspace = input.authorizeWorkspace
          this.entries.delete(existingToken)
          this.entries.set(existingToken, existing)
          return existingToken
        }
        // File at the same path was replaced; revoke the stale capability token.
        this.entries.delete(existingToken)
      }
    }
    while (this.entries.size >= this.maxTokens) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
    const token = randomBytes(24).toString('base64url')
    this.entries.set(token, {
      token,
      filePath: input.realPath,
      realPath: input.realPath,
      workspaceRoot: input.workspaceRoot,
      mimeType: input.mimeType,
      dev: input.dev,
      ino: input.ino,
      size: input.size,
      mtimeMs: input.mtimeMs,
      mtimeNs: input.mtimeNs,
      ownerWebContentsId: input.owner.id,
      owner: input.owner,
      authorizeWorkspace: input.authorizeWorkspace,
      session: targetSession,
      createdAt: Date.now(),
    })
    return token
  }

  attachOwnerLifecycle(owner: WorkspaceMediaOwner): void {
    if (!owner.once || this.watchedOwners.has(owner)) return
    this.watchedOwners.add(owner)
    owner.once('destroyed', () => {
      this.revokeOwner(owner.id)
    })
  }

  get(token: string, expectedSession?: Session | null): RegisteredWorkspaceMedia | undefined {
    if (this.disposed) return undefined
    const entry = this.entries.get(token)
    if (!entry) return undefined
    if (entry.owner.isDestroyed?.()) {
      this.revokeOwner(entry.ownerWebContentsId)
      return undefined
    }
    if (expectedSession !== undefined) {
      if (entry.session !== expectedSession) return undefined
      if (entry.owner.session !== undefined && entry.owner.session !== expectedSession) return undefined
    }
    this.entries.delete(token)
    this.entries.set(token, entry)
    return entry
  }

  revokeToken(token: string): boolean {
    return this.entries.delete(token)
  }

  revokeOwner(webContentsId: number): number {
    this.ownerGenerations.set(webContentsId, (this.ownerGenerations.get(webContentsId) ?? 0) + 1)
    let removed = 0
    for (const [token, entry] of this.entries) {
      if (entry.ownerWebContentsId === webContentsId) {
        this.entries.delete(token)
        removed += 1
      }
    }
    return removed
  }

  revokeSession(targetSession: Session): number {
    this.sessionGenerations.set(targetSession, (this.sessionGenerations.get(targetSession) ?? 0) + 1)
    let removed = 0
    for (const [token, entry] of this.entries) {
      if (entry.session === targetSession) {
        this.entries.delete(token)
        removed += 1
      }
    }
    return removed
  }

  clear(): void {
    this.clearGeneration += 1
    this.entries.clear()
  }

  dispose(): void {
    this.disposed = true
    this.clearGeneration += 1
    this.entries.clear()
  }
}

/**
 * Authorizes a local workspace video file, checks containment, symlink realpath,
 * extension, file size, file identity (`dev`/`ino`), and container magic bytes,
 * and mints an opaque `apex-media://asset/<token>` capability URL bound to the
 * requesting renderer.
 */
export async function resolveWorkspaceMedia(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  registry: WorkspaceMediaRegistry,
  owner: WorkspaceMediaOwner,
  cwdValue: unknown,
  pathValue: unknown,
  options?: { maxBytes?: number; isOwnerAuthorized?: () => boolean },
): Promise<WorkspaceMediaAsset> {
  if (options?.isOwnerAuthorized && !options.isOwnerAuthorized()) {
    throw new Error('Workspace media owner is not authorized.')
  }
  const generation = registry.captureOwnerGeneration(owner)
  registry.attachOwnerLifecycle(owner)

  const maxBytes = options?.maxBytes ?? MAX_WORKSPACE_MEDIA_BYTES
  const cwd = await projects.authorizeCwd(requireString(cwdValue, 'workspace', { min: 1, max: 4096 }))
  const requested = normalizeMediaPath(requireString(pathValue, 'media path', { min: 1, max: 4096 }))
  if (!requested) throw new Error('The media path is empty.')
  const candidate = isAbsolute(requested) ? requested : resolve(cwd, requested)
  if (!isPathWithin(cwd, candidate)) throw new Error('The media path is outside the active workspace.')
  const resolvedPath = await realpath(candidate)
  if (!isPathWithin(cwd, resolvedPath)) throw new Error('The media path resolves outside the active workspace.')
  const mimeType = MEDIA_MIME_BY_EXTENSION[extname(resolvedPath).toLowerCase()]
  if (!mimeType) throw new Error('Unsupported workspace media extension.')
  if (!(await fileStat(resolvedPath)).isFile()) throw new Error('The media path is not a regular file.')

  const file = await open(resolvedPath, 'r')
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile()) throw new Error('The media path is not a regular file.')
    if (stat.size <= 0n) throw new Error('The workspace media file is empty.')
    if (stat.size > BigInt(maxBytes)) throw new Error('The workspace media file is too large to stream.')
    const header = Buffer.alloc(16)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (!hasValidVideoMagicBytes(mimeType, header.subarray(0, bytesRead))) {
      throw new Error('The workspace media file header does not match its extension.')
    }
    if (options?.isOwnerAuthorized && !options.isOwnerAuthorized()) {
      throw new Error('Workspace media owner was revoked before resolution completed.')
    }
    if (!registry.isGenerationCurrent(owner, generation)) {
      throw new Error('Workspace media owner was revoked before resolution completed.')
    }
    const size = Number(stat.size)
    const token = registry.issue({
      realPath: resolvedPath,
      workspaceRoot: cwd,
      mimeType,
      dev: stat.dev,
      ino: stat.ino,
      size,
      mtimeMs: Number(stat.mtimeMs),
      mtimeNs: stat.mtimeNs,
      owner,
      authorizeWorkspace: (root) => projects.authorizeCwd(root),
      generation,
    })
    return {
      type: 'video',
      url: workspaceMediaUrl(token),
      mimeType,
      size,
    }
  } finally {
    await file.close().catch(() => undefined)
  }
}

export type ByteRangeParseResult = { start: number; end: number } | 'unsatisfiable' | 'invalid' | 'ignore'

export function parseByteRange(rangeHeader: string, totalSize: number): ByteRangeParseResult {
  const trimmed = rangeHeader.trim()
  const eqIndex = trimmed.indexOf('=')
  if (eqIndex <= 0) return 'ignore'
  const unit = trimmed.slice(0, eqIndex).trim().toLowerCase()
  // RFC 9110 §14.2: ignore unknown Range units rather than returning 416.
  if (unit !== 'bytes') return 'ignore'
  if (totalSize <= 0) return 'unsatisfiable'
  const match = /^(\d*)-(\d*)$/.exec(trimmed.slice(eqIndex + 1).trim())
  if (!match) return 'invalid'
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return 'invalid'
  if (!rawStart) {
    const suffixLength = Number(rawEnd)
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return 'unsatisfiable'
    const start = Math.max(0, totalSize - suffixLength)
    return { start, end: totalSize - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) return 'unsatisfiable'
  if (!rawEnd) return { start, end: totalSize - 1 }
  const parsedEnd = Number(rawEnd)
  if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) return 'unsatisfiable'
  return { start, end: Math.min(parsedEnd, totalSize - 1) }
}

function errorResponse(
  method: string,
  status: number,
  body: string,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(method === 'HEAD' ? null : body, {
    status,
    headers: {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': 'text/plain; charset=utf-8',
      ...extraHeaders,
    },
  })
}

function createFileHandleResponseBody(fh: FileHandle, start: number, end: number): BodyInit {
  const nodeStream = fh.createReadStream({ start, end, autoClose: true })
  nodeStream.once('close', () => {
    void fh.close().catch(() => undefined)
  })
  try {
    return Readable.toWeb(nodeStream) as unknown as BodyInit
  } catch (error) {
    nodeStream.destroy()
    throw error
  }
}

function resolveTrustedRendererUrl(option: WorkspaceMediaProtocolOptions['trustedRendererUrl']): string | undefined {
  if (typeof option === 'function') return option()
  return option
}

function extractRequestReferer(request: Pick<Request, 'url' | 'method' | 'headers'> & { referrer?: string }): string | null {
  const headerReferer = request.headers.get('referer')
  if (headerReferer !== null) return headerReferer
  if (typeof request.referrer === 'string' && request.referrer !== '' && request.referrer !== 'about:client') {
    return request.referrer
  }
  return null
}

function validateRequestOrigin(
  request: Pick<Request, 'url' | 'method' | 'headers'> & { referrer?: string },
  entry: RegisteredWorkspaceMedia,
  registry: WorkspaceMediaRegistry,
  options?: WorkspaceMediaProtocolOptions,
): { ok: true; corsHeaders: Record<string, string> } | { ok: false } {
  const trustedUrlRaw = resolveTrustedRendererUrl(options?.trustedRendererUrl)
  const trustedOrigin = canonicalMediaOrigin(trustedUrlRaw)
  const ownerUrl = entry.owner.getURL?.()
  const ownerOrigin = canonicalMediaOrigin(ownerUrl)
  const ownerMainFrameUrl = entry.owner.mainFrame?.url
  const ownerMainFrameOrigin = canonicalMediaOrigin(ownerMainFrameUrl)

  if (options?.trustedRendererUrl !== undefined && trustedOrigin === null && ownerOrigin === null) {
    return { ok: false }
  }

  if (trustedOrigin !== null) {
    if ((ownerUrl && ownerOrigin !== trustedOrigin) || (ownerMainFrameUrl && ownerMainFrameOrigin !== trustedOrigin)) {
      registry.revokeOwner(entry.ownerWebContentsId)
      return { ok: false }
    }
  }

  const expectedOrigin = trustedOrigin ?? ownerOrigin
  const rawOrigin = request.headers.get('origin')
  const rawReferer = extractRequestReferer(request)
  const hasOrigin = rawOrigin !== null
  const hasReferer = rawReferer !== null && rawReferer.trim() !== '' && rawReferer !== 'about:client'

  if (expectedOrigin !== null) {
    if (hasOrigin) {
      const reqOrigin = canonicalMediaOrigin(rawOrigin)
      if (!reqOrigin || reqOrigin !== expectedOrigin) return { ok: false }
    }
    if (hasReferer) {
      const refOrigin = canonicalMediaOrigin(rawReferer)
      if (!refOrigin || refOrigin !== expectedOrigin) return { ok: false }
    }
    if (!hasOrigin && !hasReferer && !expectedOrigin.startsWith('file://')) {
      return { ok: false }
    }
  } else if (hasOrigin && canonicalMediaOrigin(rawOrigin) === null) {
    return { ok: false }
  }

  const corsHeaders: Record<string, string> =
    hasOrigin && expectedOrigin && !expectedOrigin.startsWith('file://')
      ? {
          'Access-Control-Allow-Origin': expectedOrigin,
          'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
          Vary: 'Origin',
        }
      : {}

  return { ok: true, corsHeaders }
}

export async function workspaceMediaProtocolResponse(
  request: Pick<Request, 'url' | 'method' | 'headers'> & { referrer?: string },
  registry: WorkspaceMediaRegistry,
  options?: WorkspaceMediaProtocolOptions,
): Promise<Response> {
  const method = request.method.toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    return errorResponse(method, 405, 'Method not allowed', { Allow: 'GET, HEAD' })
  }
  const token = parseWorkspaceMediaToken(request.url)
  if (!token) {
    return errorResponse(method, 400, 'Invalid workspace media request')
  }
  const entry = registry.get(token, options?.session)
  if (!entry) {
    return errorResponse(method, 404, 'Workspace media unavailable')
  }
  if (entry.owner.isDestroyed?.()) {
    registry.revokeOwner(entry.ownerWebContentsId)
    return errorResponse(method, 404, 'Workspace media unavailable')
  }

  const originCheck = validateRequestOrigin(request, entry, registry, options)
  if (!originCheck.ok) {
    return errorResponse(method, 403, 'Workspace media origin is not authorized')
  }
  const { corsHeaders } = originCheck

  // Re-verify workspace authorization and canonical containment before opening.
  const authorizeWorkspace = options?.authorizeWorkspace ?? entry.authorizeWorkspace
  let authorizedRoot = entry.workspaceRoot
  if (authorizeWorkspace) {
    try {
      authorizedRoot = await authorizeWorkspace(entry.workspaceRoot)
    } catch {
      registry.revokeToken(entry.token)
      return errorResponse(method, 403, 'Workspace media authorization revoked')
    }
  }

  let currentRealPath: string
  try {
    currentRealPath = await realpath(entry.realPath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      return errorResponse(method, 404, 'Workspace media unavailable')
    }
    registry.revokeToken(entry.token)
    return errorResponse(method, 403, 'Workspace media unavailable')
  }
  if (
    currentRealPath !== entry.realPath ||
    !isPathWithin(authorizedRoot, currentRealPath) ||
    !isPathWithin(entry.workspaceRoot, currentRealPath)
  ) {
    registry.revokeToken(entry.token)
    return errorResponse(method, 403, 'Workspace media path changed')
  }

  const maxBytes = options?.maxBytes ?? MAX_WORKSPACE_MEDIA_BYTES
  let fh: FileHandle
  try {
    fh = await open(currentRealPath, 'r')
  } catch {
    return errorResponse(method, 404, 'Workspace media unavailable')
  }

  let transferOwnership = false
  try {
    const stat = await fh.stat({ bigint: true })
    if (!stat.isFile()) {
      registry.revokeToken(entry.token)
      return errorResponse(method, 403, 'Workspace media unavailable')
    }
    if (stat.dev !== entry.dev || stat.ino !== entry.ino) {
      registry.revokeToken(entry.token)
      return errorResponse(method, 403, 'Workspace media file was replaced')
    }
    if (stat.size <= 0n || stat.size > BigInt(maxBytes)) {
      return errorResponse(method, 404, 'Workspace media unavailable')
    }
    const size = Number(stat.size)

    // Re-verify container magic bytes directly on the opened descriptor if modified.
    if (size !== entry.size || stat.mtimeNs !== entry.mtimeNs || Number(stat.mtimeMs) !== entry.mtimeMs) {
      const header = Buffer.alloc(16)
      const { bytesRead } = await fh.read(header, 0, header.length, 0)
      if (!hasValidVideoMagicBytes(entry.mimeType, header.subarray(0, bytesRead))) {
        registry.revokeToken(entry.token)
        return errorResponse(method, 403, 'Workspace media file header is invalid')
      }
      entry.size = size
      entry.mtimeMs = Number(stat.mtimeMs)
      entry.mtimeNs = stat.mtimeNs
    }

    // Revalidate token membership, owner liveness, session, and origin after async awaits.
    const currentEntry = registry.get(token, options?.session)
    if (!currentEntry || currentEntry !== entry || entry.owner.isDestroyed?.()) {
      if (entry.owner.isDestroyed?.()) registry.revokeOwner(entry.ownerWebContentsId)
      return errorResponse(method, 404, 'Workspace media unavailable')
    }
    const finalOriginCheck = validateRequestOrigin(request, entry, registry, options)
    if (!finalOriginCheck.ok) {
      return errorResponse(method, 403, 'Workspace media origin is not authorized')
    }

    // RFC 9110 §14.2: HEAD must ignore Range and return 200 with full representation headers and empty body.
    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          ...BASE_SECURITY_HEADERS,
          ...corsHeaders,
          'Content-Type': entry.mimeType,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(size),
        },
      })
    }

    const rangeHeader = request.headers.get('range')
    if (rangeHeader !== null) {
      const parsed = parseByteRange(rangeHeader, size)
      if (parsed === 'invalid' || parsed === 'unsatisfiable') {
        return errorResponse(method, 416, 'Range Not Satisfiable', {
          ...corsHeaders,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes */${size}`,
        })
      }
      if (parsed !== 'ignore') {
        const { start, end } = parsed
        const contentLength = end - start + 1
        const body = createFileHandleResponseBody(fh, start, end)
        transferOwnership = true
        return new Response(body, {
          status: 206,
          headers: {
            ...BASE_SECURITY_HEADERS,
            ...corsHeaders,
            'Content-Type': entry.mimeType,
            'Accept-Ranges': 'bytes',
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Content-Length': String(contentLength),
          },
        })
      }
    }

    const body = createFileHandleResponseBody(fh, 0, size - 1)
    transferOwnership = true
    return new Response(body, {
      status: 200,
      headers: {
        ...BASE_SECURITY_HEADERS,
        ...corsHeaders,
        'Content-Type': entry.mimeType,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(size),
      },
    })
  } finally {
    if (!transferOwnership) {
      await fh.close().catch(() => undefined)
    }
  }
}

export function installWorkspaceMediaProtocol(
  targetSession: Session,
  registry: WorkspaceMediaRegistry,
  options?: Omit<WorkspaceMediaProtocolOptions, 'session'>,
): void {
  targetSession.protocol.handle(WORKSPACE_MEDIA_SCHEME, (request) =>
    workspaceMediaProtocolResponse(request, registry, { ...options, session: targetSession }),
  )
}
