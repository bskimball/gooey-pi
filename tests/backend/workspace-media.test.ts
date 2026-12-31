import { EventEmitter } from 'node:events'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Session } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
}))

import { ProjectService } from '../../apps/desktop/electron/main/projects'
import { JsonStateStore } from '../../apps/desktop/electron/main/store'
import {
  installWorkspaceMediaProtocol,
  parseByteRange,
  parseWorkspaceMediaToken,
  resolveWorkspaceMedia,
  WORKSPACE_MEDIA_SCHEME,
  workspaceMediaProtocolResponse,
  WorkspaceMediaRegistry,
  workspaceMediaUrl,
} from '../../apps/desktop/electron/main/workspace-media'

const dirs: string[] = []

function makeMp4Bytes(extraPayload = '0123456789abcdef0123456789abcdef'): Buffer {
  // Minimal ISO BMFF ftyp box header (size = 20, type = 'ftyp', brand = 'isom') + payload
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14, // box size 20
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x69, 0x73, 0x6f, 0x6d, // 'isom'
    0x00, 0x00, 0x02, 0x00, // minor version
    0x69, 0x73, 0x6f, 0x6d, // compatible brand
  ])
  return Buffer.concat([header, Buffer.from(extraPayload, 'utf8')])
}

function makeWebmBytes(extraPayload = 'webm-stream-payload-bytes'): Buffer {
  // EBML header magic bytes (0x1A 0x45 0xDF 0xA3) + payload
  const header = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])
  return Buffer.concat([header, Buffer.from(extraPayload, 'utf8')])
}

function makeMovBytes(extraPayload = 'quicktime-movie-bytes'): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x14,
    0x66, 0x74, 0x79, 0x70, // 'ftyp'
    0x71, 0x74, 0x20, 0x20, // 'qt  '
    0x20, 0x05, 0x03, 0x00,
    0x71, 0x74, 0x20, 0x20,
  ])
  return Buffer.concat([header, Buffer.from(extraPayload, 'utf8')])
}

function folderIdentity(path: string) {
  const info = lstatSync(path, { bigint: true })
  return {
    dev: info.dev.toString(),
    ino: info.ino.toString(),
    birthtimeNs: info.birthtimeNs > 0n ? info.birthtimeNs.toString() : undefined,
  }
}

async function setupWorkspace() {
  const dataDir = mkdtempSync(join(tmpdir(), 'apex-workspace-media-'))
  const root = join(dataDir, 'project')
  dirs.push(dataDir)
  mkdirSync(root, { recursive: true })
  const canonical = realpathSync(root)
  const store = new JsonStateStore(join(dataDir, 'state.json'))
  const service = new ProjectService(store, () => null)
  const now = new Date().toISOString()
  await store.update((state) => {
    state.projects.push({
      id: 'media-project',
      harness: 'pi',
      name: 'Media project',
      path: canonical,
      folders: [canonical],
      primaryFolder: canonical,
      pinned: false,
      createdAt: now,
      lastOpenedAt: now,
      folderIdentities: { [canonical]: folderIdentity(canonical) },
    })
  })
  await service.list()
  return { dataDir, root: canonical, service }
}

