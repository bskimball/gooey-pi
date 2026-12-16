import { useQuery, type QueryClient } from '@tanstack/react-query'
import type { HarnessId, ProjectFileListing } from '@/types/api'
import { createCatalogQueryClient } from './useSidebarCatalog'

const clients = new WeakMap<object, QueryClient>()
const offline = {}

function fileClient() {
  const bridge = (typeof window !== 'undefined' && window.apex) || offline
  let client = clients.get(bridge)
  if (!client) {
    client = createCatalogQueryClient()
    clients.set(bridge, client)
  }
  return client
}

function fileQuery(root: string, harness: HarnessId) {
  return {
    queryKey: ['projectFiles', harness, root] as const,
    queryFn: () => window.apex!.projects.listFiles(root, harness),
    staleTime: 15_000,
  }
}

export function fetchProjectFiles(root: string, harness: HarnessId, options?: { force?: boolean }) {
  const query = fileQuery(root, harness)
  return fileClient().fetchQuery(options?.force ? { ...query, staleTime: 0 } : query)
}

export function getCachedProjectFiles(root: string, harness: HarnessId) {
  return fileClient().getQueryData<ProjectFileListing>(fileQuery(root, harness).queryKey)
}

export function isProjectFileIndexFresh(root: string, harness: HarnessId) {
  const { queryKey, staleTime } = fileQuery(root, harness)
  const query = fileClient().getQueryCache().find({ queryKey })
  return query !== undefined && !query.isStaleByTime(staleTime)
}

export function invalidateProjectFileIndex(root?: string, harness?: HarnessId): void {
  const client = fileClient()
  const filters = {
    queryKey: harness ? ['projectFiles', harness] : ['projectFiles'],
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => !root || queryKey[2] === root,
  }
  // A scan already in flight may predate the filesystem change.
  void client.cancelQueries(filters)
  void client.invalidateQueries(filters)
}

/** Share the Files tab listing with @ completion, scanning only while active. */
export function useProjectFileIndex(root: string | undefined, harness: HarnessId, active: boolean) {
  return useQuery({
    ...fileQuery(root ?? '', harness),
    enabled: Boolean(active && root && typeof window !== 'undefined' && window.apex?.projects?.listFiles),
  }, fileClient()).data?.entries
}
