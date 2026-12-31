import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { decodeAcpSessionUpdateParams } from '../../apps/desktop/electron/main/native-harnesses/acp-jsonrpc'
import { translateAcpSessionUpdate, type AcpTranslationState } from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'
import { claudeHistory, createClaudeTranslation, translateClaudeMessage } from '../../apps/desktop/electron/main/native-harnesses/claude-messages'
import { translateCodexNotification } from '../../apps/desktop/electron/main/native-harnesses/codex-protocol'
import { resultImages, resultText } from '../../apps/desktop/src/lib/events/parse'
import { applyApexEvent } from '../../apps/desktop/src/lib/events/reduce'

const image = { type: 'image', mimeType: 'image/png', data: 'YWJj' }
const other = { ...image, mimeType: 'image/webp', data: 'ZA==' }
type Block = typeof image | { type: 'text'; text: string }

function codex(content: Block[]) {
  return codexResult({ result: { content, isError: true } })
}

function codexResult(fields: Record<string, unknown>) {
  const item = { type: 'mcpToolCall', id: 't', tool: 'capture', status: 'completed', ...fields }
  return translateCodexNotification({ method: 'item/completed', params: { threadId: 's', turnId: '1', item } })[0]
}

function acp(update: Record<string, unknown>, state: AcpTranslationState = { tools: new Map(), mcpServerNames: new Set() }) {
  const params = decodeAcpSessionUpdateParams({
    sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'failed', ...update },
  })
  if (!params) throw new Error('Invalid ACP fixture')
  return translateAcpSessionUpdate(params.update, state)[0]
}

function claude(content: Block[]) {
  const blocks = content.map(block => 'data' in block
    ? { type: 'image', source: { type: 'base64', data: block.data, media_type: block.mimeType } }
    : block)
  const entry = (type: 'user' | 'assistant', uuid: string, content: unknown) => ({
    type, uuid, session_id: 's', parent_tool_use_id: null, parent_agent_id: null, message: { role: type, content },
  })
  const messages = [
    entry('assistant', '1', [{ type: 'tool_use', id: 't', name: 'capture', input: {} }]),
    entry('user', '2', [{ type: 'tool_result', tool_use_id: 't', content: blocks, is_error: true }]),
  ]
  const state = createClaudeTranslation()
  const events = messages.flatMap(message => translateClaudeMessage(message as SDKMessage, state))
  return { live: events[1], imported: claudeHistory(messages)[0].parts[1] }
}

it.each<{ label: string; content: Block[]; text: string; images: Block[] }>([
  { label: 'mixed', content: [{ type: 'text', text: 'before' }, image, { type: 'text', text: 'after' }, other], text: 'before\nafter', images: [image, other] },
  { label: 'image only', content: [image], text: '', images: [image] },
  { label: 'unsafe', content: [
    { ...image, mimeType: 'image/svg+xml' }, { ...image, mimeType: 'text/html' }, { ...image, data: 'bad!' },
    { ...image, data: 'A'.repeat(2 * 1024 * 1024 + 4) }, other,
  ], text: '', images: [other] },
])('preserves $label results through the live reducer and Claude replay', ({ content, text, images }) => {
  const { live, imported } = claude(content)
  const expected = { type: 'toolResult', toolCallId: 't', text, images, isError: true }
  expect(imported).toMatchObject(expected)
  for (const event of [
    codex(content), live, acp({ content: content.map(content => ({ type: 'content', content })) }), acp({ rawOutput: { content } }),
  ]) {
    expect(event.type).toBe('tool_execution_end')
    expect(resultImages(event.result)).toEqual(images)
    expect(resultText(event.result)).toBe(text)
    expect(applyApexEvent([], event)[0].parts.at(-1)).toMatchObject(expected)
    expect(JSON.stringify(event)).not.toMatch(/svg\+xml|text\/html|bad!|A{100}/)
  }
})

const rejected = [
  { ...image, data: 'A'.repeat(2 * 1024 * 1024 + 4) },
  { ...image, mimeType: 'image/svg+xml', data: 'YmFk' },
]

it('decodes dynamic Codex items and direct result arrays with the shared image budget', () => {
  const contentItems = [
    { type: 'inputText', text: 'saved' },
    ...[...rejected, { ...image, data: 'B'.repeat(2 * 1024 * 1024) }, other].map(block => ({
      type: 'inputImage', imageUrl: 'data:' + block.mimeType + ';base64,' + block.data,
    })),
  ]
  for (const event of [
    codexResult({ type: 'dynamicToolCall', contentItems }),
    codexResult({ result: [{ type: 'text', text: 'saved' }, ...rejected, other] }),
  ]) {
    expect(resultText(event.result)).toBe('saved')
    expect(resultImages(event.result)).toEqual([other])
    expect(JSON.stringify(event)).not.toMatch(/YmFk|A{100}|B{100}/)
  }
})

it('redacts nested images from Codex and ACP fallback JSON and ACP cached details', () => {
  const nested = { metadata: { count: 3, previews: [
    ...rejected, image, 'data:image/svg+xml;base64,YmFk', { type: 'base64', media_type: 'image/png', data: image.data },
  ] } }
  const safe = { metadata: { count: 3, previews: [] } }
  for (const event of [codexResult({ result: nested }), acp({ rawOutput: nested })]) {
    expect(resultText(event.result)).toBe(JSON.stringify(safe))
  }
  const display = acp({ content: [{ type: 'content', content: nested }] })
  expect(display.result).toEqual({
    content: [{ type: 'text', text: JSON.stringify(safe) }],
    details: [{ type: 'content', content: safe }],
  })
  const state: AcpTranslationState = { tools: new Map(), mcpServerNames: new Set() }
  const partial = acp({ status: 'in_progress', rawOutput: { ...nested, text: 'ok', content: [other] } }, state)
  const end = acp({ status: 'completed' }, state)
  for (const result of [partial.partialResult, end.result]) {
    expect(result).toMatchObject({ details: safe })
    expect(resultImages(result)).toEqual([other])
    expect(JSON.stringify(result)).not.toMatch(/YmFk|A{100}|YWJj/)
    expect(JSON.stringify(result).split(other.data)).toHaveLength(2)
  }
})

it('retains ACP images across status-only completion without duplicating raw and display data', () => {
  const state: AcpTranslationState = { tools: new Map(), mcpServerNames: new Set() }
  const partial = acp({ status: 'in_progress', rawOutput: { text: 'captured', content: [image] }, content: [image] }, state)
  expect(resultImages(partial.partialResult)).toEqual([image])
  const end = acp({ status: 'completed' }, state)
  expect(resultImages(end.result)).toEqual([image])
  expect(resultText(end.result)).toBe('captured')
  expect(JSON.stringify(end).split(image.data)).toHaveLength(2)
})

it('keeps newer complete images within the cumulative transcript budget', () => {
  const large = { ...image, data: 'A'.repeat(2 * 1024 * 1024) }
  const content = [large, other]
  const { live, imported } = claude(content)
  expect(imported).toMatchObject({ images: [other] })
  for (const event of [codex(content), live, acp({ content })]) {
    expect(resultImages(event.result)).toEqual([other])
    expect(JSON.stringify(event)).not.toContain(large.data)
  }
})
