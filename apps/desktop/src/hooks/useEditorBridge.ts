import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { EditorBridgeState } from '@/types/api'
import { createCatalogQueryClient } from './useSidebarCatalog'

const disconnected: EditorBridgeState = { connected: false, matchingWindow: null, windows: [] }

export function useEditorBridge(cwd?: string): EditorBridgeState {
  const [client] = useState(createCatalogQueryClient)
  const bridge = window.apex?.editorBridge
  const { data, refetch } = useQuery(
    {
      queryKey: ['editorBridge', cwd],
      enabled: Boolean(bridge),
      queryFn: () => bridge?.getState(cwd) ?? disconnected,
      initialData: disconnected,
      staleTime: 0,
    },
    client,
  )
  // Broadcast snapshots are global. Only getState(cwd) resolves the matching workspace.
  useEffect(
    () =>
      bridge?.onStateChanged(() => {
        void refetch()
      }),
    [bridge, refetch],
  )
  return data
}
