/**
 * Reference-counted coordinator for `window.apex.specialists.watchWorkers(...)`.
 *
 * The main-process IPC `specialists:watch-workers` replaces the subscriber's entire
 * watched worker list. Centralizing subscriptions here lets multiple broken-out
 * sub-agent tabs stream live filesystem updates simultaneously without clobbering
 * each other's watch lists.
 */

type WorkerListener = () => void

const listenersByPath = new Map<string, Set<WorkerListener>>()
let unsubscribePush: (() => void) | null = null
let lastSyncedSignature = ''

function syncWatchSet() {
  const api = typeof window !== 'undefined' ? window.apex?.specialists : undefined
  if (typeof api?.watchWorkers !== 'function') return
  const paths = [...listenersByPath.keys()].sort()
  const signature = paths.join('\0')
  if (signature === lastSyncedSignature) return
  lastSyncedSignature = signature
  void api.watchWorkers(paths).catch(() => undefined)
}

function ensurePushSubscription() {
  if (unsubscribePush) return
  const api = typeof window !== 'undefined' ? window.apex?.specialists : undefined
  if (typeof api?.onWorkerChanged !== 'function') return
  unsubscribePush = api.onWorkerChanged((change) => {
    const listeners = listenersByPath.get(change.workerFile)
    if (!listeners) return
    for (const listener of [...listeners]) {
      listener()
    }
  })
}

function releasePushSubscriptionIfIdle() {
  if (listenersByPath.size > 0 || !unsubscribePush) return
  const teardown = unsubscribePush
  unsubscribePush = null
  teardown()
}

export function subscribeSpecialistWorkerFile(workerFile: string, onChanged: WorkerListener): () => void {
  const api = typeof window !== 'undefined' ? window.apex?.specialists : undefined
  if (
    !workerFile ||
    workerFile.startsWith('native://') ||
    typeof api?.watchWorkers !== 'function' ||
    typeof api.onWorkerChanged !== 'function'
  ) {
    return () => undefined
  }

  let bucket = listenersByPath.get(workerFile)
  const isNewPath = !bucket
  if (!bucket) {
    bucket = new Set()
    listenersByPath.set(workerFile, bucket)
  }
  bucket.add(onChanged)
  ensurePushSubscription()
  if (isNewPath) syncWatchSet()

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    const current = listenersByPath.get(workerFile)
    if (!current) return
    current.delete(onChanged)
    if (current.size === 0) {
      listenersByPath.delete(workerFile)
      syncWatchSet()
      releasePushSubscriptionIfIdle()
    }
  }
}

/** Test-only reset for isolated unit tests. */
export function resetSpecialistWorkerWatchState() {
  listenersByPath.clear()
  lastSyncedSignature = ''
  if (unsubscribePush) {
    const teardown = unsubscribePush
    unsubscribePush = null
    teardown()
  }
}
