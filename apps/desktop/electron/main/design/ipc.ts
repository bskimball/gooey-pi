import { basename, extname } from 'node:path'
import { BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron'
import {
  cleanDesignFile,
  cleanWorkspaceSlug,
  isDesignPreset,
  MAX_DESIGN_PINS,
  type DesignExportFormat,
  type DesignFrameDiagnostics,
  type DesignFrameLayout,
  type DesignPin,
  type DesignPreset,
  type DesignSelection,
  type DesignState,
} from 'apex-core/design'
import * as S from 'effect/Schema'
import { getOrUndefined } from 'effect/Option'
import { requireRecord, requireString } from 'apex-core/validation'
import type { DesignBridge } from './agent-bridge'
import { captureApp } from './app-capture'
import { renderDesignExport } from './export'
import type { DesignStoreService } from './store'

export interface DesignIpcDeps {
  store: DesignStoreService
  bridge?: Pick<DesignBridge, 'reportState'>
  authorizeProjectPath(path: string): Promise<string>
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void
}

function requireSlug(raw: unknown): string {
  const s = requireString(raw, 'slug', { min: 1, max: 80, trim: true })
  const clean = cleanWorkspaceSlug(s)
  if (!clean) throw new TypeError(`Invalid workspace slug: ${s}`)
  return clean
}

function requireFile(raw: unknown): string {
  const f = requireString(raw, 'file', { min: 1, max: 512, trim: true })
  const clean = cleanDesignFile(f)
  if (!clean) throw new TypeError(`Invalid design file path: ${f}`)
  return clean
}

function optionalPreset(raw: unknown): DesignPreset | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (!isDesignPreset(raw)) throw new TypeError('Invalid design preset')
  return raw
}

const size = S.Finite.check(S.isGreaterThan(0))
const decodeRect = S.decodeUnknownOption(S.Struct({ x: S.Finite, y: S.Finite, width: size, height: size }))
const decodeSize = S.decodeUnknownOption(size)

