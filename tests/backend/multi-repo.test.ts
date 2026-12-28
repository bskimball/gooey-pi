import { execFileSync } from 'node:child_process'
import { GitService } from '../../apps/desktop/electron/main/git'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { discoverProjectRepositories, parseCodeWorkspaceFile } from '../../apps/desktop/electron/main/multi-repo'
import { ProjectService } from '../../apps/desktop/electron/main/projects'
import { JsonStateStore } from '../../apps/desktop/electron/main/store'

const dialog = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showMessageBox: vi.fn() }))
vi.mock('electron', () => ({ dialog }))

let dir: string
let root: string
let extra: string
let file: string
let store: JsonStateStore
let service: ProjectService
function folder(...parts: string[]) {
  const path = join(dir, ...parts)
  mkdirSync(path, { recursive: true })
  return path
}
async function load() {
  store = new JsonStateStore(join(dir, 'state.json'))
  await store.ready()
  service = new ProjectService(store, () => null)
}
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'multi-repo-')))
  root = folder('root')
  extra = folder('extra')
  file = join(dir, 'demo.code-workspace')
  writeFileSync(file, '{"folders":[{"path":"root"}]}')
  await load()
})
afterEach(async () => {
  await store.beginShutdown()
  rmSync(dir, { recursive: true, force: true })
  vi.resetAllMocks()
})

it('discovers shallow repositories under granted roots, pruning worktrees, symlinks and ignored paths', async () => {
  for (const path of ['root', 'extra', 'root/web', 'root/web/nested', 'root/packages/api', 'root/packages/private',
    'root/node_modules/package', 'root/out', 'root/a/b/deep', 'root/ignored', 'outside']) folder(path, '.git')
  writeFileSync(join(folder('root', 'linked'), '.git'), 'gitdir: ../outside/.git/worktrees/linked')
  symlinkSync(root, join(root, 'loop'), 'junction')
  symlinkSync(join(dir, 'outside'), join(root, 'escape'), 'junction')
  const repos = await discoverProjectRepositories([root, extra], ['ignored', 'packages/private'])
  expect(repos.map(repo => repo.path)).toEqual([root, extra, join(root, 'web'), join(root, 'packages', 'api')])
  expect(repos[0]).toMatchObject({ isPrimary: true, isExtraFolder: false })
  expect(repos[1]).toMatchObject({ isPrimary: false, isExtraFolder: true })
  expect(repos[3].relativePath).toBe('packages/api')
})

it('caps discovery at 64 repositories and workspace import at 32 distinct folders', async () => {
  const folders = Array.from({ length: 66 }, (_, index) => {
    const path = 'root/repo' + index
    folder(path, '.git')
    return { path }
  })
  writeFileSync(file, JSON.stringify({ folders }))
  expect(await discoverProjectRepositories([root])).toHaveLength(64)
  const workspace = await parseCodeWorkspaceFile(file)
  expect(workspace.extraFolders).toHaveLength(31)
  expect(workspace.skipped).toBe(34)
})

it('decodes JSONC without modifying string literals and rejects missing, duplicate and broad roots', async () => {
  writeFileSync(file, `{ // paths relative to the workspace
    "folders": [
      {"name": "https://example/*test*/,}", "path":"root",}, /* note */
      {"path":"./root"}, {"path":"missing"}, {"path":${JSON.stringify(extra)}},
      {"path":${JSON.stringify(homedir())}}, {"path":${JSON.stringify(parse(root).root)}},
    ],
  }`)
  expect(await parseCodeWorkspaceFile(file)).toEqual({ name: 'demo', primaryFolder: root, extraFolders: [extra], skipped: 4 })
  writeFileSync(file, JSON.stringify({ folders: [{ path: homedir() }] }))
  await expect(parseCodeWorkspaceFile(file)).rejects.toThrow(/no eligible/)
  writeFileSync(file, '{"folders":[{"path":1}]}')
  await expect(parseCodeWorkspaceFile(file)).rejects.toThrow()
  writeFileSync(file, ' '.repeat(256 * 1024 + 1))
  await expect(parseCodeWorkspaceFile(file)).rejects.toThrow(/256 KiB/)
})

