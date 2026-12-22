import { DEFAULT_NATIVE_ENGINE } from 'apex-core/native-engines'
import type { ApexApi, NativePermissionMode, RuntimeInfo } from '@/types/api'
import { engineForModelKey, engineForSessionFile } from './native-engine'

type StartOptions = Parameters<ApexApi['agent']['start']>[0] & { permissionMode?: NativePermissionMode }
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
    ? (explicitEngine ?? (modelEngine !== 'pi' ? modelEngine : undefined) ?? engineForSessionFile(options.sessionPath) ?? DEFAULT_NATIVE_ENGINE)
    : 'pi'
  const launchOptions: StartOptions = options.harness === 'native' && targetEngine !== 'pi'
    ? { ...options, engine: targetEngine }
    : options
  const key = JSON.stringify([launchOptions.harness, targetEngine, launchOptions.cwd, launchOptions.sessionPath ?? generation])
  const existing = pending.get(key)
  if (existing) {
    if (launchOptions.harness === 'native' && launchOptions.permissionMode) {
      const requestedMode = launchOptions.permissionMode
      return existing.then(async (runtime) => {
        if (runtime.permissionMode === requestedMode) return runtime
        const res = await bridge.agent.command(runtime.runtimeId, { type: 'set_permission_mode', mode: requestedMode })
        if (res.success === false) {
          throw new Error(typeof res.error === 'string' ? res.error : 'Could not apply permission mode')
        }
        return { ...runtime, permissionMode: requestedMode }
      })
    }
    return existing
  }
  const startedAt = performance.now()
  const promise = bridge.agent.start(launchOptions as Parameters<ApexApi['agent']['start']>[0]).finally(() => {
    pending.delete(key)
    performance.measure('apex:runtime-start', { start: startedAt })
  })
  pending.set(key, promise)
  return promise
}
