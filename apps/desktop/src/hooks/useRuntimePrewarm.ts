import { useEffect, useRef } from 'react'
import { DEFAULT_NATIVE_ENGINE } from 'apex-core/native-engines'
import { engineForModelKey, engineForSessionFile } from '@/lib/native-engine'
import { startWorkspaceRuntime } from '@/lib/runtime-start'
import { findRuntimeForWorkspace } from '@/lib/workspace'
import type { WorkspaceSnapshot } from '@/app/workspace'
import type { HarnessId, ApexThinkingLevel, ApexApi, NativePermissionMode, RuntimeInfo, SessionRecord } from '@/types/api'

interface PrewarmOptions {
  bridge: ApexApi | null
  ready: boolean
  harness: HarnessId
  generation: number
  workspaceRef: React.RefObject<WorkspaceSnapshot>
  runtimeId: string | undefined
  sessionStatus: SessionRecord['status'] | undefined
  sessionFile: string | undefined
  model: string
  thinking: ApexThinkingLevel
  fast: boolean
  permissionMode?: NativePermissionMode
  attachRuntime(runtime: RuntimeInfo, generation: number): void
}

export function useRuntimePrewarm({ bridge, ready, harness, generation, workspaceRef, runtimeId, sessionStatus, sessionFile, model, thinking, fast, permissionMode, attachRuntime }: PrewarmOptions): void {
  const attempted = useRef<string | undefined>(undefined)
  useEffect(() => {
    const selected = workspaceRef.current
    const modelEngine = engineForModelKey(model)
    const targetEngine = harness === 'native'
      ? ((modelEngine !== 'pi' ? modelEngine : undefined) ?? engineForSessionFile(sessionFile) ?? DEFAULT_NATIVE_ENGINE)
      : 'pi'
    const key = JSON.stringify([harness, generation, sessionFile, targetEngine])
    const stillSelected = () => workspaceRef.current.generation === generation
      && workspaceRef.current.cwd === selected.cwd && workspaceRef.current.sessionFile === selected.sessionFile
    // A selection warms at most once. When its runtime exits (for example a VS Code handoff), Send restarts it.
    if (runtimeId) {
      attempted.current = key
      return
    }
    if (!bridge || !ready || !model || !selected.cwd || !selected.project || selected.project.inferred
      || selected.generation !== generation || selected.sessionFile !== sessionFile || sessionStatus === 'running' || attempted.current === key) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      attempted.current = key
      void (async () => {
        const runtimes = (await bridge.agent.list()).filter((runtime) =>
          harness === 'native'
            ? runtime.harness === 'native' && (runtime.engine ?? 'pi') === targetEngine
            : runtime.harness === 'pi',
        )
        if (cancelled || !stillSelected()) return
        const existingRuntime = findRuntimeForWorkspace(runtimes, selected.cwd, selected.sessionFile)
        let runtime = existingRuntime
          ?? await startWorkspaceRuntime(
            bridge,
            {
              cwd: selected.cwd!,
              sessionPath: selected.sessionFile,
              model,
              thinking,
              fast,
              harness,
              ...(harness === 'native' && permissionMode ? { permissionMode } : {}),
              ...(harness === 'native' && targetEngine !== 'pi' ? { engine: targetEngine } : {}),
            },
            generation,
          )
        if (harness === 'native' && permissionMode && runtime.permissionMode !== permissionMode) {
          const updated = await bridge.agent.command(runtime.runtimeId, { type: 'set_permission_mode', mode: permissionMode }).catch(() => null)
          if (updated && updated.success !== false) runtime = { ...runtime, permissionMode }
        }
        if (!cancelled && stillSelected() && runtime.cwd === selected.cwd
          && (!selected.sessionFile || runtime.sessionFile === selected.sessionFile)) attachRuntime(runtime, generation)
      })().catch(() => {
        // Send remains the authoritative error path and can retry a failed warmup.
      })
    }, 300)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [attachRuntime, bridge, fast, generation, harness, model, permissionMode, ready, runtimeId, sessionFile, sessionStatus, thinking, workspaceRef])
}
