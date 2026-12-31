import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { createContext, useContext, useEffect, type ComponentProps } from 'react'
import { useMachine } from '@xstate/react'
import { workspaceImageMachine, type WorkspaceMediaKind } from './workspaceImageMachine'
import { TranscriptImage, TranscriptVideo } from './transcript/TranscriptImage'

export const WorkspaceImageContext = createContext<string | undefined>(undefined)

const INLINE_RASTER_DATA_URL = /^data:(image\/(?:png|jpeg|gif|webp));base64,([a-z\d+/=\s]+)$/i
const LOCAL_VIDEO_EXTENSION = /\.(?:mp4|webm|mov)$/i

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

export function isWorkspaceVideoPath(src: string): boolean {
  const trimmed = src.trim()
  if (!trimmed || isRemoteOrUnsupportedScheme(trimmed)) return false
  const withoutHashOrQuery = trimmed.replace(/[?#].*$/, '')
  try {
    return LOCAL_VIDEO_EXTENSION.test(decodeURIComponent(withoutHashOrQuery))
  } catch {
    return LOCAL_VIDEO_EXTENSION.test(withoutHashOrQuery)
  }
}

export function WorkspaceImage({ src, alt }: ComponentProps<'img'>) {
  const cwd = useContext(WorkspaceImageContext)
  const label = alt || 'attachment'
  const rawSrc = typeof src === 'string' ? src.trim() : ''
  const inlineDataUrl = rawSrc ? parseInlineDataUrl(rawSrc) : null
  const mediaKind: WorkspaceMediaKind = !inlineDataUrl && isWorkspaceVideoPath(rawSrc) ? 'video' : 'image'
  const canReadWorkspace = Boolean(
    rawSrc &&
      !inlineDataUrl &&
      !isRemoteOrUnsupportedScheme(rawSrc) &&
      cwd &&
      typeof window !== 'undefined' &&
      (mediaKind === 'video' ? window.apex?.workspace?.resolveMedia : window.apex?.app?.readWorkspaceImage),
  )

  const [state, send] = useMachine(workspaceImageMachine)

  const requestKey = canReadWorkspace ? `${mediaKind}\0${cwd}\0${rawSrc}` : ''

  useEffect(() => {
    if (canReadWorkspace && cwd) send({ type: 'LOAD', requestKey, cwd, src: rawSrc, mediaKind })
    else send({ type: 'CLEAR' })
  }, [canReadWorkspace, cwd, mediaKind, rawSrc, requestKey, send])

  if (inlineDataUrl) {
    return <TranscriptImage source={inlineDataUrl} alt={label} />
  }

  const current = canReadWorkspace && state.context.requestKey === requestKey
  if (current && state.matches('ready')) {
    if (state.context.mediaKind === 'video') {
      return <TranscriptVideo source={state.context.dataUrl} mimeType={state.context.mimeType} alt={label} />
    }
    return <TranscriptImage source={state.context.dataUrl} alt={label} />
  }

  const noun = mediaKind === 'video' ? 'Video' : 'Image'
  const status = !canReadWorkspace
    ? noun
    : current && state.matches('error')
      ? `${noun} unavailable`
      : `Loading ${noun.toLowerCase()}`
  const placeholder = (
    <span className={`markdown-image-placeholder ${stylex.props(transcriptStyles.markdownImagePlaceholder).className ?? ''}`}>
      [{status}: {label}]
    </span>
  )
  return mediaKind === 'video' ? (
    <TranscriptVideo alt={label} placeholder={placeholder} />
  ) : (
    <TranscriptImage alt={label} placeholder={placeholder} />
  )
}
