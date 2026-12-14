import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createActor, type ActorRefFrom } from 'xstate'
import { coordinatorRuntimeMachine, coordinatorState, type CoordinatorState } from './coordinatorRuntimeMachine'
import type { ExtensionUiResponse } from '@/components/ExtensionUiModal'
import type { PendingExtensionUi } from './useExtensionUi'
import { parseExtensionUiRequest } from '@/lib/extension-ui'
import type { ApexApi, ApexEventEnvelope, CoordinatorAttachment, CoordinatorOpenOptions, PromptDeliveryIntent, PromptImage } from '@/types/api'

/**
 * One coordinator attachment, kept open while Activity is unmounted so switching back is instant.
 * Its event subscription keeps the transcript current in the background; it closes after
 * WARM_MS without a mounted user, or at once when it failed or its runtime exited.
 */
interface Connection {
  readonly bridge: ApexApi
  readonly key: string
  readonly actor: ActorRefFrom<typeof coordinatorRuntimeMachine>
  users: number
  idleTimer?: ReturnType<typeof setTimeout>
  recoverQuestion?: (runtimeId: string, event: Record<string, unknown>) => void
  readonly closed: boolean
  close(): void
}

const WARM_MS = 10 * 60_000
const connections = new Map<string, Connection>()

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function setActionError(connection: Connection, error: string | null) {
  if (!connection.closed) connection.actor.send({ type: 'ACTION_ERROR', error })
}

function open(bridge: ApexApi, key: string, spaceId: string | undefined, options: CoordinatorOpenOptions): Connection {
  let attachment: CoordinatorAttachment | undefined
  const buffered: ApexEventEnvelope[] = []
  let overflow = false
  const connection: Connection = {
    bridge,
    key,
    actor: createActor(coordinatorRuntimeMachine).start(),
    users: 0,
    get closed() {
      return this.actor.getSnapshot().matches('closed')
    },
    close() {
      if (connection.closed) return
      connection.actor.send({ type: 'CLOSE' })
      clearTimeout(connection.idleTimer)
      unsubscribe()
      if (connections.get(key) === connection) connections.delete(key)
      if (attachment) void bridge.coordinator.close(attachment.attachmentId).catch(() => undefined)
    },
  }
  const receive = (envelope: ApexEventEnvelope) => {
    if (connection.closed) return
    if (!attachment) {
      if (buffered.length < 2_000) buffered.push(envelope)
      else overflow = true
      return
    }
    const { runtimeId, event, sequence } = envelope
    if (runtimeId !== attachment.runtime.runtimeId || (sequence !== undefined && sequence <= attachment.eventSequence)) return
    const parsed = parseExtensionUiRequest(event)
    if (parsed?.method === 'select' && parsed.questionnaire) connection.recoverQuestion?.(runtimeId, event)
    connection.actor.send({ type: 'RECEIVE', event })
    if (event.type === 'error' || event.type === 'transport_error' || event.type === 'extension_error') {
      const error = event.error ?? event.message
      setActionError(connection, typeof error === 'string' ? error : 'The coordinator reported an error.')
    }
  }
  const unsubscribe = bridge.agent.onEvent(receive)
  void bridge.coordinator
    .open(spaceId, (history) => {
      if (!connection.closed) connection.actor.send({ type: 'HISTORY', history })
    }, options)
    .then((opened) => {
      if (connection.closed) {
        void bridge.coordinator.close(opened.attachmentId).catch(() => undefined)
        return
      }
      if (overflow) {
        void bridge.coordinator.close(opened.attachmentId).catch(() => undefined)
        throw new Error('Session activity changed too quickly while opening. Reconnect to get a fresh snapshot.')
      }
      attachment = opened
      for (const dialog of opened.pendingDialogs) {
        const request = parseExtensionUiRequest(dialog)
        if (request?.method === 'select' && request.questionnaire) connection.recoverQuestion?.(opened.runtime.runtimeId, dialog)
      }
      connection.actor.send({ type: 'OPENED', attachment: opened })
      for (const envelope of buffered.splice(0)) receive(envelope)
    })
    .catch((error: unknown) => {
      if (!connection.closed) connection.actor.send({ type: 'FAILED', error: errorText(error) })
    })
  return connection
}

function acquire(bridge: ApexApi, key: string, spaceId: string | undefined, options: CoordinatorOpenOptions): Connection {
  let connection = connections.get(key)
  if (connection && connection.bridge !== bridge) connection.close()
  if (!connection || connection.closed) {
    connection = open(bridge, key, spaceId, options)
    connections.set(key, connection)
  }
  clearTimeout(connection.idleTimer)
  connection.users += 1
  return connection
}

