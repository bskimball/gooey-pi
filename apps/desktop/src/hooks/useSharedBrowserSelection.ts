import { useRef, useState } from 'react'
import { QueryClient, skipToken, useQueries } from '@tanstack/react-query'
import { useSelector } from '@xstate/react'
import { assign, createActor, setup } from 'xstate'
import { createAnnotation } from '@/lib/browser-annotations'
import type { AgentBrowserTabRecord, BrowserSourceResult } from '@/types/api'

const MAX_CONSUMED_CAPTURES = 200
type ConsumedCaptures = Map<string, { error?: string }>

type DeliveryEvent =
  | { type: 'consume'; captureKey: string }
  | { type: 'clearFailed'; captureKey: string; error: string }

// Composer remounts on thread switches. A send can finish after its composer unmounts.
const deliveryMachine = setup({
  types: { context: {} as { consumedCaptures: ConsumedCaptures }, events: {} as DeliveryEvent },
}).createMachine({
  context: { consumedCaptures: new Map() },
  on: {
    consume: {
      actions: assign({
        consumedCaptures: ({ context, event }) => {
          const next = new Map(context.consumedCaptures).set(event.captureKey, {})
          if (next.size > MAX_CONSUMED_CAPTURES) next.delete(next.keys().next().value!)
          return next
        },
      }),
    },
    clearFailed: {
      guard: ({ context, event }) => context.consumedCaptures.has(event.captureKey),
      actions: assign({
        consumedCaptures: ({ context, event }) => new Map(context.consumedCaptures).set(event.captureKey, { error: event.error }),
      }),
    },
  },
})
const delivery = createActor(deliveryMachine).start()

const unknownSource: BrowserSourceResult = {
  kind: 'unknown',
  reason: 'No workspace-validated source location is available. Locate the owning code using the selector, classes, text, and reported component; do not infer a file path from the component name alone.',
}

export function useSharedBrowserSelection(tabs: readonly AgentBrowserTabRecord[], cwd: string | undefined) {
  const consumed = useSelector(delivery, (state) => state.context.consumedCaptures)
  const captures = tabs.flatMap((tab) => {
    const element = tab.selection
    if (!element) return []
    const captureKey = JSON.stringify([cwd, tab.sessionFile, tab.tabId, element.captureId ?? [element.selector, element.rect]])
    return [{ tab, element, captureKey }]
  })
  const latest = useRef(captures)
  latest.current = captures
  const active = captures.filter(({ captureKey }) => !consumed.has(captureKey))
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: {
    networkMode: 'always', staleTime: Infinity, gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  } } }))
  const resolveSource = window.apex?.app?.resolveBrowserSource
  const captureSelection = typeof window.apex?.browser?.captureSelection === 'function' ? window.apex.browser.captureSelection : undefined
  const sources = useQueries({
    queries: active.map(({ element, captureKey }) => ({
      queryKey: ['source', captureKey, element.sourceHint],
      enabled: Boolean(cwd && element.sourceHint && resolveSource),
      queryFn: () => cwd && element.sourceHint && resolveSource ? resolveSource(cwd, element.sourceHint) : unknownSource,
    })),
  }, client)
  const previews = useQueries({
    queries: active.map(({ tab, element, captureKey }) => ({
      queryKey: ['preview', captureKey, tab.url, element.selector],
      queryFn: captureSelection && !element.preview ? () => captureSelection(tab.sessionFile, tab.tabId, tab.url, element.selector) : skipToken,
    })),
  }, client)

  const errors: string[] = []
  for (const { tab, captureKey } of captures) {
    const error = consumed.get(captureKey)?.error
    if (error) errors.push(`${tab.title || tab.url}: ${error}`)
  }
  const selections = active.flatMap(({ tab, element, captureKey }, index) => {
    const result = previews[index]
    if (captureSelection && !element.preview && result.isPending) return []
    if (!element.preview && result.error) errors.push(`${tab.title || tab.url}: ${result.error instanceof Error ? result.error.message : String(result.error)}`)
    const annotation = createAnnotation({
      comment: '', tabId: tab.tabId, element, pageUrl: tab.url, pageTitle: tab.title,
      source: sources[index].data ?? unknownSource, preview: element.preview ?? result.data,
    }, `shared-${tab.tabId}`, 0)
    return [{ tabId: tab.tabId, captureKey, annotation }]
  })

  function consume(tabId: string, captureKey?: string) {
    // Use the render that initiated the send for the IPC target. A newer selection
    // may already have been removed by the time the earlier send succeeds.
    const target = active.find((item) => item.tab.tabId === tabId && (!captureKey || item.captureKey === captureKey))
    if (!target || delivery.getSnapshot().context.consumedCaptures.has(target.captureKey)) return
    const { tab, element } = target
    delivery.send({ type: 'consume', captureKey: target.captureKey })
    const current = latest.current.find((item) => item.tab.tabId === tabId)
    if (current?.captureKey !== target.captureKey && (!element.captureId || !current?.element.captureId)) return
    void window.apex?.browser?.clearSelection?.(tab.sessionFile, tabId, element.captureId)?.catch((error: unknown) => {
      delivery.send({ type: 'clearFailed', captureKey: target.captureKey, error: error instanceof Error ? error.message : String(error) })
    })
  }

  return {
    selections, consume,
    processing: active.length !== selections.length,
    error: errors.join(' ') || undefined,
    captureKeys: new Map(active.map(({ tab, captureKey }) => [tab.tabId, captureKey])),
  }
}
