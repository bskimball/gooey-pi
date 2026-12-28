import { appendFileSync, chmodSync, createReadStream, readFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, type Stats } from 'node:fs'
import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRpcManager } from '../../apps/desktop/electron/main/agent-rpc'
import { ProjectService } from '../../apps/desktop/electron/main/projects'
import { SessionService, type SessionServiceOptions } from '../../apps/desktop/electron/main/sessions'
import { boundedSessionDiscoveryNames, SessionMetadataCatalog, type SessionCatalogIo } from 'apex-core/sessions/catalog'
import { createSessionMetadataReader, METADATA_VERIFY_TAIL_BYTES, readSessionMetadata, type SessionMetadata } from 'apex-core/sessions/metadata'
import { JsonStateStore } from '../../apps/desktop/electron/main/store'
import { waitUntil } from '../helpers/wait'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }) })

function setup(
  maxSessionFiles?: number,
  options?: SessionServiceOptions,
): { root: string; project: string; service: SessionService; store: JsonStateStore } {
  const dir = mkdtempSync(join(tmpdir(), 'apex-sessions-')); dirs.push(dir)
  const root = join(dir, 'sessions'); mkdirSync(root)
  const project = join(dir, 'project'); mkdirSync(project)
  const store = new JsonStateStore(join(dir, 'state.json'))
  const service = new SessionService(store, null, maxSessionFiles, options)
  Object.defineProperty(service, 'sessionRoot', { value: root })
  return { root, project, service, store }
}

function writeSession(path: string, project: string, id: string, timestamp = '2025-01-01T00:00:00.000Z'): void {
  writeFileSync(path, [
    JSON.stringify({ type: 'session', id, cwd: project, timestamp }),
    JSON.stringify({ type: 'message', id: `${id}-message`, parentId: null, message: { role: 'user', content: id, timestamp } }),
    '',
  ].join('\n'))
}

function metadata(filePath: string, projectPath: string, id: string): SessionMetadata {
  return {
    id,
    filePath,
    projectPath,
    title: id,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    status: 'idle',
    depth: 0,
    pinned: false,
    unread: false,
  }
}

describe('session discovery work bounds', () => {
  it('uses UUIDv7 timestamps for deterministic bounded pre-I/O admission', () => {
    const names = [
      '01800000-0000-7000-8000-000000000000.jsonl',
      'legacy.jsonl',
      '01900000-0002-7000-8000-000000000000.jsonl',
      '01900000-0001-7000-8000-000000000000.jsonl',
    ]
    expect(boundedSessionDiscoveryNames(names, 2)).toEqual([
      '01900000-0002-7000-8000-000000000000.jsonl',
      '01900000-0001-7000-8000-000000000000.jsonl',
    ])
    expect(boundedSessionDiscoveryNames(names, 0)).toEqual([])
  })
})

