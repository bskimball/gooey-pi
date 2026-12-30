import * as S from 'effect/Schema'
import { StudioNode } from './nodes'
import { AssetId, Color, MAX_STUDIO_BYTES, MAX_STUDIO_NODES, STUDIO_DOCUMENT_VERSION, StudioSlug } from './primitives'

const count = S.Int.check(S.isGreaterThanOrEqualTo(0))
export const StudioAssetEntry = S.Struct({ id: AssetId, sha256: S.String, mime: S.String, bytes: count, width: S.optional(count), height: S.optional(count) })
export type StudioAssetEntry = typeof StudioAssetEntry.Type
export const StudioDocumentMeta = S.Struct({ slug: StudioSlug, name: S.String, createdAt: S.Finite, updatedAt: S.Finite, defaultBackground: Color, gridSize: S.optional(S.Finite) })
export type StudioDocumentMeta = typeof StudioDocumentMeta.Type
// Keep all keys for the id comparison, including keys outside the id grammar.
const documentFields = S.Struct({
  version: S.Literal(STUDIO_DOCUMENT_VERSION),
  seq: count,
  meta: StudioDocumentMeta,
  nodes: S.Record(S.String, StudioNode),
  assets: S.Record(S.String, StudioAssetEntry),
})
export type StudioDocument = typeof documentFields.Type

export function validateStudioDocumentInvariants({ nodes, assets }: StudioDocument): string[] {
  const errors: string[] = []
  const ids = Object.keys(nodes)
  if (ids.length > MAX_STUDIO_NODES) errors.push(`Document exceeds ${MAX_STUDIO_NODES} nodes`)
  for (const [key, asset] of Object.entries(assets)) {
    if (key !== asset.id) errors.push(`Asset key ${key} does not match id ${asset.id}`)
  }
  const siblings = new Map<string | null, Set<string>>()
  const done = new Set<string>()
  for (const key of ids) {
    const { id, parentId, index } = nodes[key]
    if (key !== id) errors.push(`Node key ${key} does not match id ${id}`)
    if (parentId !== null && !Object.hasOwn(nodes, parentId)) errors.push(`Node ${id} has missing parent ${parentId}`)
    let indices = siblings.get(parentId)
    if (!indices) {
      indices = new Set()
      siblings.set(parentId, indices)
    }
    if (indices.has(index)) errors.push(`Duplicate sibling index ${index} for node ${id}`)
    indices.add(index)
    // Walk each edge once, without recursion even for a 50,000-deep chain.
    if (done.has(key)) continue
    const chain = new Set<string>()
    let current: string | null = key
    while (current !== null && Object.hasOwn(nodes, current) && !done.has(current)) {
      if (chain.has(current)) {
        errors.push(`Parent cycle at node ${current}`)
        break
      }
      chain.add(current)
      current = nodes[current].parentId
    }
    for (const visited of chain) done.add(visited)
  }
  return errors
}
export const StudioDocument = documentFields.check(S.makeFilter((doc) => validateStudioDocumentInvariants(doc)[0] ?? true))
export function blankStudioDocument(slug: string, name: string, now = Date.now()): StudioDocument {
  return StudioDocument.make({ version: STUDIO_DOCUMENT_VERSION, seq: 0, meta: { slug, name, createdAt: now, updatedAt: now, defaultBackground: '#ffffff' }, nodes: {}, assets: {} })
}
function bounded(json: string) {
  if (json.length > MAX_STUDIO_BYTES || new TextEncoder().encode(json).length > MAX_STUDIO_BYTES) throw new Error('Studio document exceeds 16 MiB limit')
  return json
}
const documentJson = S.fromJsonString(StudioDocument)
export function decodeStudioDocument(json: string) {
  return S.decodeUnknownSync(documentJson)(bounded(json))
}
export function encodeStudioDocument(doc: StudioDocument) {
  return bounded(S.encodeSync(documentJson)(doc))
}
