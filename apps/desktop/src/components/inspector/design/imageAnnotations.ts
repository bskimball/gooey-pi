import type { DesignAssetPayload, DesignPin, DesignRect } from 'apex-core/design'

// Keep the pinned revision across workspace switches, without copying image bytes into IPC state.
export const pinImage = Symbol('design pin image')
type Draft = DesignPin & { [pinImage]?: DesignAssetPayload }
type Size = Pick<DesignRect, 'width' | 'height'>
type Point = Pick<DesignRect, 'x' | 'y'>

export function imageTarget(frame: Size, start: Point, dx: number, dy: number, zoom: number) {
  const x = Math.max(0, Math.min(frame.width, start.x + dx))
  const y = Math.max(0, Math.min(frame.height, start.y + dy))
  const width = Math.abs(x - start.x)
  const height = Math.abs(y - start.y)
  if (Math.min(width, height) * zoom < 4) return { ...start, rect: undefined }
  const rect = { x: Math.min(start.x, x), y: Math.min(start.y, y), width, height }
  return { x: Math.round(rect.x + width / 2), y: Math.round(rect.y + height / 2), rect }
}

function contain(frame: Size, image: Size) {
  const scale = Math.min(frame.width / image.width, frame.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height, scale }
}

// CSS object-fit: contain adds centered margins when the user changes the frame aspect ratio.
export function projectPin(pin: DesignPin, frame: Size, image?: Size) {
  if (!image?.width || !image.height || !pin.frameWidth || !pin.frameHeight) return pin
  const from = contain({ width: pin.frameWidth, height: pin.frameHeight }, image)
  const to = contain(frame, image)
  const k = to.scale / from.scale
  const project = ({ x, y }: Point) => ({ x: to.x + (x - from.x) * k, y: to.y + (y - from.y) * k })
  const r = pin.rect
  return { ...project(pin), rect: r && { ...project(r), width: r.width * k, height: r.height * k } }
}

type Mark = { pin: DesignPin; number: number }

export function drawAnnotations(ctx: CanvasRenderingContext2D, image: HTMLImageElement, marks: Mark[]) {
  const frame = ctx.canvas
  const natural = {
    width: image.naturalWidth || frame.width,
    height: image.naturalHeight || frame.height,
  }
  const bounds = contain(frame, natural)
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, frame.width, frame.height)
  ctx.drawImage(image, bounds.x, bounds.y, bounds.width, bounds.height)
  const radius = Math.max(8, Math.min(18, frame.width / 65))
  ctx.font = 'bold ' + radius + 'px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const accent = '#ce1749'
  const used: Point[] = []
  for (const { pin, number } of marks) {
    const { x, y, rect } = projectPin(pin, frame, natural)
    if (rect) {
      ctx.fillStyle = 'rgba(206,23,73,0.09)'
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
      for (const color of ['#fff', accent]) {
        ctx.strokeStyle = color
        ctx.lineWidth = color === accent ? 2 : 4
        ctx.strokeRect(rect.x, rect.y, rect.width, rect.height)
      }
    }
    // Offset the number to leave the actual target visible, even near edges.
    const inset = radius + 2
    let cx = x, cy = y
    for (let i = 0; i < 48; i++) {
      const angle = (i - 1) * Math.PI / 4
      const distance = radius * (2 + 2 * Math.floor(i / 8))
      cx = Math.max(inset, Math.min(frame.width - inset, x + distance * Math.cos(angle)))
      cy = Math.max(inset, Math.min(frame.height - inset, y + distance * Math.sin(angle)))
      if (Math.hypot(cx - x, cy - y) > inset && used.every(p => Math.hypot(cx - p.x, cy - p.y) > 2 * inset)) break
    }
    used.push({ x: cx, y: cy })
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(cx, cy)
    for (const color of ['#fff', accent]) {
      ctx.strokeStyle = color
      ctx.lineWidth = color === accent ? 2 : 4
      ctx.stroke()
    }
    ctx.fillStyle = accent
    ctx.strokeStyle = '#fff'
    for (const [a, b, r] of [[x, y, 3], [cx, cy, radius]]) {
      ctx.beginPath()
      ctx.arc(a, b, r, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
    ctx.fillStyle = '#fff'
    ctx.fillText(String(number), cx, cy)
  }
}

export async function designImages(pins: readonly Draft[], slots: number, remainingBytes: number) {
  const groups = new Map<string, { asset: DesignAssetPayload; marks: Mark[] }>()
  pins.forEach((pin, index) => {
    const asset = pin[pinImage]
    if (!asset) return
    const key = pin.workspace + '/' + pin.file
    const group = groups.get(key) ?? { asset, marks: [] }
    if (asset.data !== group.asset.data) throw new Error('Pins reference different revisions of ' + pin.file + '. Send them separately.')
    group.marks.push({ pin, number: index + 1 })
    groups.set(key, group)
  })
  if (groups.size > slots) throw new Error('Each annotated frame needs one image slot. Send fewer frames or attachments.')
  const results = []
  // JSON wrapper, separators and the optional images field fit in 96 bytes per PNG.
  for (const { asset, marks } of groups.values()) {
    const budget = Math.floor(remainingBytes / (groups.size - results.length)) - 96
    const image = new Image()
    image.src = 'data:' + asset.mime + ';base64,' + asset.data
    await image.decode()
    const { frameWidth: width = image.naturalWidth, frameHeight: height = image.naturalHeight } = marks[0].pin
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx || !width || !height) throw new Error('Cannot render the annotated image.')
    let scale = Math.min(1, 2048 / Math.max(width, height))
    while (true) {
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      drawAnnotations(ctx, image, marks)
      const data = canvas.toDataURL('image/png').split(',')[1]
      if (data && data.length <= budget) {
        results.push({ type: 'image' as const, data, mimeType: 'image/png' as const })
        remainingBytes -= data.length + 96
        break
      }
      scale *= 0.75
      if (Math.max(width, height) * scale < 256) throw new Error('Annotated image exceeds the message limit. Send fewer attachments.')
    }
  }
  return results
}
