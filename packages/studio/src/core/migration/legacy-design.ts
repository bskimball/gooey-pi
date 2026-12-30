import type { DesignWorkspaceManifest, DesignBoardDocument, DesignBoardElement } from 'apex-core/design'
import { generateKeyBetween } from '../graph/fractional'
import {
  blankStudioDocument,
  createDefaultNodeBase,
  encodeStudioDocument,
  translationMatrix,
  type StudioDocument,
  type StudioNode,
  type StudioNodeBase,
  type StudioAssetEntry,
  type TextNode,
  type Stroke,
} from '../schema/index'

interface LegacyDesignOptions {
  slug: string
  manifest: DesignWorkspaceManifest
  boardsByFile?: Readonly<Record<string, DesignBoardDocument>>
  imageAssets?: Readonly<Record<string, Omit<StudioAssetEntry, 'id'>>>
}

function textNode(base: StudioNodeBase, text: string, color: string, fontSize: number, center = false): TextNode {
  return { ...base, kind: 'text', runs: [{ text, color, fontSize, fontWeight: 400, fontFamily: 'sans-serif' }], align: center ? 'center' : 'left', lineHeight: 1, autoSize: center ? 'none' : 'width' }
}

const colorValue = (color: string) => (color.startsWith('#') ? color : color.toLowerCase())

function boardNodes(base: StudioNodeBase, e: DesignBoardElement): StudioNode[] {
  const color = colorValue(e.color)
  if (e.kind === 'text') {
    return [textNode({ ...base, transform: translationMatrix(e.x, e.y), size: { width: Math.min(1_000_000, e.text.length * e.fontSize * 0.6), height: e.fontSize } }, e.text, color, e.fontSize)]
  }
  const stroke: Stroke = { width: e.strokeWidth, paint: { type: 'solid', color }, cap: 'round', join: 'round' }
  if ('x1' in e) {
    return [
      {
        ...base,
        kind: 'connector',
        start: { type: 'point', x: e.x1, y: e.y1 },
        end: { type: 'point', x: e.x2, y: e.y2 },
        stroke,
        routing: 'straight',
        arrowStart: 'none',
        arrowEnd: e.kind === 'arrow' ? 'arrow' : 'none',
        ...(e.label !== undefined ? { label: e.label } : {}),
      },
    ]
  }
  const vector = { ...base, kind: 'vector', strokes: [stroke], effects: [] } as const
  if (e.kind === 'stroke') {
    // Ink points use the original board coordinate space.
    const points: number[] = []
    for (let i = 0; i < e.points.length; i += 2) points.push(e.points[i], e.points[i + 1], 1)
    return [{ ...vector, geometry: { type: 'ink', points }, fills: [] }]
  }
  const shape: StudioNode = {
    ...vector,
    transform: translationMatrix(e.x, e.y),
    size: { width: e.width, height: e.height },
    geometry: { type: 'shape', shape: e.kind },
    fills: e.fill ? [{ type: 'solid', color: colorValue(e.fill) }] : [],
  }
  if (e.label === undefined) return [shape]
  const label = createDefaultNodeBase({
    id: base.id + '-label',
    index: 'a0',
    parentId: base.id,
    name: 'Label',
    transform: translationMatrix(0, (e.height - 18) / 2),
    size: { width: e.width, height: 18 },
  })
  return [shape, textNode(label, e.label, color, 18, true)]
}

export function studioFromLegacyDesign({ slug, manifest, boardsByFile, imageAssets }: LegacyDesignOptions): StudioDocument {
  const blank = blankStudioDocument(slug, manifest.name, manifest.createdAt)
  const nodes: Record<string, StudioNode> = {}
  const assets: Record<string, StudioAssetEntry> = {}
  let index: string | null = null
  for (const [i, frame] of manifest.frames.entries()) {
    const { file, width, height, kind } = frame
    const size = { width, height }
    const id = 'frame-' + i
    const board = kind === 'whiteboard' && boardsByFile && Object.hasOwn(boardsByFile, file) ? boardsByFile[file] : undefined
    index = generateKeyBetween(index, null)
    nodes[id] = {
      ...createDefaultNodeBase({
        id,
        index,
        name: frame.label ?? file,
        transform: translationMatrix(frame.x, frame.y),
        size,
        clip: true,
        meta: { file, kind, ...(board ? { boardWidth: board.width, boardHeight: board.height } : {}), ...(manifest.indexed !== undefined ? { indexed: manifest.indexed } : {}) },
      }),
      kind: 'artboard',
      background: board ? colorValue(board.background) : blank.meta.defaultBackground,
      ...(frame.preset ? { preset: frame.preset } : {}),
    }
    const base = createDefaultNodeBase({ id: id + '-content', index: 'a0', name: file, parentId: id, size })
    if (kind === 'html') {
      nodes[base.id] = { ...base, kind: 'html', entryFile: file, interactive: true }
    } else if (kind === 'image') {
      const image = imageAssets && Object.hasOwn(imageAssets, file) ? imageAssets[file] : undefined
      const assetId = 'image-' + i
      assets[assetId] = { ...(image ?? { sha256: '', bytes: 0, mime: 'application/octet-stream', width, height }), id: assetId }
      nodes[base.id] = { ...base, kind: 'raster', purpose: 'image', source: { type: 'asset', assetId }, adjustments: [] }
    } else if (board) {
      let childIndex: string | null = null
      for (const [j, element] of board.elements.entries()) {
        childIndex = generateKeyBetween(childIndex, null)
        const child = { ...base, id: id + '-element-' + j, index: childIndex, name: element.id, meta: { legacyId: element.id } }
        for (const node of boardNodes(child, element)) nodes[node.id] = node
      }
    }
  }
  const document = { ...blank, meta: { ...blank.meta, updatedAt: manifest.updatedAt }, nodes, assets }
  // Enforce the v1 byte budget as well as schema and graph constraints.
  encodeStudioDocument(document)
  return document
}