describe('SessionService catalog scaling', () => {
  it('forces a fresh scan when a just-created session has not emitted a watch event', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'new-session.jsonl')
    writeSession(file, project, 'new-session')
    const catalog = (service as unknown as { catalog: SessionMetadataCatalog }).catalog
    const invalidate = vi.spyOn(catalog, 'invalidateLiveCatalog')
    expect(await service.list(project, false, true)).toMatchObject([{ id: 'new-session' }])
    expect(invalidate).toHaveBeenCalledOnce()
  })

  it('coalesces concurrent lists and reuses metadata by canonical path, mtime, and size', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'one.jsonl')
    writeSession(file, project, 'one')
    const readMetadata = vi.spyOn(service as unknown as { readMetadata(...args: unknown[]): Promise<unknown> }, 'readMetadata')

    const [all, archived, filtered] = await Promise.all([
      service.list(),
      service.list(undefined, true),
      service.list(project),
    ])
    expect(all).toHaveLength(1)
    expect(archived).toHaveLength(1)
    expect(filtered).toHaveLength(1)
    expect(readMetadata).toHaveBeenCalledTimes(1)

    await service.list()
    expect(readMetadata).toHaveBeenCalledTimes(1)
    writeSession(file, project, 'one-expanded', '2025-02-01T00:00:00.000Z')
    expect((await service.list())[0]?.id).toBe('one-expanded')
    expect(readMetadata).toHaveBeenCalledTimes(2)
  })

  it('returns canonical ownership for sessions created through a project alias', async () => {
    const { root, project, service, store } = setup()
    const alias = join(project, '..', 'project-alias')
    symlinkSync(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const file = join(root, 'aliased.jsonl')
    writeSession(file, `${alias}/.`, 'aliased')

    const records = await service.list(alias)

    expect(records).toHaveLength(1)
    expect(records[0].projectPath).toBe(realpathSync(project))
    expect(await service.projectPaths()).toEqual([realpathSync(project)])

    const info = lstatSync(project, { bigint: true })
    const now = new Date().toISOString()
    await store.update((state) => { state.projects.push({
      id: 'project', harness: 'pi', name: 'Project', path: project, folders: [project], primaryFolder: project,
      pinned: false, createdAt: now, lastOpenedAt: now,
      folderIdentities: { [project]: { dev: info.dev.toString(), ino: info.ino.toString() } },
    }) })
    const projects = new ProjectService(store, () => null)
    projects.bindProviders({ sessions: () => service.list(), branch: async () => undefined })
    expect(await projects.list()).toEqual([expect.objectContaining({ id: 'project', sessionCount: 1 })])
  })

  it('selects the newest files before parsing with a deterministic canonical-path tie break', async () => {
    const { root, project, service } = setup(2)
    const oldest = join(root, '01800000-0000-7000-8000-000000000000.jsonl')
    const tiedA = join(root, '01900000-0001-7000-8000-000000000000.jsonl')
    const tiedB = join(root, '01900000-0002-7000-8000-000000000000.jsonl')
    writeSession(oldest, project, 'oldest')
    writeSession(tiedA, project, 'newest-a')
    writeSession(tiedB, project, 'newest-b')
    const oldTime = new Date('2024-01-01T00:00:00.000Z')
    const newTime = new Date('2025-01-01T00:00:00.000Z')
    utimesSync(oldest, oldTime, oldTime)
    utimesSync(tiedA, newTime, newTime)
    utimesSync(tiedB, newTime, newTime)

    const records = await service.list()
    expect(records.map((record) => record.id)).toEqual(['newest-a', 'newest-b'])
  })

  it('bounds canonicalize and stat work before scanning a huge directory', async () => {
    const root = resolve('/sessions')
    const maxSessionFiles = 3
    const sessionName = (timestamp: number): string => {
      const prefix = timestamp.toString(16).padStart(12, '0')
      return `${prefix.slice(0, 8)}-${prefix.slice(8)}-7000-8000-${timestamp.toString(16).padStart(12, '0')}.jsonl`
    }
    const names = Array.from({ length: 50_000 }, (_, index) => sessionName(index))
    const canonicalize = vi.fn(async (path: string) => path)
    const inspect = vi.fn(async (path: string) => {
      if (path === root) {
        return { isFile: () => false, isDirectory: () => true, mtimeMs: 1, size: 0, dev: 1, ino: 1 } as Stats
      }
      const name = basename(path)
      const timestamp = Number.parseInt(name.slice(0, 8) + name.slice(9, 13), 16)
      return { isFile: () => true, isDirectory: () => false, mtimeMs: timestamp, size: 100, dev: 1, ino: timestamp + 2 } as Stats
    })
    const io: SessionCatalogIo = {
      readDirectory: vi.fn(async () => names.map((name) => ({ name }))),
      canonicalize,
      inspect,
    }
    const readMetadata = vi.fn(async (filePath: string) => ({
      id: basename(filePath, '.jsonl'),
      filePath,
      projectPath: '/project',
      title: 'Session',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
      status: 'idle' as const,
      depth: 0,
      pinned: false,
      unread: false,
      preview: '',
    }))
    const catalog = new SessionMetadataCatalog(() => root, null, maxSessionFiles, readMetadata, io)

    const records = await catalog.all()

    const selectedIds = [49_999, 49_998, 49_997].map((value) => sessionName(value).slice(0, -'.jsonl'.length))
    expect(records.map((record) => record.id).sort()).toEqual(selectedIds.sort())
    expect(canonicalize).toHaveBeenCalledTimes(1 + maxSessionFiles)
    expect(inspect).toHaveBeenCalledTimes(1 + 2 * maxSessionFiles)
    expect(readMetadata).toHaveBeenCalledTimes(maxSessionFiles)
    expect(inspect.mock.calls.flat().join(' ')).not.toContain(sessionName(0))
  })

  it('re-canonicalizes only entries whose file identity changed between scans', async () => {
    const root = resolve('/sessions')
    const identities = new Map<string, { dev: number; ino: number }>([
      ['a.jsonl', { dev: 1, ino: 10 }],
      ['b.jsonl', { dev: 1, ino: 11 }],
    ])
    const canonicalize = vi.fn(async (path: string) => path)
    const io: SessionCatalogIo = {
      readDirectory: vi.fn(async () => [...identities.keys()].map((name) => ({ name }))),
      canonicalize,
      inspect: vi.fn(async (path: string) => {
        if (path === root) {
          return { isFile: () => false, isDirectory: () => true, mtimeMs: 1, size: 0, dev: 1, ino: 1 } as Stats
        }
        const name = basename(path)
        const identity = identities.get(name) ?? { dev: 1, ino: 99 }
        return { isFile: () => true, isDirectory: () => false, mtimeMs: 1, size: 100, dev: identity.dev, ino: identity.ino } as Stats
      }),
    }
    const catalog = new SessionMetadataCatalog(
      () => root,
      null,
      20,
      async (filePath) => metadata(filePath, '/project', basename(filePath)),
      io,
    )

    await catalog.all()
    // Root plus one call per newly discovered entry.
    expect(canonicalize).toHaveBeenCalledTimes(3)

    await catalog.all()
    // Unchanged identities reuse the cached canonical paths.
    expect(canonicalize).toHaveBeenCalledTimes(4)
    expect(canonicalize.mock.calls.slice(3).flat()).toEqual([root])

    identities.set('b.jsonl', { dev: 1, ino: 12 })
    await catalog.all()
    expect(canonicalize).toHaveBeenCalledTimes(6)
    expect(canonicalize.mock.calls.slice(4).flat().sort()).toEqual([root, join(root, 'b.jsonl')])
  })
})

