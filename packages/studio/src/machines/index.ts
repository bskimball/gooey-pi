// XState v5 studio interaction & portal machines (implemented in M1–M2).
export type StudioEngineRendererBackend = 'canvaskit'

export interface StudioFeatureConfig {
  /** Rollout toggle keeping the unified Studio engine alongside the legacy Design canvas. */
  studioEngine: boolean
  /** Project-scoped default studio directory slug (`.apex/studios/<slug>/`). */
  defaultStudioSlug: string
  /** 2D GPU rendering backend. */
  rendererBackend: StudioEngineRendererBackend
}

export const DEFAULT_STUDIO_FEATURE_CONFIG: Readonly<StudioFeatureConfig> = Object.freeze({
  studioEngine: false,
  defaultStudioSlug: 'default',
  rendererBackend: 'canvaskit',
})
