import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { createContext, useContext, useEffect, type ComponentProps } from 'react'
import { useMachine } from '@xstate/react'
import { workspaceImageMachine } from './workspaceImageMachine'
import { TranscriptImage } from './transcript/TranscriptImage'

export const WorkspaceImageContext = createContext<string | undefined>(undefined)

const INLINE_RASTER_DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z\d+/=\s]+)$/i

function parseInlineDataUrl(src: string): string | null {
  const match = INLINE_RASTER_DATA_URL.exec(src.trim())
  if (!match) return null
  const [, mimeType, data] = match
  const normalizedData = data.replace(/\s/g, '')
  if (!normalizedData) return null
  return `data:${mimeType.toLowerCase()};base64,${normalizedData}`
}

function isRemoteOrUnsupportedScheme(src: string): boolean {
  const trimmed = src.trim()
  if (!trimmed || trimmed.startsWith('//')) return true
  if (/^file:/i.test(trimmed)) return false
  if (/^[a-z]:[\\/]/i.test(trimmed)) return false
  return /^[a-z][a-z\d+.-]*:/i.test(trimmed)
}

export function WorkspaceImage({ src, alt }: ComponentProps<'img'>) {
  const cwd = useContext(WorkspaceImageContext)
  const label = alt || 'attachment'
  const rawSrc = typeof src === 'string' ? src.trim() : ''
  const inlineDataUrl = rawSrc ? parseInlineDataUrl(rawSrc) : null
  const canReadWorkspace = Boolean(rawSrc && !inlineDataUrl && !isRemoteOrUnsupportedScheme(rawSrc) && cwd && typeof window !== 'undefined' && window.apex?.app?.readWorkspaceImage)

  const [state, send] = useMachine(workspaceImageMachine)

  const requestKey = canReadWorkspace ? `${cwd}\0${rawSrc}` : ''

  useEffect(() => {
    if (canReadWorkspace && cwd) send({ type: 'LOAD', requestKey, cwd, src: rawSrc })
    else send({ type: 'CLEAR' })
  }, [canReadWorkspace, cwd, rawSrc, requestKey, send])

  if (inlineDataUrl) {
    return <TranscriptImage source={inlineDataUrl} alt={label} />
  }

  const current = canReadWorkspace && state.context.requestKey === requestKey
  if (current && state.matches('ready')) return <TranscriptImage source={state.context.dataUrl} alt={label} />
  const status = !canReadWorkspace ? 'Image' : current && state.matches('error') ? 'Image unavailable' : 'Loading image'
  return <TranscriptImage alt={label} placeholder={
    <span className={`markdown-image-placeholder ${stylex.props(transcriptStyles.markdownImagePlaceholder).className ?? ""}`}>[{status}: {label}]</span>
  } />
}