describe('incremental session metadata reads', () => {
  function trackedReader(): { reader: ReturnType<typeof createSessionMetadataReader>; opens: Array<{ start: number; end: number }> } {
    const opens: Array<{ start: number; end: number }> = []
    const reader = createSessionMetadataReader({
      inspect: stat,
      openStream: (path, start, end) => {
        opens.push({ start, end })
        return createReadStream(path, { start, end })
      },
    })
    return { reader, opens }
  }

  function writeLargeSession(file: string, id: string): void {
    writeSession(file, '/project', id)
    for (let index = 0; index < 8; index += 1) {
      appendFileSync(file, `${JSON.stringify({ type: 'message', id: `${id}-bulk-${index}`, message: { role: 'user', content: `${id} `.repeat(200) } })}\n`)
    }
    expect(statSync(file).size).toBeGreaterThan(METADATA_VERIFY_TAIL_BYTES)
  }

  it('rereads a same-size file whose last write shares a clock tick with the previous read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-incremental-')); dirs.push(dir)
    const file = join(dir, 'same-tick.jsonl')
    const { reader, opens } = trackedReader()
    const write = (id: string, time: Date) => { writeSession(file, '/project', id); utimesSync(file, time, time) }

    const justNow = new Date()
    write('tick-v0', justNow)
    expect((await reader(file)).id).toBe('tick-v0')
    write('tick-v1', justNow)
    expect((await reader(file)).id).toBe('tick-v1')

    // Once the write is older than a tick, an unchanged stat is proof enough.
    const settled = new Date(Date.now() - 60_000)
    write('tick-v2', settled)
    expect((await reader(file)).id).toBe('tick-v2')
    const reads = opens.length
    expect((await reader(file)).id).toBe('tick-v2')
    expect(opens).toHaveLength(reads)
  })

  it('reads only the appended byte range plus the verification tail after the initial parse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-incremental-')); dirs.push(dir)
    const file = join(dir, 'incremental.jsonl')
    writeLargeSession(file, 'incremental')
    const { reader, opens } = trackedReader()

    const first = await reader(file)
    const firstSize = statSync(file).size
    expect(first.status).toBe('idle')
    expect(opens).toEqual([{ start: 0, end: firstSize - 1 }])

    appendFileSync(file, `${JSON.stringify({ type: 'message', id: 'reply', timestamp: '2025-06-01T00:00:00.000Z', message: { role: 'assistant', content: 'answered' } })}\n`)
    const second = await reader(file)
    const secondSize = statSync(file).size
    expect(second.preview).toBe('answered')
    expect(second.status).toBe('complete')
    expect(second.updatedAt).toBe('2025-06-01T00:00:00.000Z')
    expect(opens).toHaveLength(2)
    expect(opens[1]).toEqual({ start: firstSize - METADATA_VERIFY_TAIL_BYTES, end: secondSize - 1 })
    expect(opens[1]!.start).toBeGreaterThan(0)
    expect(second).toEqual(await readSessionMetadata(file))
  })

  it('resumes a verified partial line and matches the one-shot parser', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-partial-line-')); dirs.push(dir)
    const file = join(dir, 'partial.jsonl')
    writeLargeSession(file, 'partial')
    const { reader, opens } = trackedReader()
    await reader(file)
    const baseSize = statSync(file).size

    const record = JSON.stringify({ type: 'message', id: 'split', message: { role: 'assistant', content: 'split record' } })
    appendFileSync(file, record.slice(0, 25))
    const speculative = await reader(file)
    // The unterminated tail parses speculatively, exactly like a full read.
    expect(speculative).toEqual(await readSessionMetadata(file))
    expect(opens[1]?.start).toBe(baseSize - METADATA_VERIFY_TAIL_BYTES)

    appendFileSync(file, `${record.slice(25)}\n`)
    const completed = await reader(file)
    // Only the verification tail is re-read, nothing earlier.
    expect(opens[2]?.start).toBe(statSync(file).size - record.length - 1 - (METADATA_VERIFY_TAIL_BYTES - 25))
    expect(opens[2]!.start).toBeGreaterThan(0)
    expect(completed.preview).toBe('split record')
    expect(completed).toEqual(await readSessionMetadata(file))
  })

  it('falls back to a full re-read on truncation and rewritten tails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-truncate-')); dirs.push(dir)
    const file = join(dir, 'truncate.jsonl')
    writeSession(file, '/project', 'original')
    appendFileSync(file, JSON.stringify({ type: 'message', id: 'tail', message: { role: 'assistant', content: 'tail' } }).slice(0, 30))
    const { reader, opens } = trackedReader()
    await reader(file)

    writeSession(file, '/project', 'rewritten')
    const rewritten = await reader(file)
    expect(rewritten.preview).toBe('rewritten')
    expect(opens.at(-1)?.start).toBe(0)
    expect(rewritten).toEqual(await readSessionMetadata(file))

    const longer = [
      JSON.stringify({ type: 'session', id: 'replaced', cwd: '/project' }),
      JSON.stringify({ type: 'message', id: 'replaced-1', parentId: null, message: { role: 'user', content: 'a completely different transcript body' } }),
      '',
    ].join('\n')
    writeFileSync(file, longer)
    // Larger file whose retained-tail bytes no longer match: full re-read.
    const replaced = await reader(file)
    expect(replaced.preview).toBe('a completely different transcript body')
    expect(opens.at(-1)?.start).toBe(0)
    expect(replaced).toEqual(await readSessionMetadata(file))
  })
})

describe('Prime task-state freshness', () => {
  it('ignores a persisted verdict after later messages and accepts a current verdict', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-task-state-')); dirs.push(dir)
    const file = join(dir, 'task-state.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'task-state', cwd: '/project', timestamp: '2025-01-01T00:00:00.000Z' }),
      JSON.stringify({ type: 'message', id: 'user', parentId: null, message: { role: 'user', content: 'question' } }),
      JSON.stringify({ type: 'agent_status', status: { summary: 'Waiting', taskState: 'needs_input', basedOnMessageCount: 1 } }),
      '',
    ].join('\n'))
    const reader = createSessionMetadataReader()

    expect((await reader(file)).status).toBe('waiting')

    appendFileSync(file, `${JSON.stringify({ type: 'message', id: 'assistant', parentId: 'user', message: { role: 'assistant', content: 'answered' } })}\n`)
    const staleVerdict = await reader(file)
    expect(staleVerdict.status).toBe('complete')
    expect(staleVerdict).toEqual(await readSessionMetadata(file))

    appendFileSync(file, `${JSON.stringify({ type: 'agent_status', status: { summary: 'Waiting again', taskState: 'needs_input', basedOnMessageCount: 2 } })}\n`)
    expect((await reader(file)).status).toBe('waiting')

    appendFileSync(file, `${JSON.stringify({ type: 'agent_status', status: { summary: 'Waiting without a count', taskState: 'needs_input' } })}\n`)
    expect((await reader(file)).status).toBe('waiting')
  })
})

