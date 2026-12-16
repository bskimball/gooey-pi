import { watch, type WatchListener } from 'node:fs'
import { IGNORED_PROJECT_DIRECTORIES } from './projects'

type WatchFactory = (
  root: string,
  options: { recursive: true; persistent: false },
  listener: WatchListener<string>,
) => {
  close(): void
  on(event: 'error', listener: (error: Error) => void): unknown
}
type Send = (event: { root: string }) => void

interface Subscription {
  requestedRoot: string
  watcher: ReturnType<WatchFactory>
  timer?: NodeJS.Timeout
}

interface Owner {
  generation: number
  subscriptions: Map<string, Subscription>
  send: Send
}

export class WorkspaceFileWatcher {
  private readonly owners = new Map<number, Owner>()
  private readonly watchFactory: WatchFactory
  private readonly debounceMs: number

  constructor(options: { watchFactory?: WatchFactory; debounceMs?: number } = {}) {
    this.watchFactory = options.watchFactory ?? watch
    this.debounceMs = options.debounceMs ?? 200
  }

  async watch(
    webContentsId: number,
    roots: readonly string[],
    authorize: (root: string) => Promise<string>,
    send: Send,
  ): Promise<void> {
    const owner: Owner = this.owners.get(webContentsId) ?? { generation: 0, subscriptions: new Map(), send }
    this.owners.set(webContentsId, owner)
    const generation = ++owner.generation
    const requested = new Map<string, string>()
    for (const root of new Set(roots)) {
      try {
        const canonical = await authorize(root)
        if (!requested.has(canonical)) requested.set(canonical, root)
      } catch {
        // One missing or revoked root should not prevent watching the others.
      }
      if (this.owners.get(webContentsId) !== owner || owner.generation !== generation) return
    }

    owner.send = send
    for (const [canonical, subscription] of owner.subscriptions) {
      const root = requested.get(canonical)
      if (root === undefined) this.close(owner, canonical)
      else subscription.requestedRoot = root
    }
    for (const [canonical, requestedRoot] of requested) {
      if (owner.subscriptions.has(canonical)) continue
      try {
        const watcher = this.watchFactory(canonical, { recursive: true, persistent: false }, (_, filename) => {
          const current = owner.subscriptions.get(canonical)
          if (current?.watcher !== watcher) return
          if (typeof filename === 'string' && filename.split(/[\\/]/).some((part) => IGNORED_PROJECT_DIRECTORIES.has(part))) return
          clearTimeout(current.timer)
          current.timer = setTimeout(() => {
            current.timer = undefined
            owner.send({ root: current.requestedRoot })
          }, this.debounceMs)
          current.timer.unref?.()
        })
        owner.subscriptions.set(canonical, { requestedRoot, watcher })
        watcher.on('error', () => {
          if (owner.subscriptions.get(canonical)?.watcher === watcher) this.close(owner, canonical)
        })
      } catch {
        // Recursive watches are unavailable on some filesystems.
        this.close(owner, canonical)
      }
    }
  }

  private close(owner: Owner, canonical: string): void {
    const subscription = owner.subscriptions.get(canonical)
    if (!subscription) return
    owner.subscriptions.delete(canonical)
    clearTimeout(subscription.timer)
    subscription.watcher.close()
  }

  release(webContentsId: number): void {
    const owner = this.owners.get(webContentsId)
    if (!owner) return
    this.owners.delete(webContentsId)
    for (const root of owner.subscriptions.keys()) this.close(owner, root)
  }

  dispose(): void {
    for (const id of this.owners.keys()) this.release(id)
  }
}
