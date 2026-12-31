import * as S from 'effect/Schema'
import { isRecord } from 'apex-core/validation'

// Match the transcript's per-result image budget and TranscriptImage's raster formats.
const MAX_IMAGE_CHARS = 2 * 1024 * 1024
const MAX_PARTS = 200
const image = S.Struct({
  type: S.Literal('image'),
  mimeType: S.Literals(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  data: S.NonEmptyString.check(S.isMaxLength(MAX_IMAGE_CHARS), S.isPattern(/^[a-zA-Z0-9+/]+={0,2}$/)),
})
const decodeImage = S.decodeUnknownOption(image)
export type ToolImage = typeof image.Type
const blockSchema = S.Union([image, S.Struct({ type: S.Literal('text'), text: S.String })])
type ToolBlock = typeof blockSchema.Type
export const decodeToolResult = S.decodeUnknownSync(S.Struct({ content: S.Array(blockSchema) }))

// Metadata and JSON fallbacks must never carry a second copy of a tool image.
export function withoutToolImages(value: unknown, depth = 0): unknown {
  if (depth > 64) return undefined
  if (typeof value === 'string' && /^data:image\//i.test(value)) return undefined
  if (Array.isArray(value)) return value.map(item => withoutToolImages(item, depth + 1)).filter(item => item !== undefined)
  if (!isRecord(value)) return value
  const mime = value.mimeType ?? value.mime_type ?? value.media_type
  if (value.type === 'image' || value.type === 'inputImage' || value.type === 'input_image' || value.type === 'image_url'
    || (typeof mime === 'string' && /^image\//i.test(mime))) return undefined
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const clean = withoutToolImages(item, depth + 1)
    return clean === undefined ? [] : [[key, clean]]
  }))
}

export function transcriptToolContent(content: readonly ToolBlock[]) {
  const images = content.filter(part => part.type === 'image')
  const text = content.filter(part => part.type === 'text').map(part => part.text).filter(Boolean).join('\n')
  return images.length ? { text, images } : { text }
}

export function toolResultContent(blocks: readonly unknown[]): ToolBlock[] {
  const content: ToolBlock[] = []
  let remaining = MAX_IMAGE_CHARS
  // As in resultImages, favor recent images and retain the first 20 and last 180 parts.
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    if (!isRecord(block)) continue
    if (block.type === 'image') {
      if (!remaining || (i >= 20 && i < blocks.length - (MAX_PARTS - 20))) continue
      const decoded = decodeImage(block)
      if (decoded._tag === 'Some' && decoded.value.data.length <= remaining) {
        remaining -= decoded.value.data.length
        content.push(decoded.value)
      }
    } else if ((block.type === 'text' || block.type === undefined) && typeof block.text === 'string') {
      content.push({ type: 'text', text: block.text })
    }
  }
  return content.reverse()
}