describe('SessionService user-message ordering', () => {
  it('ignores later assistant activity until a new user message is sent', async () => {
    const { root, project, service, store } = setup()
    const newerUser = join(root, 'newer-user.jsonl')
    const olderUser = join(root, 'older-user.jsonl')
    writeFileSync(newerUser, [
      JSON.stringify({ type: 'session', id: 'newer-user', cwd: project, timestamp: '2025-01-01T00:00:00.000Z' }),
      JSON.stringify({ type: 'message', id: 'newer-user-message', parentId: null, timestamp: '2025-03-01T00:00:00.000Z', message: { role: 'user', content: 'newer prompt' } }),
      '',
    ].join('\n'))
    writeFileSync(olderUser, [
      JSON.stringify({ type: 'session', id: 'older-user', cwd: project, timestamp: '2025-01-01T00:00:00.000Z' }),
      JSON.stringify({ type: 'message', id: 'older-user-message', parentId: null, message: { role: 'user', content: 'older prompt', timestamp: '2025-02-01T00:00:00.000Z' } }),
      JSON.stringify({ type: 'message', id: 'late-assistant', parentId: 'older-user-message', timestamp: '2025-04-01T00:00:00.000Z', message: { role: 'assistant', content: 'late completion' } }),
      '',
    ].join('\n'))

    const first = await service.list()
    expect(first.map((record) => record.id)).toEqual(['newer-user', 'older-user'])
    expect(first.map((record) => record.lastUserMessageAt)).toEqual([
      '2025-03-01T00:00:00.000Z',
      '2025-02-01T00:00:00.000Z',
    ])

    appendFileSync(olderUser, `${JSON.stringify({ type: 'message', id: 'follow-up', parentId: 'late-assistant', timestamp: '2025-05-01T00:00:00.000Z', message: { role: 'user', content: 'new follow-up' } })}\n`)
    const refreshed = new SessionService(store, null)
    Object.defineProperty(refreshed, 'sessionRoot', { value: root })
    expect((await refreshed.list()).map((record) => record.id)).toEqual(['older-user', 'newer-user'])
  })
})

describe('SessionMetadataCatalog refresh synchronization', () => {
  it('does not let an in-flight pre-append scan satisfy a post-invalidation refresh', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-scan-race-')); dirs.push(dir)
    const root = join(dir, 'sessions'); mkdirSync(root)
    const project = join(dir, 'project'); mkdirSync(project)
    const file = join(root, 'race.jsonl')
    writeSession(file, project, 'old')
    const canonical = realpathSync(file)
    const releases: Array<(value: SessionMetadata) => void> = []
    const catalog = new SessionMetadataCatalog(
      () => root,
      null,
      20,
      async () => new Promise<SessionMetadata>((resolveMetadata) => releases.push(resolveMetadata)),
    )

    const stale = catalog.all()
    await waitUntil(() => releases.length === 1)
    appendFileSync(file, `${JSON.stringify({ type: 'message', id: 'new', message: { role: 'user', content: 'new' } })}\n`)
    catalog.invalidateLiveCatalog()
    const refreshed = catalog.all()
    await waitUntil(() => releases.length === 2)
    releases[1](metadata(canonical, project, 'new'))
    await expect(refreshed).resolves.toMatchObject([{ id: 'new' }])
    releases[0](metadata(canonical, project, 'old'))
    await expect(stale).resolves.toMatchObject([{ id: 'old' }])
    await expect(catalog.all()).resolves.toMatchObject([{ id: 'new' }])
    expect(releases).toHaveLength(2)
  })
})