function release(connection: Connection) {
  connection.users -= 1
  if (connection.users > 0 || connection.closed) return
  const snapshot = connection.actor.getSnapshot()
  if (snapshot.matches('error') || snapshot.context.session?.disconnected) connection.close()
  else connection.idleTimer = setTimeout(() => connection.close(), WARM_MS)
}

export function useCoordinatorRuntime(
  bridge: ApexApi | null,
  onRecoverQuestion?: (runtimeId: string, event: Record<string, unknown>) => void,
  spaceId?: string,
  options?: CoordinatorOpenOptions & { waitForModel?: boolean },
) {
  const harness = options?.harness ?? 'pi'
  const waitForModel = options?.waitForModel ?? false
  const projectId = spaceId ?? 'global-chief'
  const key = `${harness}:${projectId}`
  const selection = useRef(options)
  selection.current = options
  const engineSwitch = useRef<{ key: string; model: string; previousModel?: string } | undefined>(undefined)
  if (engineSwitch.current && (engineSwitch.current.key !== key || engineSwitch.current.previousModel !== options?.model)) engineSwitch.current = undefined
  const [connection, setConnection] = useState<Connection | null>(null)
  const [revision, setRevision] = useState(0)
  const [sending, setSending] = useState(false)
  const generationRef = useRef(0)
  const connectionRef = useRef(connection)
  const recoverQuestionRef = useRef(onRecoverQuestion)
  connectionRef.current = connection
  recoverQuestionRef.current = onRecoverQuestion

  // A layout effect swaps in a warm connection before paint, so a return to Activity never flashes the opening state.
  useLayoutEffect(() => {
    generationRef.current += 1
    setSending(false)
    if (!bridge || waitForModel) {
      setConnection(null)
      return
    }
    const { model, thinking, fast, permissionMode } = selection.current ?? {}
    const acquired = acquire(bridge, key, spaceId, { harness, model: engineSwitch.current?.model ?? (model?.trim() || undefined), thinking, fast, permissionMode })
    acquired.recoverQuestion = (runtimeId, event) => recoverQuestionRef.current?.(runtimeId, event)
    setActionError(acquired, null)
    setConnection(acquired)
    return () => release(acquired)
  }, [bridge, harness, key, revision, spaceId, waitForModel])

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!connection) return () => {}
      const subscription = connection.actor.subscribe(listener)
      return () => subscription.unsubscribe()
    },
    [connection],
  )
  const snapshot = useSyncExternalStore(subscribe, () => connection?.actor.getSnapshot())
  const current = connection && connection.key === key && connection.bridge === bridge ? snapshot : undefined
  const state = useMemo<CoordinatorState>(() => (!bridge ? { phase: 'closed' } : current ? coordinatorState(current, projectId) : { phase: 'opening', projectId }), [bridge, current, projectId])
  const actionError = current?.context.actionError ?? null
  const stateRef = useRef(state)
  stateRef.current = state

  const send = useCallback(
    async (message: string, images: PromptImage[], intent: PromptDeliveryIntent = 'queue') => {
      const current = stateRef.current
      const target = connectionRef.current
      if (!bridge || !target || target.closed || current.phase !== 'ready' || current.projectId !== projectId || current.disconnected || sending) throw new Error('Chief of Staff is not ready to receive messages.')
      const generation = generationRef.current
      setSending(true)
      setActionError(target, null)
      try {
        let scopedMessage = message
        if (spaceId) {
          const spaces = await bridge.spaces.list()
          const latest = stateRef.current
          if (generationRef.current !== generation || latest.phase !== 'ready' || latest.attachment.attachmentId !== current.attachment.attachmentId)
            throw new Error('The Space changed before the message could be sent.')
          const space = spaces.find((item) => item.id === spaceId)
          if (!space) throw new Error('This Space is no longer available. Refresh and try again.')
          const context = '[Current Space context]\n' + JSON.stringify({ name: space.name, objective: space.objective }) + '\n[End Space context]'
          // Native dispatch reads the leading command. Context belongs only in model-bound requests.
          const command = harness === 'native' ? /^\s*\/(compact|clear|plan|goal)(?:\s+|$)/.exec(message) : null
          if (!command) scopedMessage = `${context}\n\n${message}`
          else if (command[1] === 'plan' || command[1] === 'goal') scopedMessage = `/${command[1]} ${context}\n\n${message.slice(command[0].length)}`
        }
        const response = await bridge.agent.command(current.attachment.runtime.runtimeId, {
          type: 'attached_prompt',
          intent,
          message: scopedMessage,
          ...(images.length ? { images } : {}),
        })
        if (response.success === false) throw new Error(typeof response.error === 'string' && response.error ? response.error : 'Chief of Staff rejected the message.')
      } catch (error) {
        if (generationRef.current === generation) setActionError(target, errorText(error))
        throw error
      } finally {
        if (generationRef.current === generation) setSending(false)
      }
    },
    [bridge, harness, projectId, sending, spaceId],
  )

  const syncRuntime = useCallback(
    async (runtimeId: string) => {
      const target = connectionRef.current
      if (!bridge || !target) return
      const runtime = (await bridge.agent.list()).find((item) => item.runtimeId === runtimeId)
      if (!runtime) return
      if (!target.closed) target.actor.send({ type: 'SYNC', runtime })
    },
    [bridge],
  )

  const stop = useCallback(async () => {
    const current = stateRef.current
    const target = connectionRef.current
    if (!bridge || !target || current.phase !== 'ready' || current.projectId !== projectId) return
    try {
      setActionError(target, null)
      const response = await bridge.agent.command(current.attachment.runtime.runtimeId, { type: 'abort' })
      if (response.success === false) throw new Error(typeof response.error === 'string' && response.error ? response.error : 'Chief of Staff could not stop the run.')
    } catch (error) {
      setActionError(target, errorText(error))
    }
  }, [bridge, projectId])

  const pending =
    state.phase === 'ready'
      ? state.dialogs.flatMap((dialog): PendingExtensionUi[] => {
          const request = parseExtensionUiRequest(dialog)
          if (!request || (recoverQuestionRef.current && request.method === 'select' && request.questionnaire)) return []
          const deadline =
            typeof dialog.deadline === 'number' ? dialog.deadline : typeof dialog.receivedAt === 'number' && 'timeout' in request && request.timeout ? dialog.receivedAt + request.timeout : undefined
          return [{ runtimeId: state.attachment.runtime.runtimeId, request, ...(deadline !== undefined ? { deadline } : {}) }]
        })[0]
      : undefined

  const respond = useCallback(
    async (_runtimeId: string, response: ExtensionUiResponse) => {
      const current = stateRef.current
      const target = connectionRef.current
      if (!bridge || !target || current.phase !== 'ready' || current.projectId !== projectId || !pending) return
      try {
        await bridge.agent.command(pending.runtimeId, { type: 'extension_ui_response', id: pending.request.id, ...response })
        if (!target.closed) target.actor.send({ type: 'RESPONDED', attachmentId: current.attachment.attachmentId, id: pending.request.id })
      } catch (error) {
        setActionError(target, errorText(error))
      }
    },
    [bridge, pending, projectId],
  )

  const reconnect = useCallback(() => {
    connectionRef.current?.close()
    setRevision((value) => value + 1)
  }, [])

  const switchEngine = useCallback((modelKey: string) => {
    if (!bridge || harness !== 'native') return
    const engine = modelKey.startsWith('antigravity/') ? 'antigravity-acp' : modelKey.startsWith('codex/') ? 'codex-app-server' : undefined
    const current = stateRef.current
    if (!engine) return
    if (current.phase === 'ready' && !current.disconnected) {
      if (current.attachment.runtime.engine === engine) return
      if (current.attachment.runtime.isStreaming) {
        const target = connectionRef.current
        if (target) setActionError(target, 'Stop the current turn before switching Native engines.')
        return
      }
    }
    engineSwitch.current = { key, model: modelKey, previousModel: selection.current?.model }
    reconnect()
  }, [bridge, harness, key, reconnect])

  // Archives the saved conversation in the main process, then reopens on a fresh session.
  const [clearing, setClearing] = useState(false)
  const clear = useCallback(async () => {
    const target = connectionRef.current
    if (!bridge || clearing) return
    setClearing(true)
    try {
      if (target) setActionError(target, null)
      await bridge.coordinator.reset(spaceId, harness)
      if (connectionRef.current === target) {
        target?.close()
        setRevision((value) => value + 1)
      }
    } catch (error) {
      if (target && !target.closed) setActionError(target, errorText(error))
    } finally {
      setClearing(false)
    }
  }, [bridge, clearing, harness, spaceId])

  const ready = state.phase === 'ready'
  return { state, sending: ready && sending, error: ready ? actionError : null, pending: ready ? pending : undefined, send, stop, respond, syncRuntime, reconnect, switchEngine, clear, clearing }
}