function sanitizeReportedState(raw: unknown): DesignState {
  const rec = requireRecord(raw, 'state')
  const open = rec.open === true
  const workspace = typeof rec.workspace === 'string' ? cleanWorkspaceSlug(rec.workspace) : undefined
  const workspacePath = typeof rec.workspacePath === 'string' && rec.workspacePath.length <= 4096 ? rec.workspacePath : undefined
  const activeFile = typeof rec.activeFile === 'string' ? cleanDesignFile(rec.activeFile) : undefined

  let selection: DesignSelection | undefined
  if (rec.selection && typeof rec.selection === 'object') {
    const s = rec.selection as Record<string, unknown>
    const file = typeof s.file === 'string' ? cleanDesignFile(s.file) : undefined
    const tag = typeof s.tag === 'string' ? s.tag.slice(0, 64) : undefined
    const selector = typeof s.selector === 'string' ? s.selector.slice(0, 512) : undefined
    if (file && tag && selector) {
      selection = {
        file,
        rect: getOrUndefined(decodeRect(s.rect)),
        ...(typeof s.nodeId === 'string' ? { nodeId: s.nodeId.slice(0, 64) } : {}),
        ...(s.dynamic === true ? { dynamic: true } : {}),
        tag,
        ...(typeof s.id === 'string' ? { id: s.id.slice(0, 128) } : {}),
        classes: Array.isArray(s.classes) ? s.classes.filter((c): c is string => typeof c === 'string').slice(0, 32).map((c) => c.slice(0, 128)) : [],
        selector,
        ...(typeof s.text === 'string' ? { text: s.text.slice(0, 1000) } : {}),
        ...(s.lines && typeof s.lines === 'object' && typeof (s.lines as { start?: unknown }).start === 'number' && typeof (s.lines as { end?: unknown }).end === 'number'
          ? { lines: { start: Math.max(1, Math.round((s.lines as { start: number }).start)), end: Math.max(1, Math.round((s.lines as { end: number }).end)) } }
          : {}),
      }
    }
  }

  const pins: DesignPin[] = []
  if (Array.isArray(rec.pins)) {
    for (const item of rec.pins.slice(0, MAX_DESIGN_PINS)) {
      if (!item || typeof item !== 'object') continue
      const p = item as Record<string, unknown>
      const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 128) : undefined
      const ws = typeof p.workspace === 'string' ? cleanWorkspaceSlug(p.workspace) : undefined
      const file = typeof p.file === 'string' ? cleanDesignFile(p.file) : undefined
      const tag = typeof p.tag === 'string' ? p.tag.slice(0, 64) : undefined
      const selector = typeof p.selector === 'string' ? p.selector.slice(0, 512) : undefined
      const note = typeof p.note === 'string' ? p.note.slice(0, 4000) : undefined
      if (!id || !ws || !file || !tag || !selector || !note) continue
      pins.push({
        id,
        workspace: ws,
        file,
        ...(typeof p.nodeId === 'string' ? { nodeId: p.nodeId.slice(0, 64) } : {}),
        tag,
        selector,
        ...(p.lines && typeof p.lines === 'object' && typeof (p.lines as { start?: unknown }).start === 'number' && typeof (p.lines as { end?: unknown }).end === 'number'
          ? { lines: { start: Math.max(1, Math.round((p.lines as { start: number }).start)), end: Math.max(1, Math.round((p.lines as { end: number }).end)) } }
          : {}),
        ...(typeof p.text === 'string' ? { text: p.text.slice(0, 500) } : {}),
        note,
        frameWidth: getOrUndefined(decodeSize(p.frameWidth)),
        frameHeight: getOrUndefined(decodeSize(p.frameHeight)),
        rect: getOrUndefined(decodeRect(p.rect)),
        x: typeof p.x === 'number' && Number.isFinite(p.x) ? Math.round(p.x) : 0,
        y: typeof p.y === 'number' && Number.isFinite(p.y) ? Math.round(p.y) : 0,
        at: typeof p.at === 'number' && Number.isFinite(p.at) ? p.at : Date.now(),
      })
    }
  }

  const boundedStrings = (rawList: unknown): string[] | undefined => {
    if (!Array.isArray(rawList)) return undefined
    const out = rawList
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, 12)
      .map((item) => item.trim().slice(0, 240))
    return out.length ? out : undefined
  }
  const boundedDim = (val: unknown): number | undefined =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(0, Math.min(32_768, Math.round(val))) : undefined

  let frameDiagnostics: Record<string, DesignFrameDiagnostics> | undefined
  if (rec.frameDiagnostics && typeof rec.frameDiagnostics === 'object' && !Array.isArray(rec.frameDiagnostics)) {
    const cleanMap: Record<string, DesignFrameDiagnostics> = {}
    for (const [rawFile, rawDiag] of Object.entries(rec.frameDiagnostics as Record<string, unknown>).slice(0, 40)) {
      const file = cleanDesignFile(rawFile)
      if (!file || !rawDiag || typeof rawDiag !== 'object' || Array.isArray(rawDiag)) continue
      const d = rawDiag as Record<string, unknown>
      const errors = boundedStrings(d.errors)
      const cspViolations = boundedStrings(d.cspViolations)
      const missingAssets = boundedStrings(d.missingAssets)
      const externalResources = boundedStrings(d.externalResources)
      const warnings = boundedStrings(d.warnings)
      const emptyRender = d.emptyRender === true ? true : undefined
      const scrollWidth = boundedDim(d.scrollWidth)
      const scrollHeight = boundedDim(d.scrollHeight)
      const viewportWidth = boundedDim(d.viewportWidth)
      const viewportHeight = boundedDim(d.viewportHeight)
      const updatedAt = typeof d.updatedAt === 'number' && Number.isFinite(d.updatedAt) ? d.updatedAt : undefined
      const entry: DesignFrameDiagnostics = {
        ...(errors ? { errors } : {}),
        ...(cspViolations ? { cspViolations } : {}),
        ...(missingAssets ? { missingAssets } : {}),
        ...(externalResources ? { externalResources } : {}),
        ...(warnings ? { warnings } : {}),
        ...(emptyRender ? { emptyRender } : {}),
        ...(scrollWidth !== undefined ? { scrollWidth } : {}),
        ...(scrollHeight !== undefined ? { scrollHeight } : {}),
        ...(viewportWidth !== undefined ? { viewportWidth } : {}),
        ...(viewportHeight !== undefined ? { viewportHeight } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      }
      if (Object.keys(entry).length) cleanMap[file] = entry
    }
    if (Object.keys(cleanMap).length) frameDiagnostics = cleanMap
  }

  return {
    open,
    ...(workspace ? { workspace } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(activeFile ? { activeFile } : {}),
    ...(selection ? { selection } : {}),
    pins,
    ...(frameDiagnostics ? { frameDiagnostics } : {}),
    updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
  }
}

export function registerDesignIpc(deps: DesignIpcDeps): void {
  const { store, bridge, authorizeProjectPath, handle } = deps

  const resolveAuthorizedCwd = async (raw: unknown): Promise<string | undefined> => {
    if (raw === undefined || raw === null || raw === '') return undefined
    const cwd = requireString(raw, 'cwd', { min: 1, max: 4096, trim: true })
    return authorizeProjectPath(cwd)
  }

  handle('design:list-workspaces', async (_event, rawCwd) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.listWorkspaces(cwd)
  })

  handle('design:read-workspace', async (_event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.readWorkspace(cwd, requireSlug(rawSlug))
  })

  handle('design:create-workspace', async (_event, rawCwd, rawInput) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const input = rawInput === undefined ? {} : requireRecord(rawInput, 'input')
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : undefined
    const slug = typeof input.slug === 'string' && input.slug.trim() ? requireSlug(input.slug) : undefined
    const preset = optionalPreset(input.preset)
    const blank = typeof input.blank === 'boolean' ? input.blank : undefined
    return store.createWorkspace(cwd, { name, slug, preset, blank })
  })

  handle('design:rename-workspace', async (_event, rawCwd, rawSlug, rawName) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const name = requireString(rawName, 'name', { min: 1, max: 120, trim: true })
    return store.renameWorkspace(cwd, requireSlug(rawSlug), name)
  })

  handle('design:delete-workspace', async (_event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.deleteWorkspace(cwd, requireSlug(rawSlug))
  })

  handle('design:capture-app', async (event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return captureApp(store, event.sender, cwd, requireSlug(rawSlug))
  })

  handle('design:add-frame', async (_event, rawCwd, rawSlug, rawInput) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const input = rawInput === undefined ? {} : requireRecord(rawInput, 'input')
    const file = typeof input.file === 'string' && input.file.trim() ? requireFile(input.file) : undefined
    const label = typeof input.label === 'string' ? input.label.trim().slice(0, 120) : undefined
    const preset = optionalPreset(input.preset)
    const html = typeof input.html === 'string' ? input.html : undefined
    const kind = S.decodeUnknownSync(S.UndefinedOr(S.Literals(['html', 'whiteboard'])))(input.kind)
    return store.addFrame(cwd, requireSlug(rawSlug), { kind, file, label, preset, html })
  })

  handle('design:update-frame', async (_event, rawCwd, rawSlug, rawFile, rawPatch) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const patch = requireRecord(rawPatch, 'patch')
    const cleanPatch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>> = {}
    if (typeof patch.x === 'number' && Number.isFinite(patch.x)) cleanPatch.x = patch.x
    if (typeof patch.y === 'number' && Number.isFinite(patch.y)) cleanPatch.y = patch.y
    if (typeof patch.width === 'number' && Number.isFinite(patch.width)) cleanPatch.width = patch.width
    if (typeof patch.height === 'number' && Number.isFinite(patch.height)) cleanPatch.height = patch.height
    if (typeof patch.label === 'string') cleanPatch.label = patch.label.slice(0, 120)
    if (patch.preset !== undefined) cleanPatch.preset = optionalPreset(patch.preset)
    return store.updateFrame(cwd, requireSlug(rawSlug), requireFile(rawFile), cleanPatch)
  })

  handle('design:rename-frame', async (_event, rawCwd, rawSlug, rawFile, rawTo) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.renameFrame(cwd, requireSlug(rawSlug), requireFile(rawFile), requireFile(rawTo))
  })

  handle('design:duplicate-frame', async (_event, rawCwd, rawSlug, rawFile) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.duplicateFrame(cwd, requireSlug(rawSlug), requireFile(rawFile))
  })

  handle('design:delete-frame', async (_event, rawCwd, rawSlug, rawFile) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.deleteFrame(cwd, requireSlug(rawSlug), requireFile(rawFile))
  })

  handle('design:read-board', async (_event, cwd, slug, file) => store.readBoard(await resolveAuthorizedCwd(cwd), requireSlug(slug), requireFile(file)))
  handle('design:write-board', async (_event, cwd, slug, file, document, revision) =>
    store.writeBoard(await resolveAuthorizedCwd(cwd), requireSlug(slug), requireFile(file), document, S.decodeUnknownSync(S.NonEmptyString)(revision)),
  )
  handle('design:save-board-snapshot', async (_event, cwd, slug, file, bytes) =>
    store.saveBoardSnapshot(await resolveAuthorizedCwd(cwd), requireSlug(slug), requireFile(file), S.decodeUnknownSync(S.Uint8Array)(bytes)),
  )

  handle('design:read-bundle', async (_event, rawCwd, rawSlug, rawFile) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.readBundle(cwd, requireSlug(rawSlug), requireFile(rawFile))
  })

  handle('design:read-image-asset', async (_event, rawCwd, rawSlug, rawFile) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.readImageAsset(cwd, requireSlug(rawSlug), requireFile(rawFile))
  })

  handle('design:write-html', async (_event, rawCwd, rawSlug, rawFile, rawHtml, rawExpectedRevision) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    if (typeof rawHtml !== 'string') throw new TypeError('html must be a string')
    const expectedRevision = typeof rawExpectedRevision === 'string' && rawExpectedRevision.trim()
      ? rawExpectedRevision.trim().slice(0, 128)
      : undefined
    return store.writeHtml(cwd, requireSlug(rawSlug), requireFile(rawFile), rawHtml, expectedRevision)
  })

  // Main-process picker owns source selection; renderer cannot supply arbitrary host paths.
  handle('design:import-files', async (event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const slug = typeof rawSlug === 'string' && rawSlug.trim() ? requireSlug(rawSlug) : undefined
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const picked = await dialog.showOpenDialog(win!, {
      title: 'Import HTML or Image into Design',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Design Files (HTML & Images)', extensions: ['html', 'htm', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'] },
        { name: 'Whiteboards (.board.json)', extensions: ['json'] },
        { name: 'HTML Files', extensions: ['html', 'htm'] },
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif'] },
      ],
    })
    if (picked.canceled || !picked.filePaths.length) return null
    return store.importFilePaths(cwd, slug, picked.filePaths)
  })

  handle('design:import-bytes', async (_event, rawCwd, rawSlug, rawFiles) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const slug = typeof rawSlug === 'string' && rawSlug.trim() ? requireSlug(rawSlug) : undefined
    if (!Array.isArray(rawFiles) || !rawFiles.length || rawFiles.length > 20) {
      throw new TypeError('files must be a non-empty array of up to 20 items')
    }
    let activeSlug = slug
    let workspace: ReturnType<DesignStoreService['importFileBytes']>['workspace'] | null = null
    const frames: DesignFrameLayout[] = []
    for (const item of rawFiles) {
      const rec = requireRecord(item, 'file')
      const name = requireString(rec.name, 'name', { min: 1, max: 256, trim: true })
      const base64 = requireString(rec.base64, 'base64', { min: 1, max: 35_000_000 })
      const res = store.importFileBytes(cwd, {
        workspace: activeSlug,
        name,
        bytes: Buffer.from(base64, 'base64'),
      })
      workspace = res.workspace
      activeSlug = res.workspace.slug
      frames.push(res.frame)
    }
    if (!workspace) throw new Error('No files imported')
    return { workspace, frames }
  })

  // Main-process picker owns folder selection; renderer cannot supply arbitrary host directories.
  handle('design:import-folder', async (event, rawCwd, rawName) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
    const picked = await dialog.showOpenDialog(win!, {
      title: 'Import Folder into Design (must contain index.html)',
      properties: ['openDirectory'],
    })
    if (picked.canceled || !picked.filePaths[0]) return null
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 120) : undefined
    return store.importFolder(cwd, picked.filePaths[0], name)
  })

  handle('design:export-frame', async (event, rawCwd, rawSlug, rawFile, rawFormat, rawScale, rawSaveAs) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const slug = requireSlug(rawSlug)
    const file = requireFile(rawFile)
    const fmt = requireString(rawFormat, 'format', { min: 1, max: 16, trim: true }).toLowerCase()
    if (fmt !== 'html' && fmt !== 'png' && fmt !== 'pdf') {
      throw new TypeError('format must be one of: html, png, pdf')
    }
    const format = fmt as DesignExportFormat
    const scale = rawScale === 1 ? 1 : 2
    let targetPath: string | undefined
    if (rawSaveAs === true) {
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
      const stem = basename(file, extname(file))
      const ext = format === 'html' ? 'html' : format
      const saved = await dialog.showSaveDialog(win!, {
        title: `Export ${file} as ${format.toUpperCase()}`,
        defaultPath: `${stem}${format === 'html' ? '-standalone' : ''}.${ext}`,
        filters: [{ name: format.toUpperCase(), extensions: [ext] }],
      })
      if (saved.canceled || !saved.filePath) return null
      targetPath = saved.filePath
    }
    return renderDesignExport(store, { cwd, workspace: slug, file, format, scale, targetPath })
  })

  handle('design:report-state', (event, rawSessionFile, rawState) => {
    const sessionFile = typeof rawSessionFile === 'string' && rawSessionFile.trim() ? rawSessionFile.trim().slice(0, 4096) : undefined
    bridge?.reportState(sessionFile, sanitizeReportedState(rawState), event.sender)
  })

  handle('design:watch-workspace', async (_event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const slug = rawSlug === null || rawSlug === undefined ? null : rawSlug === '' ? '' : requireSlug(rawSlug)
    store.watchWorkspace(cwd, slug)
  })
}