describe('SessionService live changes', () => {
  it('reconciles a known watched file without enumerating the session directory again', async () => {
    const readDirectory = vi.fn(async (path: string) => readdir(path, { withFileTypes: true }))
    const canonicalize = vi.fn(async (path: string): Promise<string> => realpath(path))
    const inspect = vi.fn(async (path: string): Promise<Stats> => stat(path))
    const inspectLink = vi.fn(async (path: string): Promise<Stats> => lstat(path))
    const watchDirectory: NonNullable<SessionServiceOptions['watchDirectory']> = () => {
      const watcher = { close: vi.fn(), on: () => watcher }
      return watcher
    }
    const { root, project, service } = setup(undefined, {
      catalogIo: { readDirectory, canonicalize, inspect, inspectLink },
      watchDirectory,
    })
    const file = join(root, 'known.jsonl')
    writeSession(file, project, 'known-v0')
    expect(await service.list()).toMatchObject([{ id: 'known-v0' }])
    const enumerationCount = readDirectory.mock.calls.length
    const canonicalizationCount = canonicalize.mock.calls.length

    const events: Array<{ filePath?: string }> = []
    const unsubscribe = service.onDidChange((event) => events.push(event))
    try {
      writeSession(file, project, 'known-v1', '2025-02-01T00:00:00.000Z')
      const watcherHarness = service as unknown as { queueSessionChange(filename: string): void }
      watcherHarness.queueSessionChange('known.jsonl')
      await waitUntil(() => events.some((event) => event.filePath === realpathSync(file)), 4_000)

      expect(await service.list()).toMatchObject([{ id: 'known-v1' }])
      expect(readDirectory).toHaveBeenCalledTimes(enumerationCount)
      expect(canonicalize).toHaveBeenCalledTimes(canonicalizationCount + 2)
    } finally {
      unsubscribe()
    }
  })

  it('falls back to a full scan after a watcher error loses the changed file name', async () => {
    const readDirectory = vi.fn(async (path: string) => readdir(path, { withFileTypes: true }))
    let reportWatchError: ((error: Error) => void) | undefined
    const watchDirectory: NonNullable<SessionServiceOptions['watchDirectory']> = () => {
      const watcher = {
        close: vi.fn(),
        on: (_event: 'error', listener: (error: Error) => void) => {
          reportWatchError = listener
          return watcher
        },
      }
      return watcher
    }
    const { root, project, service } = setup(undefined, {
      catalogIo: {
        readDirectory,
        canonicalize: async (path) => realpath(path),
        inspect: async (path) => stat(path),
        inspectLink: async (path) => lstat(path),
      },
      watchDirectory,
    })
    writeSession(join(root, 'known.jsonl'), project, 'known')
    await service.list()
    expect(readDirectory).toHaveBeenCalledOnce()

    const events: Array<{ filePath?: string }> = []
    const unsubscribe = service.onDidChange((event) => events.push(event))
    try {
      reportWatchError?.(new Error('watch overflow'))
      await waitUntil(() => events.some((event) => event.filePath === undefined), 4_000)
      await service.list()
      expect(readDirectory).toHaveBeenCalledTimes(2)
    } finally {
      unsubscribe()
    }
  })

  it('installs a one-level watcher and resolves bucketed session changes', async () => {
    const watched = new Map<string, (eventType: string, filename: string | Buffer | null) => void>()
    const { root, project, service } = setup(undefined, {
      recursiveWatch: true,
      watchDirectory: (path, _options, listener) => {
        watched.set(path, listener)
        const watcher = {
          close: () => { watched.delete(path) },
          on: () => watcher,
        }
        return watcher
      },
    })
    const bucket = join(root, 'project-bucket')
    mkdirSync(bucket)
    const file = join(bucket, 'bucketed.jsonl')
    writeSession(file, project, 'bucketed')
    const events: Array<{ filePath?: string }> = []
    const unsubscribe = service.onDidChange((event) => events.push(event))

    try {
      const watcherHarness = service as unknown as { bucketWatchers: Map<string, unknown> }
      await waitUntil(() => watcherHarness.bucketWatchers.has('project-bucket'), 4_000)
      watched.get(realpathSync(bucket))?.('change', 'bucketed.jsonl')
      await waitUntil(() => events.some((event) => event.filePath === realpathSync(file)), 4_000)
    } finally {
      unsubscribe()
    }
  })

  it('emits refreshes during continuous JSONL writes instead of waiting for the stream to stop', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'streaming.jsonl')
    writeSession(file, project, 'streaming')
    const events: Array<{ filePath?: string }> = []
    const unsubscribe = service.onDidChange((event) => events.push(event))
    let index = 0
    const writes = setInterval(() => {
      appendFileSync(file, `${JSON.stringify({ type: 'message', id: `stream-${index++}`, message: { role: 'user', content: 'stream' } })}
`)
    }, 25)

    try {
      await waitUntil(() => events.some((event) => event.filePath === realpathSync(file)), 4_000)
      expect(events.some((event) => event.filePath === realpathSync(file))).toBe(true)
    } finally {
      clearInterval(writes)
      unsubscribe()
    }
  })

  it('debounces canonical JSONL changes, rejects outside aliases, and stops after unsubscribe', async () => {
    const { root, project, service } = setup(undefined, { recursiveWatch: true })
    const authorize = vi.spyOn(service, 'requireSessionPath')
    const file = join(root, 'watched.jsonl')
    writeSession(file, project, 'watched')
    const events: Array<{ filePath?: string }> = []
    const unsubscribeThrowing = service.onDidChange(() => { throw new Error('listener failure') })
    const unsubscribe = service.onDidChange((event) => events.push(event))

    // Continuous writes above cover the real fs.watch path. Drive the private
    // debounce admission directly here so parallel coverage load cannot drop the
    // single kernel event that this deterministic coalescing assertion needs.
    const watcherHarness = service as unknown as { queueSessionChange(filename: string): void }
    watcherHarness.queueSessionChange('watched.jsonl')
    watcherHarness.queueSessionChange('watched.jsonl')
    await waitUntil(() => events.some((event) => event.filePath === realpathSync(file)), 4_000)
    expect(events.filter((event) => event.filePath === realpathSync(file))).toHaveLength(1)

    const outsideDir = join(root, '..', 'outside'); mkdirSync(outsideDir)
    const outside = join(outsideDir, 'outside.jsonl')
    writeSession(outside, project, 'outside')
    symlinkSync(outsideDir, join(root, 'outside-alias'), process.platform === 'win32' ? 'junction' : 'dir')
    watcherHarness.queueSessionChange(join('outside-alias', 'outside.jsonl'))
    await waitUntil(() => authorize.mock.calls.some(([path]) => path === join(root, 'outside-alias', 'outside.jsonl')), 4_000)
    await waitUntil(() => events.some((event) => event.filePath === undefined), 4_000)
    expect(events.some((event) => event.filePath === realpathSync(outside))).toBe(false)

    unsubscribeThrowing()
    unsubscribe()
    const count = events.length
    appendFileSync(file, `${JSON.stringify({ type: 'message', id: 'after-unsubscribe', message: { role: 'user', content: 'ignored' } })}\n`)
    await new Promise((resolveWait) => setTimeout(resolveWait, 300))
    expect(events).toHaveLength(count)
  })
})

