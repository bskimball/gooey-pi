import { skipToken, useMutation, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createCatalogQueryClient } from '@/hooks/useSidebarCatalog'
import type { ApexApi, SessionWatchEventKind, SessionWatchRecord } from '@/types/api'

const EMPTY_WATCHES: SessionWatchRecord[] = []

export const coordinatorWatchesKey = (scopeId: string) => ['coordinator-watches', scopeId] as const

export interface WatchOptions {
  events?: SessionWatchEventKind[]
  persistent?: boolean
  note?: string
}

export interface UnwatchInput {
  targetSessionIds?: string[]
  all?: boolean
}

export interface CoordinatorWatchesState {
  watches: SessionWatchRecord[]
  isLoading: boolean
  isMutating: boolean
  watch(targetSessionIds: string[], options?: WatchOptions): Promise<SessionWatchRecord[]>
  unwatch(input: UnwatchInput): Promise<boolean>
}

export function useCoordinatorWatches(bridge: ApexApi | null | undefined, spaceId?: string): CoordinatorWatchesState {
  const [client] = useState(createCatalogQueryClient)
  const watchesApi = bridge?.coordinator?.watches
  const scopeId = spaceId ?? 'global'
  const queryKey = useMemo(() => coordinatorWatchesKey(scopeId), [scopeId])

  const query = useQuery<SessionWatchRecord[]>(
    {
      queryKey,
      queryFn: watchesApi ? () => watchesApi.list(spaceId) : skipToken,
      enabled: Boolean(watchesApi),
      networkMode: 'always',
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
    client,
  )

  useEffect(() => {
    if (!watchesApi?.onChanged) return
    return watchesApi.onChanged((records) => {
      const scoped = records.filter((record) => record.scopeId === scopeId)
      void client.cancelQueries({ queryKey }, { revert: false })
      client.setQueryData<SessionWatchRecord[]>(queryKey, scoped)
    })
  }, [watchesApi, scopeId, queryKey, client])

  const watchMutation = useMutation<SessionWatchRecord[], Error, { targetSessionIds: string[]; options?: WatchOptions }>(
    {
      networkMode: 'always',
      mutationFn: async ({ targetSessionIds, options }) => {
        if (!watchesApi) return []
        return watchesApi.watch({
          spaceId,
          targetSessionIds,
          events: options?.events,
          persistent: options?.persistent,
          note: options?.note,
        })
      },
      onSuccess: () => {
        void client.invalidateQueries({ queryKey })
      },
    },
    client,
  )

  const unwatchMutation = useMutation<boolean, Error, UnwatchInput>(
    {
      networkMode: 'always',
      mutationFn: async (input) => {
        if (!watchesApi) return false
        return watchesApi.unwatch({ spaceId, ...input })
      },
      onSuccess: () => {
        void client.invalidateQueries({ queryKey })
      },
    },
    client,
  )

  const watch = useCallback(
    async (targetSessionIds: string[], options?: WatchOptions) => {
      if (!watchesApi || targetSessionIds.length === 0) return []
      return watchMutation.mutateAsync({ targetSessionIds, options })
    },
    [watchesApi, watchMutation],
  )

  const unwatch = useCallback(
    async (input: UnwatchInput) => {
      if (!watchesApi) return false
      return unwatchMutation.mutateAsync(input)
    },
    [watchesApi, unwatchMutation],
  )

  return {
    watches: query.data ?? EMPTY_WATCHES,
    isLoading: Boolean(watchesApi) && query.isLoading,
    isMutating: watchMutation.isPending || unwatchMutation.isPending,
    watch,
    unwatch,
  }
}
