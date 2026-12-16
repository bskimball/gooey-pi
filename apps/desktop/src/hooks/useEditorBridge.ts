import { useEffect } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { detectRendererPlatform } from '@/lib/platform-shortcuts'
import type { EditorBridgeState } from '@/types/api'
import { createCatalogQueryClient } from './useSidebarCatalog'

const disconnected: EditorBridgeState = { connected: false, matchingWindow: null, windows: [] }
const clients = new WeakMap<object, QueryClient>()
const offline = {}

function bridgeClient(bridge: object) {
  let client = clients.get(bridge)
  if (!client) {
    client = createCatalogQueryClient()
    clients.set(bridge, client)
  }
  return client
}

function matchWindow(state: EditorBridgeState, cwd: string, previous?: EditorBridgeState) {
  const platform = detectRendererPlatform()
  const ignoreCase = platform === 'win32' || platform === 'darwin' || /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(cwd)
  function normalize(path: string) {
    const normalized = path.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
    return ignoreCase ? normalized.toLowerCase() : normalized
  }
  const directory = normalize(cwd)
  let match: EditorBridgeState['matchingWindow'] = null
  let depth = 0
  for (const candidate of state.windows) {
    for (const folder of candidate.workspaceFolders) {
      const root = normalize(folder.path)
      if (folder.path && root.length >= depth && directory.startsWith(root)) {
        match = candidate
        depth = root.length
      }
    }
  }
  // A canonical match through a symlink can survive cursor updates with unchanged folders.
  const prior = previous?.matchingWindow
  if (match || !prior) return match
  return state.windows.find(candidate =>
    candidate.windowId === prior.windowId &&
    candidate.workspaceFolders.length === prior.workspaceFolders.length &&
    candidate.workspaceFolders.every((folder, i) => folder.path === prior.workspaceFolders[i].path)
  ) ?? null
}

export function useEditorBridge(cwd?: string): EditorBridgeState {
  const bridge = window.apex?.editorBridge
  const client = bridgeClient(bridge ?? offline)
  const { data } = useQuery(
    {
      queryKey: ['editorBridge', cwd],
      enabled: Boolean(bridge),
      queryFn: () => bridge?.getState(cwd) ?? disconnected,
      gcTime: 0,
    },
    client,
  )
  useEffect(() => {
    const queryKey = ['editorBridge', cwd]
    return bridge?.onStateChanged(state => {
      if (client.getQueryState(queryKey)?.fetchStatus === 'fetching') void client.cancelQueries({ queryKey, exact: true })
      client.setQueryData<EditorBridgeState>(queryKey, previous => ({
        ...state,
        matchingWindow: cwd ? matchWindow(state, cwd, previous) : null,
      }))
    })
  }, [bridge, client, cwd])
  return data ?? disconnected
}