describe('SessionService transcript read admission', () => {
  it('authorizes every caller, coalesces canonical reads, bounds global admission, and isolates results', async () => {
    let active = 0
    let peak = 0
    let releaseReads: (() => void) | undefined
    const gate = new Promise<void>((resolveGate) => { releaseReads = resolveGate })
    const transcriptReader = vi.fn(async (filePath: string) => {
      active += 1
      peak = Math.max(peak, active)
      await gate
      active -= 1
      return [{ id: filePath, role: 'user' as const, parts: [{ type: 'text' as const, text: 'original' }] }]
    })
    const { root, project, service } = setup(undefined, {
      maxPendingTranscriptReads: 2,
      transcriptReader,
    })
    const files = Array.from({ length: 5 }, (_, index) => join(root, `${index}.jsonl`))
    for (const [index, file] of files.entries()) writeSession(file, project, String(index))
    const aliasRoot = join(root, '..', 'sessions-alias')
    symlinkSync(root, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir')
    const alias = join(aliasRoot, '0.jsonl')
    const authorize = vi.spyOn(service, 'requireSessionPath')

    const first = service.read(files[0])
    const duplicate = service.read(files[0])
    const aliased = service.read(alias)
    await vi.waitFor(() => {
      expect(authorize).toHaveBeenCalledTimes(3)
      expect(transcriptReader).toHaveBeenCalledTimes(1)
    })
    const second = service.read(files[1])
    await vi.waitFor(() => expect(transcriptReader).toHaveBeenCalledTimes(2))
    const third = service.read(files[2])
    const fourth = service.read(files[3])
    const admission = service as unknown as { transcriptAdmission: { pendingCount: number } }
    await vi.waitFor(() => expect(admission.transcriptAdmission.pendingCount).toBe(2))

    // Attach the rejection assertion immediately: retaining an already-rejected
    // overflow promise while waiting on the reader gate would leak an unhandled rejection.
    const overflow = service.read(files[4])
    await expect(overflow).rejects.toThrow('Too many transcript reads are pending')
    expect(authorize).toHaveBeenCalledTimes(7)
    expect(admission.transcriptAdmission.pendingCount).toBe(2)
    expect(peak).toBe(2)

    releaseReads?.()
    const results = await Promise.all([first, duplicate, aliased, second, third, fourth])
    expect(transcriptReader).toHaveBeenCalledTimes(4)
    expect(peak).toBeLessThanOrEqual(2)
    // Coalesced canonical reads share one immutable result: the IPC boundary
    // clones per renderer, so main-side pre-clones would be redundant copies.
    expect(results[0]).toBe(results[1])
    expect(results[0]).toBe(results[2])
    expect(results[3]).not.toBe(results[0])
    expect(results[0][0]?.parts).toEqual([{ type: 'text', text: 'original' }])
  })
})

describe('SessionService transcript bounds', () => {
  it('returns a bounded recent suffix of long conversations', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'long.jsonl')
    const lines = [JSON.stringify({ type: 'session', id: 'long', cwd: project })]
    let parentId: string | null = null
    for (let index = 0; index < 450; index += 1) {
      const id = `message-${index}`
      lines.push(JSON.stringify({ type: 'message', id, parentId, message: { role: 'user', content: `recent-${index}` } }))
      parentId = id
    }
    writeFileSync(file, `${lines.join('\n')}\n`)

    const transcript = await service.read(file)
    expect(transcript).toHaveLength(400)
    expect(transcript[0]?.id).toBe('message-50')
    expect(transcript.at(-1)?.id).toBe('message-449')
    expect(transcript.at(-1)?.parts).toEqual([{ type: 'text', text: 'recent-449' }])
  })

  it('caps tool arguments, tool output, and image data before IPC return', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'large-parts.jsonl')
    const largeArgs = `args-start-${'a'.repeat(300_000)}-args-end`
    const largeImage = `image-start-${'i'.repeat(3_000_000)}-image-end`
    const largeOutput = `output-start-${'o'.repeat(300_000)}-output-end`
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'large-parts', cwd: project }),
      JSON.stringify({
        type: 'message', id: 'assistant', parentId: null,
        message: { role: 'assistant', content: [
          { type: 'toolCall', id: 'tool', name: 'large-tool', arguments: largeArgs },
          { type: 'image', mimeType: 'image/png', data: largeImage },
        ] },
      }),
      JSON.stringify({
        type: 'message', id: 'tool-result', parentId: 'assistant',
        message: { role: 'toolResult', toolCallId: 'tool', toolName: 'large-tool', content: largeOutput },
      }),
      '',
    ].join('\n'))

    const transcript = await service.read(file)
    const parts = transcript[0]?.parts ?? []
    const call = parts.find((part) => part.type === 'toolCall')
    const result = parts.find((part) => part.type === 'toolResult')
    const image = parts.find((part) => part.type === 'image')
    expect(typeof call?.args).toBe('string')
    expect((call!.args as string).length).toBeLessThanOrEqual(128 * 1024)
    expect(result?.text.length).toBeLessThanOrEqual(128 * 1024)
    expect(image?.data?.length).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(call?.args).toContain('[truncated]')
    expect(result?.text).toContain('[truncated]')
    expect(image?.data).toContain('[truncated]')
    expect(image?.dataTruncated).toBe(true)
  })


  it('preserves agent messages as a distinct transcript role with only the readable body', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'agent-message.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'agent-message', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'Delegate this task' } }),
      JSON.stringify({
        type: 'custom_message', id: 'handoff', parentId: 'root', customType: 'agent_message', display: true,
        content: '[from child:reviewer]\nAgent-to-agent message received.\n\nThe full envelope should not be shown.',
        details: {
          message: 'Review complete. The project authorization gate was the root cause.',
          from: { sessionName: 'project-reviewer', runtimeKind: 'subagent' },
        },
      }),
      '',
    ].join('\n'))

    const transcript = await service.read(file)
    expect(transcript.at(-1)).toMatchObject({
      id: 'handoff',
      role: 'agent',
      agentName: 'project-reviewer',
      parts: [{ type: 'text', text: 'Review complete. The project authorization gate was the root cause.' }],
    })
  })

  it('nests agent messages inside an assistant work block', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'nested-agent-message.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'nested-agent-message', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'Delegate this task' } }),
      JSON.stringify({ type: 'message', id: 'assistant', parentId: 'root', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Coordinating work' }] } }),
      JSON.stringify({
        type: 'custom_message', id: 'handoff', parentId: 'assistant', customType: 'agent_message', display: true,
        details: { message: 'Review complete.', from: { sessionName: 'project-reviewer' } },
      }),
      JSON.stringify({ type: 'message', id: 'continuation', parentId: 'handoff', message: { role: 'assistant', content: 'Continuing after the review.' } }),
      '',
    ].join('\n'))

    const transcript = await service.read(file)
    expect(transcript).toHaveLength(2)
    expect(transcript[1]).toMatchObject({
      role: 'assistant',
      parts: [
        { type: 'thinking', text: 'Coordinating work' },
        { type: 'agentMessage', text: 'Review complete.', agentName: 'project-reviewer' },
        { type: 'text', text: 'Continuing after the review.' },
      ],
    })
  })

  it('keeps late agent activity nested after an assistant final answer', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'late-agent-message.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'late-agent-message', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'Delegate this task' } }),
      JSON.stringify({ type: 'message', id: 'assistant', parentId: 'root', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Work' }, { type: 'text', text: 'Final answer' }] } }),
      JSON.stringify({ type: 'custom_message', id: 'late', parentId: 'assistant', customType: 'agent_message', display: true, details: { message: 'Late review', from: { sessionName: 'reviewer' } } }),
      '',
    ].join('\n'))

    expect((await service.read(file))[1]?.parts).toEqual([
      { type: 'thinking', text: 'Work' },
      { type: 'text', text: 'Final answer' },
      { type: 'agentMessage', text: 'Late review', agentName: 'reviewer' },
    ])
  })

  it('preserves intercom messages as agent messages with sender name and bodyText', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'intercom-message.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'intercom-message', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'Stand by' } }),
      JSON.stringify({
        type: 'custom_message', id: 'ic-1', parentId: 'root', customType: 'intercom_message', display: true,
        content: '**From work-hub** (C:\\Users\\bskim\\Work)\n\n_id abc_\n\nPlease apply the website updates.',
        details: {
          bodyText: 'Please apply the website updates.',
          from: { id: '43c6a703-37a8-44c2', name: 'work-hub', cwd: 'C:\\Users\\bskim\\Work' },
          message: { id: 'abc', text: 'Please apply the website updates.' },
        },
      }),
      '',
    ].join('\n'))

    const transcript = await service.read(file)
    expect(transcript.at(-1)).toMatchObject({
      id: 'ic-1',
      role: 'agent',
      agentName: 'work-hub',
      parts: [{ type: 'text', text: 'Please apply the website updates.' }],
    })
  })

  it('maps informational custom messages to tool activity instead of system errors', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'ipython-state.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'ipython-state', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'Restore state' } }),
      JSON.stringify({ type: 'custom_message', id: 'state', parentId: 'root', customType: 'ipython_state_restored', display: true, content: 'Kernel state restored.' }),
      '',
    ].join('\n'))

    expect((await service.read(file)).at(-1)).toMatchObject({
      role: 'tool',
      parts: [
        { type: 'toolCall', name: 'IPython State Restored' },
        { type: 'toolResult', name: 'IPython State Restored', text: 'Kernel state restored.' },
      ],
    })
  })

  it('preserves goal summaries as a distinct readable transcript role', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'goal-summary.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'goal-summary', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'Start a goal' } }),
      JSON.stringify({
        type: 'custom_message', id: 'goal', parentId: 'root', customType: 'goal_context', display: true,
        content: '<goal_context>Internal control envelope that should stay hidden.</goal_context>',
        details: {
          kind: 'created',
          goalId: 'goal-1',
          objective: 'Ship the transcript activity refinements.',
          status: 'active',
          continuationsUsed: 0,
        },
      }),
      '',
    ].join('\n'))

    const transcript = await service.read(file)
    expect(transcript.at(-1)).toMatchObject({
      id: 'goal',
      role: 'goal',
      parts: [{ type: 'text', text: 'Ship the transcript activity refinements.' }],
    })
    expect(JSON.stringify(transcript)).not.toContain('<goal_context>')
  })

  it('reconstructs only the final parent branch and merges assistant tool activity', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'branch.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session', id: 'branch', cwd: project }),
      JSON.stringify({ type: 'message', id: 'root', parentId: null, message: { role: 'user', content: 'keep-root' } }),
      JSON.stringify({ type: 'message', id: 'discarded', parentId: 'root', message: { role: 'user', content: 'discard-me' } }),
      JSON.stringify({
        type: 'message', id: 'assistant', parentId: 'root',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call', name: 'lookup', arguments: { query: 'value' } }] },
      }),
      JSON.stringify({
        type: 'message', id: 'result', parentId: 'assistant',
        message: { role: 'toolResult', toolCallId: 'call', toolName: 'lookup', content: 'tool-output' },
      }),
      JSON.stringify({
        type: 'message', id: 'continuation', parentId: 'result',
        message: { role: 'assistant', content: [{ type: 'text', text: 'final-answer' }] },
      }),
      '',
    ].join('\n'))

    const transcript = await service.read(file)
    expect(transcript.map((message) => message.id)).toEqual(['root', 'assistant'])
    expect(transcript[1]?.parts.map((part) => part.type)).toEqual(['toolCall', 'toolResult', 'text'])
    expect(transcript[1]?.parts.at(-1)).toEqual({ type: 'text', text: 'final-answer' })
  })
})