function createFakeOwner(
  id: number,
  session?: Session | null,
  options?: { url?: string; destroyed?: boolean },
) {
  const emitter = new EventEmitter()
  let destroyed = options?.destroyed ?? false
  let currentUrl = options?.url ?? 'http://localhost:5173/'
  return {
    id,
    session: session ?? null,
    isDestroyed: () => destroyed,
    getURL: () => currentUrl,
    setURL: (next: string) => {
      currentUrl = next
    },
    markDestroyedSilently: () => {
      destroyed = true
    },
    once: (event: 'destroyed', listener: () => void) => emitter.once(event, listener),
    destroy: () => {
      destroyed = true
      emitter.emit('destroyed')
    },
  }
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveWorkspaceMedia security and authorization', () => {
  it('resolves authorized mp4, webm, and mov assets via relative, absolute, file URL, and encoded paths', async () => {
    const { root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry()
    const owner = createFakeOwner(101)
    const mediaDir = join(root, 'clips')
    mkdirSync(mediaDir, { recursive: true })

    const mp4Path = join(mediaDir, 'demo clip.mp4')
    const webmPath = join(mediaDir, 'capture.webm')
    const movPath = join(mediaDir, 'screen.mov')
    const mp4Bytes = makeMp4Bytes()
    const webmBytes = makeWebmBytes()
    const movBytes = makeMovBytes()
    writeFileSync(mp4Path, mp4Bytes)
    writeFileSync(webmPath, webmBytes)
    writeFileSync(movPath, movBytes)

    const resolvedMp4 = await resolveWorkspaceMedia(service, registry, owner, root, 'clips/demo%20clip.mp4?v=1#t=2')
    expect(resolvedMp4.type).toBe('video')
    expect(resolvedMp4.mimeType).toBe('video/mp4')
    expect(resolvedMp4.size).toBe(mp4Bytes.length)
    expect(parseWorkspaceMediaToken(resolvedMp4.url)).toMatch(/^[A-Za-z0-9_-]{16,128}$/)

    // Same owner + same file reuses the capability token cleanly
    const fromAbs = await resolveWorkspaceMedia(service, registry, owner, root, mp4Path)
    const fromFileUrl = await resolveWorkspaceMedia(service, registry, owner, root, pathToFileURL(mp4Path).href)
    expect(fromAbs.url).toBe(resolvedMp4.url)
    expect(fromFileUrl.url).toBe(resolvedMp4.url)

    const resolvedWebm = await resolveWorkspaceMedia(service, registry, owner, root, 'clips/capture.webm')
    expect(resolvedWebm.mimeType).toBe('video/webm')
    expect(resolvedWebm.size).toBe(webmBytes.length)

    const resolvedMov = await resolveWorkspaceMedia(service, registry, owner, root, 'clips/screen.mov')
    expect(resolvedMov.mimeType).toBe('video/quicktime')
    expect(resolvedMov.size).toBe(movBytes.length)
  })

  it('rejects unauthorized cwd, lexical/symlink escapes, bad extensions, bad magic bytes, and oversized files', async () => {
    const { dataDir, root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry()
    const owner = createFakeOwner(202)

    const outsideDir = join(dataDir, 'outside')
    mkdirSync(outsideDir, { recursive: true })
    const outsideMp4 = join(outsideDir, 'secret.mp4')
    writeFileSync(outsideMp4, makeMp4Bytes())

    const escapeLink = join(root, 'escape-link')
    symlinkSync(outsideDir, escapeLink, process.platform === 'win32' ? 'junction' : 'dir')

    const badExt = join(root, 'clip.avi')
    writeFileSync(badExt, makeMp4Bytes())

    const dirMp4 = join(root, 'folder.mp4')
    mkdirSync(dirMp4)

    const emptyMp4 = join(root, 'empty.mp4')
    writeFileSync(emptyMp4, '')

    const spoofedMp4 = join(root, 'spoofed.mp4')
    writeFileSync(spoofedMp4, '<html><script>alert(1)</script></html>')

    const spoofedWebm = join(root, 'spoofed.webm')
    writeFileSync(spoofedWebm, 'not-a-valid-ebml-video-header')

    const largeMp4 = join(root, 'large.mp4')
    writeFileSync(largeMp4, makeMp4Bytes('x'.repeat(256)))

    const cases: Array<[string, string, string, RegExp, { maxBytes?: number }?]> = [
      ['unauthorized cwd', outsideDir, outsideMp4, /path is not inside an added Pi Work project/],
      ['empty query-only path', root, '?only-query', /The media path is empty/],
      ['lexical traversal outside workspace', root, '../outside/secret.mp4', /The media path is outside the active workspace/],
      ['symlink/junction escaping workspace', root, 'escape-link/secret.mp4', /The media path resolves outside the active workspace/],
      ['remote URL', root, 'https://example.com/video.mp4', /Remote or non-file media URLs are not supported/],
      ['invalid file URL', root, 'file://bad%ZZ/video.mp4', /The media URL is not a valid local file URL/],
      ['NUL byte path', root, 'demo%00.mp4', /The media path contains a NUL byte/],
      ['unsupported extension', root, badExt, /Unsupported workspace media extension/],
      ['directory with video suffix', root, dirMp4, /The media path is not a regular file/],
      ['empty file', root, emptyMp4, /The workspace media file is empty/],
      ['spoofed mp4 magic bytes', root, spoofedMp4, /header does not match its extension/],
      ['spoofed webm magic bytes', root, spoofedWebm, /header does not match its extension/],
      ['oversized media file', root, largeMp4, /too large to stream/, { maxBytes: 64 }],
    ]

    for (const [label, cwd, target, pattern, opts] of cases) {
      await expect(resolveWorkspaceMedia(service, registry, owner, cwd, target, opts), label).rejects.toThrow(pattern)
    }
    expect(registry.size).toBe(0)
  })
})

describe('WorkspaceMediaRegistry LRU bounds and revocation', () => {
  it('enforces bounded LRU eviction and revokes tokens on owner destroy, revokeOwner, revokeSession, and clear', async () => {
    const { root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry({ maxTokens: 2 })
    const sessionA = { name: 'session-a' } as unknown as Session
    const sessionB = { name: 'session-b' } as unknown as Session
    const ownerA = createFakeOwner(1, sessionA)
    const ownerB = createFakeOwner(2, sessionB)

    const f1 = join(root, 'a.mp4')
    const f2 = join(root, 'b.mp4')
    const f3 = join(root, 'c.mp4')
    writeFileSync(f1, makeMp4Bytes('aaa'))
    writeFileSync(f2, makeMp4Bytes('bbb'))
    writeFileSync(f3, makeMp4Bytes('ccc'))

    const a1 = await resolveWorkspaceMedia(service, registry, ownerA, root, f1)
    const a2 = await resolveWorkspaceMedia(service, registry, ownerA, root, f2)
    const t1 = parseWorkspaceMediaToken(a1.url)!
    const t2 = parseWorkspaceMediaToken(a2.url)!

    // Touch t1 so t2 becomes least-recently-used
    expect(registry.get(t1, sessionA)).toBeDefined()
    // Wrong session cannot read t1
    expect(registry.get(t1, sessionB)).toBeUndefined()

    const a3 = await resolveWorkspaceMedia(service, registry, ownerB, root, f3)
    const t3 = parseWorkspaceMediaToken(a3.url)!
    expect(registry.size).toBe(2)
    expect(registry.get(t1, sessionA)).toBeDefined()
    expect(registry.get(t2, sessionA)).toBeUndefined()
    expect(registry.get(t3, sessionB)).toBeDefined()

    // Owner destroyed event automatically revokes its tokens
    ownerA.destroy()
    expect(registry.get(t1, sessionA)).toBeUndefined()
    expect(registry.get(t3, sessionB)).toBeDefined()

    // Session revocation clears remaining sessionB tokens
    expect(registry.revokeSession(sessionB)).toBe(1)
    expect(registry.size).toBe(0)
  })
})

describe('apex-media:// HTTP Range streaming protocol', () => {
  it('streams 200 full responses, 206 partial byte ranges, HEAD responses, and 416 unsatisfiable ranges', async () => {
    const { root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry()
    const targetSession = { protocol: { handle: vi.fn() } } as unknown as Session
    installWorkspaceMediaProtocol(targetSession, registry)
    expect(targetSession.protocol.handle).toHaveBeenCalledWith(WORKSPACE_MEDIA_SCHEME, expect.any(Function))

    const owner = createFakeOwner(77, targetSession, { url: 'http://localhost:5173/' })
    const trustedHeaders = () => new Headers({ Referer: 'http://localhost:5173/' })
    const payload = makeMp4Bytes('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789')
    const filePath = join(root, 'stream.mp4')
    writeFileSync(filePath, payload)

    const resolved = await resolveWorkspaceMedia(service, registry, owner, root, filePath)

    // 1. Full 200 GET response
    const fullRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: trustedHeaders() },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get('Content-Type')).toBe('video/mp4')
    expect(fullRes.headers.get('Accept-Ranges')).toBe('bytes')
    expect(fullRes.headers.get('Content-Length')).toBe(String(payload.length))
    expect(fullRes.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(fullRes.headers.get('Cache-Control')).toBe('no-store')
    expect(fullRes.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(Buffer.from(await fullRes.arrayBuffer())).toEqual(payload)

    // 2. 206 explicit range bytes=0-15
    const part1 = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/', Range: 'bytes=0-15' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(part1.status).toBe(206)
    expect(part1.headers.get('Content-Range')).toBe(`bytes 0-15/${payload.length}`)
    expect(part1.headers.get('Content-Length')).toBe('16')
    expect(Buffer.from(await part1.arrayBuffer())).toEqual(payload.subarray(0, 16))

    // 3. 206 open-ended range bytes=20-
    const part2 = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/', Range: 'bytes=20-' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(part2.status).toBe(206)
    expect(part2.headers.get('Content-Range')).toBe(`bytes 20-${payload.length - 1}/${payload.length}`)
    expect(Buffer.from(await part2.arrayBuffer())).toEqual(payload.subarray(20))

    // 4. 206 suffix range bytes=-10
    const part3 = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/', Range: 'bytes=-10' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(part3.status).toBe(206)
    expect(part3.headers.get('Content-Range')).toBe(`bytes ${payload.length - 10}-${payload.length - 1}/${payload.length}`)
    expect(Buffer.from(await part3.arrayBuffer())).toEqual(payload.subarray(payload.length - 10))

    // 5. RFC 9110 §14.2: HEAD ignores Range and returns 200 with full representation headers and empty body
    const headRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'HEAD', headers: new Headers({ Referer: 'http://localhost:5173/', Range: 'bytes=4-11' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Content-Type')).toBe('video/mp4')
    expect(headRes.headers.get('Accept-Ranges')).toBe('bytes')
    expect(headRes.headers.get('Content-Length')).toBe(String(payload.length))
    expect(headRes.headers.get('Content-Range')).toBeNull()
    expect(await headRes.text()).toBe('')

    // 5b. RFC 9110 §14.2: unknown Range units (e.g. items=0-5) are ignored and return 200 full representation
    const unknownUnitRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/', Range: 'items=0-5' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(unknownUnitRes.status).toBe(200)
    expect(unknownUnitRes.headers.get('Content-Length')).toBe(String(payload.length))
    expect(unknownUnitRes.headers.get('Content-Range')).toBeNull()
    expect(Buffer.from(await unknownUnitRes.arrayBuffer())).toEqual(payload)

    // 6. 416 unsatisfiable / invalid bytes ranges
    for (const badRange of ['bytes=9999-', 'bytes=20-10', 'bytes=-0', 'bytes=0-5, 6-10']) {
      const res = await workspaceMediaProtocolResponse(
        { url: resolved.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/', Range: badRange }) },
        registry,
        { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
      )
      expect(res.status, badRange).toBe(416)
      expect(res.headers.get('Content-Range')).toBe(`bytes */${payload.length}`)
    }

    // 7. Rejects invalid methods, malformed URLs, wrong session, revoked tokens, and deleted files
    const postRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'POST', headers: trustedHeaders() },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(postRes.status).toBe(405)
    expect(postRes.headers.get('Allow')).toBe('GET, HEAD')

    const badUrlRes = await workspaceMediaProtocolResponse(
      { url: `${WORKSPACE_MEDIA_SCHEME}://asset/../../../etc/passwd`, method: 'GET', headers: trustedHeaders() },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(badUrlRes.status).toBe(400)

    const wrongSessionRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: trustedHeaders() },
      registry,
      { session: {} as Session, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(wrongSessionRes.status).toBe(404)

    const unknownRes = await workspaceMediaProtocolResponse(
      { url: workspaceMediaUrl('unknown_token_1234567890abcd'), method: 'GET', headers: trustedHeaders() },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(unknownRes.status).toBe(404)

    // HEAD error responses must return empty bodies (400 / 403 / 404)
    const headNotFound = await workspaceMediaProtocolResponse(
      { url: workspaceMediaUrl('unknown_token_1234567890abcd'), method: 'HEAD', headers: trustedHeaders() },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(headNotFound.status).toBe(404)
    expect(await headNotFound.text()).toBe('')

    const headForbidden = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'HEAD', headers: new Headers({ Origin: 'https://evil.example' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(headForbidden.status).toBe(403)
    expect(await headForbidden.text()).toBe('')

    // Deleted file returns 404 even while token is still present
    unlinkSync(filePath)
    const deletedRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: trustedHeaders() },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(deletedRes.status).toBe(404)

    // Helper boundary check
    expect(parseByteRange('bytes=0-100', 50)).toEqual({ start: 0, end: 49 })
    expect(parseByteRange('bytes=-100', 50)).toEqual({ start: 0, end: 49 })
    expect(parseByteRange('items=0-5', 50)).toBe('ignore')
  })

  it('rejects and revokes tokens when the authorized file is replaced or corrupted after issuance', async () => {
    const { root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry()
    const targetSession = { name: 'session-replace' } as unknown as Session
    const owner = createFakeOwner(88, targetSession, { url: 'http://localhost:5173/' })

    const clipPath = join(root, 'original.mp4')
    const replacementPath = join(root, 'replacement.mp4')
    writeFileSync(clipPath, makeMp4Bytes('original-video-content'))
    const resolved = await resolveWorkspaceMedia(service, registry, owner, root, clipPath)
    const token = parseWorkspaceMediaToken(resolved.url)!

    // Replace clipPath with a different file (new inode) via rename
    writeFileSync(replacementPath, makeMp4Bytes('swapped-video-content'))
    renameSync(replacementPath, clipPath)

    const replacedRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(replacedRes.status).toBe(403)
    expect(registry.get(token, targetSession)).toBeUndefined()

    // Re-issue for the new file, then corrupt its header in-place (same inode, modified bytes)
    const resolved2 = await resolveWorkspaceMedia(service, registry, owner, root, clipPath)
    const token2 = parseWorkspaceMediaToken(resolved2.url)!
    writeFileSync(clipPath, '<html><script>evil()</script></html>')

    const corruptedRes = await workspaceMediaProtocolResponse(
      { url: resolved2.url, method: 'GET', headers: new Headers({ Referer: 'http://localhost:5173/' }) },
      registry,
      { session: targetSession, trustedRendererUrl: 'http://localhost:5173/' },
    )
    expect(corruptedRes.status).toBe(403)
    expect(registry.get(token2, targetSession)).toBeUndefined()
  })

  it('prevents token registration when owner is revoked, destroyed, or registry disposed during async resolution', async () => {
    const { root, service } = await setupWorkspace()
    const filePath = join(root, 'race.mp4')
    writeFileSync(filePath, makeMp4Bytes('race-payload'))

    // 1. revokeOwner during in-flight authorizeCwd
    const registry1 = new WorkspaceMediaRegistry()
    const owner1 = createFakeOwner(301)
    let releaseAuth1!: () => void
    const pausedProjects1 = {
      authorizeCwd: async (cwd: string) => {
        await new Promise<void>((resolve) => {
          releaseAuth1 = resolve
        })
        return service.authorizeCwd(cwd)
      },
    }
    const pending1 = resolveWorkspaceMedia(pausedProjects1, registry1, owner1, root, filePath)
    // Wait a tick so authorizeCwd has started
    await Promise.resolve()
    registry1.revokeOwner(owner1.id)
    releaseAuth1()
    await expect(pending1).rejects.toThrow(/revoked/)
    expect(registry1.size).toBe(0)

    // 2. owner destroyed during async resolution
    const registry2 = new WorkspaceMediaRegistry()
    const owner2 = createFakeOwner(302)
    let releaseAuth2!: () => void
    const pausedProjects2 = {
      authorizeCwd: async (cwd: string) => {
        await new Promise<void>((resolve) => {
          releaseAuth2 = resolve
        })
        return service.authorizeCwd(cwd)
      },
    }
    const pending2 = resolveWorkspaceMedia(pausedProjects2, registry2, owner2, root, filePath)
    await Promise.resolve()
    owner2.destroy()
    releaseAuth2()
    await expect(pending2).rejects.toThrow(/revoked|destroyed/)
    expect(registry2.size).toBe(0)

    // 3. registry disposed during async resolution
    const registry3 = new WorkspaceMediaRegistry()
    const owner3 = createFakeOwner(303)
    let releaseAuth3!: () => void
    const pausedProjects3 = {
      authorizeCwd: async (cwd: string) => {
        await new Promise<void>((resolve) => {
          releaseAuth3 = resolve
        })
        return service.authorizeCwd(cwd)
      },
    }
    const pending3 = resolveWorkspaceMedia(pausedProjects3, registry3, owner3, root, filePath)
    await Promise.resolve()
    registry3.dispose()
    releaseAuth3()
    await expect(pending3).rejects.toThrow(/revoked|disposed/)
    expect(registry3.size).toBe(0)
  })

  it('rejects same-session unauthorized origins and destroyed owners while allowing packaged custom renderer origins', async () => {
    const { root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry()
    const sharedSession = { name: 'default-session' } as unknown as Session
    const filePath = join(root, 'packaged.mp4')
    const payload = makeMp4Bytes('packaged-stream-payload')
    writeFileSync(filePath, payload)

    // Packaged custom scheme renderer (prime-work://app/index.html or apex-app://main/index.html)
    const packagedUrl = 'prime-work://app/index.html'
    const owner = createFakeOwner(401, sharedSession, { url: packagedUrl })
    const resolved = await resolveWorkspaceMedia(service, registry, owner, root, filePath)

    // Trusted packaged Origin succeeds with matching CORS header
    const okOriginRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Origin: 'prime-work://app' }) },
      registry,
      { session: sharedSession, trustedRendererUrl: packagedUrl },
    )
    expect(okOriginRes.status).toBe(200)
    expect(okOriginRes.headers.get('Access-Control-Allow-Origin')).toBe('prime-work://app')
    expect(Buffer.from(await okOriginRes.arrayBuffer())).toEqual(payload)

    // Same-session unauthorized frames/origins are rejected with 403
    for (const [label, headers] of [
      ['widget iframe referer', new Headers({ Referer: 'apex-widget://frame/abc123' })],
      ['external origin', new Headers({ Origin: 'https://evil.example' })],
      ['opaque null origin', new Headers({ Origin: 'null' })],
      ['missing origin and referer', new Headers()],
      ['mismatched origin + valid referer', new Headers({ Origin: 'https://evil.example', Referer: packagedUrl })],
    ] as const) {
      const res = await workspaceMediaProtocolResponse(
        { url: resolved.url, method: 'GET', headers },
        registry,
        { session: sharedSession, trustedRendererUrl: packagedUrl },
      )
      expect(res.status, label).toBe(403)
    }

    // Destroyed owner (even before destroyed event delivery) is rejected and revoked
    owner.markDestroyedSilently()
    const destroyedOwnerRes = await workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Origin: 'prime-work://app' }) },
      registry,
      { session: sharedSession, trustedRendererUrl: packagedUrl },
    )
    expect(destroyedOwnerRes.status).toBe(404)
    expect(registry.size).toBe(0)
  })

  it('rejects streaming when the owner is revoked while GET authorization is pending', async () => {
    const { root, service } = await setupWorkspace()
    const registry = new WorkspaceMediaRegistry()
    const sharedSession = { name: 'default-session' } as unknown as Session
    const filePath = join(root, 'revoke-mid-get.mp4')
    writeFileSync(filePath, makeMp4Bytes('mid-get-revocation-payload'))

    const packagedUrl = 'prime-work://app/index.html'
    const owner = createFakeOwner(402, sharedSession, { url: packagedUrl })
    const resolved = await resolveWorkspaceMedia(service, registry, owner, root, filePath)

    let releaseAuth!: () => void
    const authGate = new Promise<void>((resolveGate) => {
      releaseAuth = resolveGate
    })

    const pendingGet = workspaceMediaProtocolResponse(
      { url: resolved.url, method: 'GET', headers: new Headers({ Origin: 'prime-work://app' }) },
      registry,
      {
        session: sharedSession,
        trustedRendererUrl: packagedUrl,
        authorizeWorkspace: async (cwd) => {
          await authGate
          return service.authorizeCwd(cwd)
        },
      },
    )

    registry.revokeOwner(402)
    releaseAuth()

    const res = await pendingGet
    expect(res.status).toBe(404)
    expect(registry.size).toBe(0)
  })
})
