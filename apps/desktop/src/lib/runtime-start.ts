import type { ApexApi, RuntimeInfo } from '@/types/api'
import { engineForModelKey, engineForSessionFile } from './native-engine'

type StartOptions = Parameters<ApexApi['agent']['start']>[0]
const starts = new WeakMap<ApexApi, Map<string, Promise<RuntimeInfo>>>()

/** Prewarming and Send join the same launch, including an unsaved workspace. */
export function startWorkspaceRuntime(bridge: ApexApi, options: StartOptions, generation: number): Promise<RuntimeInfo> {
  let pending = starts.get(bridge)
  if (!pending) {
    pending = new Map()
    starts.set(bridge, pending)
  }
  const explicitEngine = options.engine
  const modelEngine = engineForModelKey(options.model)
  const targetEngine = options.harness === 'native'
    ? (explicitEngine ?? (modelEngine !== 'pi' ? modelEngine : undefined) ?? engineForSessionFile(options.sessionPath) ?? 'codex-app-server')
    : 'pi'
  const launchOptions: StartOptions = options.harness === 'native' && targetEngine !== 'pi'
    ? { ...options, engine: targetEngine }
    : options
  const key = JSON.stringify([launchOptions.harness, targetEngine, launchOptions.cwd, launchOptions.sessionPath ?? generation])
  const existing = pending.get(key)
  if (existing) return existing
  const startedAt = performance.now()
  const promise = bridge.agent.start(launchOptions).finally(() => {
    pending.delete(key)
    performance.measure('apex:runtime-start', { start: startedAt })
  })
  pending.set(key, promise)
  return promise
}
