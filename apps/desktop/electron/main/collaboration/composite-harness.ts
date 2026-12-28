import { resolve } from 'node:path'
import { requireId, requireString } from 'apex-core/validation'
import { DEFAULT_NATIVE_ENGINE, nativeEngineDescriptor, nativeEngineForModelKey, nativeEngineForRuntimeId } from 'apex-core/native-engines'
import type { SessionChangeEvent } from 'apex-core/types/api'
import type { SessionService } from '../sessions'
import type { NativeHarnessManager } from '../native-harnesses/manager'
import { isNativeSessionFile } from '../native-harnesses/session-store'
import type { ModelCatalogProvider } from '../model-catalog'
import type { CollaborationAgentManager, CollaborationSessionService } from './agent-bridge'

export function normalizeSessionPath(filePath: string): string {
  return isNativeSessionFile(filePath) ? filePath : resolve(filePath)
}

export function requireSessionId(value: unknown, label = 'id'): string {
  return isNativeSessionFile(value) ? requireString(value, label, { max: 256 }) : requireId(value, label)
}

export function createNativeSessionService(native: NativeHarnessManager): CollaborationSessionService {
  return {
    list: (project, archived) => native.listSessions(typeof project === 'string' ? project : undefined, Boolean(archived)),
    read: (path) => native.readSession(requireString(path, 'session path')),
    onDidChange: (listener) => native.onSessionsChanged(listener),
  }
}

export function createCompositeSessionService(pi: Pick<SessionService, 'list' | 'read' | 'onDidChange'>, native: NativeHarnessManager) {
  const sessions = createNativeSessionService(native)
  return {
    async list(project?: unknown, archived?: unknown, force?: unknown) {
      const rows = (await Promise.all([pi.list(project, archived, force), sessions.list(project, archived)])).flat()
      rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      const seen = new Set<string>()
      return rows.filter(({ filePath }) => !seen.has(filePath) && seen.add(filePath))
    },
    read: (path: unknown) => isNativeSessionFile(path) ? native.readSession(path) : pi.read(path),
    onDidChange(listener: (event: SessionChangeEvent) => void) {
      const unsubscribePi = pi.onDidChange(listener)
      const unsubscribeNative = native.onSessionsChanged(listener)
      return () => { unsubscribePi(); unsubscribeNative() }
    },
  }
}

export function createCompositeAgentManager(pi: Pick<CollaborationAgentManager, 'list' | 'getForSession' | 'sessionSnapshot' | 'subscribe'>, native: NativeHarnessManager): typeof pi {
  return {
    list: () => [...pi.list(), ...native.list()],
    getForSession: (path) => isNativeSessionFile(path) ? native.getForSession(path) : pi.getForSession(path),
    sessionSnapshot: (id) => nativeEngineForRuntimeId(id.replace(/^native-/, '')) !== undefined ? native.sessionSnapshot(id) : pi.sessionSnapshot(id),
    subscribe(listener) {
      const unsubscribePi = pi.subscribe(listener)
      const unsubscribeNative = native.subscribe(listener)
      return () => { unsubscribePi(); unsubscribeNative() }
    },
  }
}

export function createNativeCollaborationAdapter(native: NativeHarnessManager): CollaborationAgentManager {
  return {
    list: () => native.list(),
    getForSession: (path) => native.getForSession(path),
    sessionSnapshot: (id) => native.sessionSnapshot(id),
    subscribe: (listener) => native.subscribe(listener),
    async start({ cwd, sessionPath, model, thinking, fast }) {
      if (sessionPath) return native.resumeSession(cwd, sessionPath)
      const engine = nativeEngineForModelKey(model) ?? DEFAULT_NATIVE_ENGINE
      return native.start({ cwd, engine, model, thinking, fast })
    },
    async command(id, command) {
      if (command.type === 'set_session_name' && typeof command.name === 'string') {
        const file = native.list().find((row) => row.runtimeId === id)?.sessionFile
        return { success: Boolean(file && native.renameSession(file, command.name)) }
      }
      const engine = nativeEngineForRuntimeId(id)
      if (command.type === 'prompt' && engine && nativeEngineDescriptor(engine).promptSettlesAtTurnEnd) {
        // Release delivery locks on admission so steer/abort can run.
        let unsubscribe!: () => void
        const admitted = new Promise<Record<string, unknown>>((resolveStart) => {
          unsubscribe = native.subscribe(({ runtimeId, event }) => {
            if (runtimeId === id && event.type === 'agent_start') resolveStart({ success: true })
          })
        })
        try { return await Promise.race([admitted, native.command(id, command)]) }
        finally { unsubscribe() }
      }
      const result = await native.command(id, command)
      return result.accepted === false ? { ...result, success: false } : result
    },
    stop: (id) => native.stop(id),
  }
}

export function createNativeModelCatalog(native: NativeHarnessManager): ModelCatalogProvider {
  const catalog: ModelCatalogProvider['catalog'] = (force, providers = new Set(), models = new Set()) => native.nativeCatalog(providers, models, force)
  return {
    catalog,
    async capabilities(provider, id) {
      return (await catalog()).models.find((model) => model.provider === provider && model.id === id)
    },
    async requireAvailableModel(key, providers, models) {
      const model = (await catalog(false, providers, models)).models.find((model) => model.key === key && model.enabled && model.available)
      if (!model) throw new Error('Native model unavailable')
      return model
    },
  }
}