describe('SessionService orchestration', () => {
  it('snapshots runtimes once per list() instead of once per session', async () => {
    const { root, project, service } = setup()
    for (let index = 0; index < 5; index += 1) writeSession(join(root, `snapshot-${index}.jsonl`), project, `snapshot-${index}`)
    const running = await service.requireSessionPath(join(root, 'snapshot-0.jsonl'))
    const get = vi.fn(() => undefined)
    const all = vi.fn(() => [{ sessionFile: running, isStreaming: true }])
    service.bindRuntimeHooks({ get, all, stop: async () => undefined, rename: async () => false })

    const records = await service.list()

    expect(records).toHaveLength(5)
    expect(records.find((record) => record.filePath === running)?.status).toBe('running')
    expect(records.filter((record) => record.status === 'running')).toHaveLength(1)
    expect(all).toHaveBeenCalledTimes(1)
    expect(get).not.toHaveBeenCalled()
  })

  it('marks a session running and stops its runtime when the agent reports the file via a symlinked root', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-sessions-symlink-')); dirs.push(dir)
    const realRoot = join(dir, 'real-sessions'); mkdirSync(realRoot)
    const aliasRoot = join(dir, 'alias-sessions'); symlinkSync(realRoot, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir')
    const project = join(dir, 'project'); mkdirSync(project)
    const file = join(realRoot, 'runtime.jsonl')
    writeSession(file, project, 'runtime')
    const aliasFile = join(aliasRoot, 'runtime.jsonl')

    const executable = join(dir, 'symlink-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'runtime', sessionFile: ${JSON.stringify(aliasFile)}, isStreaming: true } })
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    let agentPath = executable
    if (process.platform === 'win32') {
      const dist = join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist')
      mkdirSync(dist, { recursive: true })
      writeFileSync(join(dist, 'cli.js'), readFileSync(executable))
      agentPath = join(dir, 'pi.cmd')
      writeFileSync(agentPath, '@echo off\r\n"%_prog%" "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js" %*\r\n')
    }
    const manager = new AgentRpcManager(agentPath, async (cwd) => cwd, async (path) => path)
    try {
      const runtime = await manager.start({ cwd: project })
      expect(runtime.sessionFile).toBe(realpathSync(file))

      const service = new SessionService(new JsonStateStore(join(dir, 'state.json')), null)
      Object.defineProperty(service, 'sessionRoot', { value: realRoot })
      service.bindRuntimeHooks({
        get: (path) => manager.getForSession(path),
        stop: async (path) => { await manager.stopForSession(path) },
        rename: async () => false,
      })

      expect((await service.list())[0]?.status).toBe('running')
      await expect(service.archive(file)).resolves.toBe(true)
      await waitUntil(() => manager.list().length === 0, 8_000)
    } finally {
      await manager.stopAll()
    }
  }, 15_000)

  it('overlays runtime state and preserves archive and rename hook semantics', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'runtime.jsonl')
    writeSession(file, project, 'runtime')
    const safePath = await service.requireSessionPath(file)
    const stop = vi.fn(async () => undefined)
    const rename = vi.fn(async () => true)
    service.bindRuntimeHooks({
      get: (candidate) => candidate === safePath ? { isStreaming: true } : undefined,
      stop,
      rename,
    })

    expect((await service.list())[0]?.status).toBe('running')
    await expect(service.rename(file, '  Renamed session  ')).resolves.toBe(true)
    expect(rename).toHaveBeenCalledWith(safePath, 'Renamed session')
    await expect(service.rename(file, '-invalid')).rejects.toThrow('title contains invalid characters')

    await expect(service.archive(file)).resolves.toBe(true)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(await service.list()).toEqual([])
    expect((await service.list(undefined, true))[0]?.archived).toBe(true)

    await expect(service.archive(file, false)).resolves.toBe(true)
    expect(stop).toHaveBeenCalledTimes(1)
    expect((await service.list())[0]?.archived).toBe(false)
  })

  it('preserves completed status when an idle runtime is cached for the session', async () => {
    const { root, project, service } = setup()
    const file = join(root, 'completed.jsonl')
    writeSession(file, project, 'completed')
    appendFileSync(file, `${JSON.stringify({ type: 'message', id: 'completed-reply', parentId: 'completed-message', message: { role: 'assistant', content: 'done' } })}\n`)
    const safePath = await service.requireSessionPath(file)
    service.bindRuntimeHooks({
      get: (candidate) => candidate === safePath ? { isStreaming: false } : undefined,
      stop: async () => undefined,
      rename: async () => false,
    })

    expect((await service.list())[0]?.status).toBe('complete')
  })

  it('calls renameFile only when the runtime hook returns false and the CLI path is null', async () => {
    const renameFile = vi.fn(() => true)
    const { root, project, service } = setup(undefined, { renameFile })
    const file = join(root, 'offline.jsonl')
    writeSession(file, project, 'offline')
    const safePath = await service.requireSessionPath(file)
    const runtimeRename = vi.fn(async () => false)
    service.bindRuntimeHooks({
      get: () => undefined,
      stop: async () => undefined,
      rename: runtimeRename,
    })

    await expect(service.rename(file, 'Offline title')).resolves.toBe(true)
    expect(runtimeRename).toHaveBeenCalledWith(safePath, 'Offline title')
    expect(renameFile).toHaveBeenCalledWith(safePath, 'Offline title')
    expect(renameFile).toHaveBeenCalledTimes(1)

    renameFile.mockClear()
    runtimeRename.mockImplementation(async () => true)
    await expect(service.rename(file, 'Live title')).resolves.toBe(true)
    expect(renameFile).not.toHaveBeenCalled()
  })

})
