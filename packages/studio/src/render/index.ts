// Lazy-loaded CanvasKit (Skia WASM) + Three.js GPU renderer entry (implemented in M1–M3).
import type { Rect, StudioDocument } from '../core/index'

export type StudioRenderMode = 'composite' | 'mask' | 'clean'
export type StudioExportFormat = 'png' | 'svg' | 'pdf'

export interface StudioViewportTransform {
  x: number
  y: number
  zoom: number
}

export interface StudioRendererCapabilities {
  backend: 'canvaskit'
  webgl2: boolean
  webgpu: boolean
  maxTextureSize: number
}

export interface StudioRendererHost {
  readonly capabilities: StudioRendererCapabilities
  setDocument(doc: StudioDocument): void
  setViewport(viewport: StudioViewportTransform): void
  renderToBlob(options: { rect: Rect; mode: StudioRenderMode; format: StudioExportFormat; scale: 1 | 2 }): Promise<Uint8Array>
  dispose(): void
}