it('persists folder identities and revokes access on replacement and detach without deleting files', async () => {
  const project = (await service.importCodeWorkspace(file))!
  await expect(service.addFolder(project.id, homedir())).rejects.toThrow(/Broad/)
  await expect(service.authorizeCwd(extra)).rejects.toThrow()
  const linked = await service.addFolder(project.id, extra)
  expect(linked?.extraFolders).toEqual([extra])
  expect(store.getProjects()[0].extraFolderIdentities?.[extra]).toBeDefined()
  await store.beginShutdown()
  await load()
  expect(await service.authorizeCwd(extra)).toBe(extra)
  writeFileSync(join(extra, 'file.txt'), 'hello')
  expect(await service.readTextFile(extra, 'file.txt')).toMatchObject({ text: 'hello' })
  expect((await service.listFiles(extra)).entries).toContainEqual({ path: 'file.txt', type: 'file' })
  renameSync(extra, join(dir, 'old'))
  folder('extra', '.git')
  await expect(service.authorizeCwd(extra)).rejects.toThrow()
  expect(await service.listRepositories(project.id)).toEqual([])
  await service.addFolder(project.id, extra)
  writeFileSync(join(extra, 'file.txt'), 'kept')
  await expect(service.removeFolder(project.id, root)).rejects.toThrow()
  await service.removeFolder(project.id, extra)
  await expect(service.authorizeCwd(extra)).rejects.toThrow()
  await expect(service.readTextFile(extra, 'file.txt')).rejects.toThrow()
  expect(readFileSync(join(extra, 'file.txt'), 'utf8')).toBe('kept')
  expect(await service.authorizeCwd(root)).toBe(root)
})

it('previews picker grants, updates the same project and loads fresh repository branches', async () => {
  folder('root', 'api', '.git')
  folder('root', 'ignored', '.git')
  folder('extra', '.git')
  writeFileSync(join(root, 'apex.json'), '{"ignorePaths":["ignored"]}')
  const original = await service.importCodeWorkspace(file)
  writeFileSync(file, '{"folders":[{"path":"root"},{"path":"extra"}]}')
  dialog.showOpenDialog.mockResolvedValue({ filePaths: [file] })
  dialog.showMessageBox.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
  expect(await service.importCodeWorkspace()).toBeNull()
  await expect(service.authorizeCwd(extra)).rejects.toThrow()
  const updated = (await service.importCodeWorkspace())!
  expect(updated).toMatchObject({ id: original!.id, extraFolders: [extra], folders: [root, extra] })
  service.bindProviders({ sessions: async () => [], branch: async path => path === extra ? 'feature' : 'main' })
  expect((await service.listRepositories(updated.id)).map(repo => [repo.name, repo.branch])).toEqual([['extra', 'feature'], ['api', 'main']])
})

it('keeps a separately granted project when its linked workspace is removed', async () => {
  const workspace = (await service.importCodeWorkspace(file))!
  dialog.showOpenDialog.mockResolvedValue({ filePaths: [extra] })
  const other = (await service.add())!
  await service.addFolder(workspace.id, extra)
  await service.remove(workspace.id)
  expect((await service.list()).map(project => project.id)).toEqual([other.id])
  expect(await service.authorizeCwd(extra)).toBe(extra)
  await expect(service.authorizeCwd(root)).rejects.toThrow()
})

it('guards Git reads and mutations with the linked grant', async () => {
  execFileSync('git', ['init', '-q', '-b', 'demo'], { cwd: extra })
  writeFileSync(join(extra, 'file.txt'), 'content')
  const git = new GitService(path => service.authorizeCwd(path), path => service.authorizeReadOnlyCwd(path))
  service.bindProviders({ sessions: async () => [], branch: path => git.branch(path) })
  const project = (await service.importCodeWorkspace(file))!
  await service.addFolder(project.id, extra)
  expect(await service.listRepositories(project.id)).toMatchObject([{ path: extra, branch: 'demo' }])
  expect(await git.stage(extra, ['file.txt'])).toBe(true)
  await service.removeFolder(project.id, extra)
  await expect(git.stage(extra, ['file.txt'])).rejects.toThrow()
})
