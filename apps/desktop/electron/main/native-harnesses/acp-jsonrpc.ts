import type { Readable, Writable } from 'node:stream'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import { isRecord } from 'apex-core/validation'
import { toolResultContent, withoutToolImages } from './tool-result-content'

/** Maximum newline-delimited JSON-RPC frame size (16 MiB). */
export const MAX_ACP_FRAME_BYTES = 16 * 1024 * 1024

export const AcpConfigOptionValueSchema = Schema.Struct({
  value: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
})
export type AcpConfigOptionValue = Schema.Schema.Type<typeof AcpConfigOptionValueSchema>

export const AcpConfigOptionGroupSchema = Schema.Struct({
  group: Schema.String,
  name: Schema.optional(Schema.String),
  options: Schema.Array(AcpConfigOptionValueSchema),
})
export type AcpConfigOptionGroup = Schema.Schema.Type<typeof AcpConfigOptionGroupSchema>

export const AcpConfigOptionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  category: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  currentValue: Schema.optional(Schema.String),
  options: Schema.optional(Schema.Array(Schema.Union([AcpConfigOptionValueSchema, AcpConfigOptionGroupSchema]))),
})
export type AcpConfigOption = Schema.Schema.Type<typeof AcpConfigOptionSchema>

export const AcpUsageSchema = Schema.Struct({
  inputTokens: Schema.optional(Schema.Number),
  outputTokens: Schema.optional(Schema.Number),
  cachedReadTokens: Schema.optional(Schema.Number),
  cachedWriteTokens: Schema.optional(Schema.Number),
  thoughtTokens: Schema.optional(Schema.Number),
  totalTokens: Schema.optional(Schema.Number),
})
export type AcpUsage = Schema.Schema.Type<typeof AcpUsageSchema>

export const AcpContentBlockSchema = Schema.Struct({
  type: Schema.String,
  content: Schema.optional(Schema.Unknown),
  text: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  data: Schema.optional(Schema.String),
})
export type AcpContentBlock = Schema.Schema.Type<typeof AcpContentBlockSchema>

export const AcpSessionUpdateSchema = Schema.Struct({
  sessionUpdate: Schema.String,
  content: Schema.optional(Schema.Union([AcpContentBlockSchema, Schema.Array(Schema.Unknown)])),
  toolCallId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  kind: Schema.optional(Schema.String),
  rawInput: Schema.optional(Schema.Unknown),
  rawOutput: Schema.optional(Schema.Unknown),
  configOptions: Schema.optional(Schema.Array(AcpConfigOptionSchema)),
  used: Schema.optional(Schema.Number),
  size: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
})
export type AcpSessionUpdate = Schema.Schema.Type<typeof AcpSessionUpdateSchema>

export const AcpSessionUpdateNotificationParamsSchema = Schema.Struct({
  sessionId: Schema.String,
  update: AcpSessionUpdateSchema,
})
export type AcpSessionUpdateNotificationParams = Schema.Schema.Type<typeof AcpSessionUpdateNotificationParamsSchema>

export const AcpInitializeResultSchema = Schema.Struct({
  protocolVersion: Schema.optional(Schema.Number),
  agentInfo: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      version: Schema.optional(Schema.String),
    }),
  ),
  agentCapabilities: Schema.optional(
    Schema.Struct({
      promptCapabilities: Schema.optional(
        Schema.Struct({
          image: Schema.optional(Schema.Boolean),
        }),
      ),
      sessionCapabilities: Schema.optional(
        Schema.Struct({
          resume: Schema.optional(Schema.Unknown),
          load: Schema.optional(Schema.Unknown),
        }),
      ),
      mcpCapabilities: Schema.optional(
        Schema.Struct({
          http: Schema.optional(Schema.Boolean),
        }),
      ),
      _meta: Schema.optional(
        Schema.Struct({
          antigravity: Schema.optional(
            Schema.Struct({
              systemPrompt: Schema.optional(
                Schema.Struct({
                  append: Schema.optional(Schema.Boolean),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
})
export type AcpInitializeResult = Schema.Schema.Type<typeof AcpInitializeResultSchema>

export const AcpPermissionOptionSchema = Schema.Struct({
  optionId: Schema.String,
  name: Schema.optional(Schema.String),
  kind: Schema.String,
})
export type AcpPermissionOption = Schema.Schema.Type<typeof AcpPermissionOptionSchema>

export const AcpPermissionRequestSchema = Schema.Struct({
  sessionId: Schema.String,
  toolCall: Schema.optional(
    Schema.Struct({
      toolCallId: Schema.optional(Schema.String),
      title: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      rawInput: Schema.optional(Schema.Unknown),
    }),
  ),
  options: Schema.optional(Schema.Array(AcpPermissionOptionSchema)),
})
export type AcpPermissionRequest = Schema.Schema.Type<typeof AcpPermissionRequestSchema>

export const AcpAvailableModelSchema = Schema.Struct({
  modelId: Schema.String,
  name: Schema.optional(Schema.String),
})

export const decodeAcpSessionList = Schema.decodeUnknownSync(Schema.Struct({
  sessions: Schema.Array(Schema.Struct({ sessionId: Schema.NonEmptyString, cwd: Schema.NonEmptyString })),
  nextCursor: Schema.optional(Schema.NullOr(Schema.String)),
}))

export const AcpNewSessionResultSchema = Schema.Struct({
  cwd: Schema.optional(Schema.NonEmptyString),
  sessionId: Schema.optional(Schema.String),
  configOptions: Schema.optional(Schema.Array(AcpConfigOptionSchema)),
  models: Schema.optional(
    Schema.Struct({
      availableModels: Schema.optional(Schema.Array(AcpAvailableModelSchema)),
      currentModelId: Schema.optional(Schema.String),
    }),
  ),
  _meta: Schema.optional(
    Schema.Struct({
      antigravity: Schema.optional(
        Schema.Struct({
          tier: Schema.optional(
            Schema.Struct({
              id: Schema.optional(Schema.String),
              name: Schema.optional(Schema.String),
            }),
          ),
        }),
      ),
    }),
  ),
})
export type AcpNewSessionResult = Schema.Schema.Type<typeof AcpNewSessionResultSchema>

export const AcpSetConfigOptionResultSchema = Schema.Struct({
  configOptions: Schema.optional(Schema.Array(AcpConfigOptionSchema)),
})
export type AcpSetConfigOptionResult = Schema.Schema.Type<typeof AcpSetConfigOptionResultSchema>

export const AcpPromptResultSchema = Schema.Struct({
  stopReason: Schema.String,
  usage: Schema.optional(AcpUsageSchema),
})
export type AcpPromptResult = Schema.Schema.Type<typeof AcpPromptResultSchema>

export const JsonRpcErrorObjectSchema = Schema.Struct({
  code: Schema.Number,
  message: Schema.String,
  data: Schema.optional(Schema.Unknown),
})
export type JsonRpcErrorObject = Schema.Schema.Type<typeof JsonRpcErrorObjectSchema>

export const JsonRpcFrameSchema = Schema.Struct({
  jsonrpc: Schema.optional(Schema.String),
  id: Schema.optional(Schema.Union([Schema.Number, Schema.String, Schema.Null])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Unknown),
  result: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
})
export type JsonRpcFrame = Schema.Schema.Type<typeof JsonRpcFrameSchema>

export const decodeAcpInitializeResult = Schema.decodeUnknownSync(AcpInitializeResultSchema)
export const decodeAcpNewSessionResult = Schema.decodeUnknownSync(AcpNewSessionResultSchema)
export const decodeAcpSetConfigOptionResult = Schema.decodeUnknownSync(AcpSetConfigOptionResultSchema)
export const decodeAcpPromptResult = Schema.decodeUnknownSync(AcpPromptResultSchema)

const decodeSessionUpdateOption = Schema.decodeUnknownOption(AcpSessionUpdateNotificationParamsSchema)
const decodePermissionRequestOption = Schema.decodeUnknownOption(AcpPermissionRequestSchema)
const decodeJsonRpcFrameOption = Schema.decodeUnknownOption(JsonRpcFrameSchema)
const decodeJsonRpcErrorOption = Schema.decodeUnknownOption(JsonRpcErrorObjectSchema)

export function decodeAcpSessionUpdateParams(raw: unknown): AcpSessionUpdateNotificationParams | undefined {
  const decoded = decodeSessionUpdateOption(raw)
  return Option.isSome(decoded) ? decoded.value : undefined
}

export function decodeAcpPermissionRequest(raw: unknown): AcpPermissionRequest | undefined {
  const decoded = decodePermissionRequestOption(raw)
  return Option.isSome(decoded) ? decoded.value : undefined
}

export function findAcpConfigOption(
  configs: readonly AcpConfigOption[] | undefined,
  key: string,
): AcpConfigOption | undefined {
  return configs?.find((option) => option.id === key || option.category === key)
}

export function flattenAcpConfigValues(config: AcpConfigOption | undefined): AcpConfigOptionValue[] {
  if (!config?.options) return []
  return config.options
    .flatMap((entry) => ('options' in entry ? entry.options : [entry]))
    .filter((entry) => entry.value.length > 0)
}

export function extractAcpOutput(output: unknown) {
  const blocks: unknown[] = []
  const text = readAcpOutput(output, blocks)
  const details = withoutToolImages(output)
  if (!blocks.length) return { text, details }
  const images = toolResultContent(blocks).filter(block => block.type === 'image')
  return { text, details, images }
}

export function extractAcpOutputText(rawOutput: unknown): string {
  return readAcpOutput(rawOutput, [])
}

function readAcpOutput(rawOutput: unknown, images: unknown[]): string {
  if (typeof rawOutput === 'string') return rawOutput
  if (Array.isArray(rawOutput)) {
    return rawOutput.map((block) => {
      if (!isRecord(block)) return ''
      if (block.type === 'image' || block.content !== undefined) return readAcpOutput(block, images)
      return typeof block.text === 'string' ? block.text : ''
    }).filter(Boolean).join('\n')
  }
  if (isRecord(rawOutput)) {
    const rec = rawOutput
    if (rec.type === 'image') {
      images.push(rec)
      return ''
    }
    const before = images.length
    const inner = rec.content !== undefined ? readAcpOutput(rec.content, images) : ''
    if (typeof rec.text === 'string') return rec.text
    if (inner) return inner
    if (typeof rec.error === 'string') return rec.error
    if (typeof rec.message === 'string') return rec.message
    if (images.length !== before || rec.type === 'content') return ''
    try {
      return JSON.stringify(withoutToolImages(rawOutput)) ?? ''
    } catch {
      return String(rawOutput)
    }
  }
  return ''
}

const UNSAFE_DISPLAY_CHARS = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g

export const sanitizeAcpDisplayText = (text: string): string =>
  text.replace(UNSAFE_DISPLAY_CHARS, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)

export function semverAtLeast(version: string | undefined, minimum: readonly [number, number, number]): boolean {
  const match = typeof version === 'string' ? version.match(/^(\d+)\.(\d+)\.(\d+)/) : null
  if (!match) return false
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])]
  for (let i = 0; i < minimum.length; i++) {
    if (parts[i] !== minimum[i]) return parts[i]! > minimum[i]!
  }
  return true
}

export class JsonRpcRemoteError extends Error {
  readonly method: string
  readonly rpc: JsonRpcErrorObject

  constructor(method: string, rpc: JsonRpcErrorObject) {
    super(`${method}: ${rpc.message}`)
    this.name = 'JsonRpcRemoteError'
    this.method = method
    this.rpc = rpc
  }
}

export class JsonRpcClosedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'JsonRpcClosedError'
  }
}

export interface AcpJsonRpcHandlers {
  onRequest(method: string, params: unknown): Promise<unknown> | unknown
  onNotification(method: string, params: unknown): void
  onClose?(error: Error): void
}

export interface AcpRequestActivity {
  isPaused(): boolean
  refresh?: () => void
}

export interface AcpRequestOptions<T> {
  signal?: AbortSignal
  timeoutMs?: number
  activity?: AcpRequestActivity
  decode?: (raw: unknown) => T
}

interface PendingRequest {
  method: string
  resolve(value: unknown): void
  reject(error: Error): void
}

export class AcpJsonRpcPeer {
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private buffer = ''
  private closedError: Error | undefined
  private readonly output: Writable
  private readonly handlers: AcpJsonRpcHandlers

  constructor(input: Readable, output: Writable, handlers: AcpJsonRpcHandlers) {
    this.output = output
    this.handlers = handlers
    input.setEncoding('utf8')
    input.on('data', (chunk: string) => this.onData(chunk))
    input.on('end', () => this.close(new JsonRpcClosedError('ACP stream ended')))
    input.on('error', (error: Error) => this.close(error))
    output.on('error', (error: Error) => this.close(error))
  }

  get isClosed(): boolean {
    return this.closedError !== undefined
  }

  request<T = unknown>(method: string, params: unknown, options: AcpRequestOptions<T> = {}): Promise<T> {
    if (this.closedError) {
      return Promise.reject(new JsonRpcClosedError(`${method}: transport closed (${this.closedError.message})`))
    }
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const { activity, timeoutMs } = options
      const refresh = () => {
        if (!timeoutMs || timeoutMs <= 0 || !this.pending.has(id)) return
        if (activity?.isPaused()) {
          clearTimeout(timer)
          timer = undefined
          return
        }
        if (timer) {
          timer.refresh()
          return
        }
        timer = setTimeout(() => {
          this.pending.delete(id)
          cleanup()
          reject(new Error(`${method}: no response within ${timeoutMs}ms`))
        }, timeoutMs)
        timer.unref?.()
      }
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        // Steering can bind the same activity to a newer request before aborting this one.
        if (activity?.refresh === refresh) delete activity.refresh
        options.signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        this.pending.delete(id)
        cleanup()
        const reason = options.signal?.reason
        reject(reason instanceof Error ? reason : new Error(`${method}: aborted`))
      }

      this.pending.set(id, {
        method,
        resolve: (value) => {
          cleanup()
          if (options.decode) {
            try {
              resolve(options.decode(value))
            } catch (error) {
              reject(error instanceof Error ? error : new Error(`${method}: invalid ACP response payload`))
            }
            return
          }
          resolve(value as T)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
      })

      if (options.signal?.aborted) {
        onAbort()
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })
      if (activity) activity.refresh = refresh
      refresh()
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    if (!this.closedError) {
      this.write({ jsonrpc: '2.0', method, params })
    }
  }

  close(error: Error): void {
    if (this.closedError) return
    this.closedError = error
    this.buffer = ''
    for (const [id, pending] of this.pending) {
      this.pending.delete(id)
      pending.reject(new JsonRpcClosedError(`${pending.method}: ${error.message}`))
    }
    this.handlers.onClose?.(error)
  }

  private write(message: unknown): void {
    if (this.closedError) return
    try {
      this.output.write(`${JSON.stringify(message)}\n`)
    } catch (error) {
      this.close(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private onData(chunk: string): void {
    if (this.closedError) return
    this.buffer += chunk
    let start = 0
    for (let newline = this.buffer.indexOf('\n'); newline >= 0; newline = this.buffer.indexOf('\n', start)) {
      const line = this.buffer.slice(start, newline)
      if (Buffer.byteLength(line, 'utf8') > MAX_ACP_FRAME_BYTES) {
        this.close(new JsonRpcClosedError('ACP frame exceeded 16 MiB limit'))
        return
      }
      const trimmed = line.trim()
      start = newline + 1
      if (trimmed) this.onLine(trimmed)
      if (this.closedError) return
    }
    this.buffer = this.buffer.slice(start)
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_ACP_FRAME_BYTES) {
      this.close(new JsonRpcClosedError('ACP frame exceeded 16 MiB limit'))
    }
  }

  private onLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      // Malformed frames are ignored so a stray log line cannot break the link.
      return
    }
    const decodedFrame = decodeJsonRpcFrameOption(parsed)
    if (Option.isNone(decodedFrame)) return
    const frame = decodedFrame.value

    if (frame.method === undefined) {
      if (typeof frame.id !== 'number') return
      const pending = this.pending.get(frame.id)
      if (!pending) return
      this.pending.delete(frame.id)
      if (frame.error === undefined) {
        pending.resolve(frame.result)
        return
      }
      const decodedError = decodeJsonRpcErrorOption(frame.error)
      const rpc: JsonRpcErrorObject = Option.isSome(decodedError)
        ? decodedError.value
        : { code: -32603, message: 'unknown error' }
      pending.reject(new JsonRpcRemoteError(pending.method, rpc))
      return
    }

    if (frame.id === undefined || frame.id === null) {
      try {
        this.handlers.onNotification(frame.method, frame.params)
      } catch {
        // Observer exceptions must not tear down the JSON-RPC transport.
      }
      return
    }

    const requestId = frame.id
    void Promise.resolve()
      .then(() => this.handlers.onRequest(frame.method!, frame.params))
      .then(
        (result) => this.write({ jsonrpc: '2.0', id: requestId, result: result ?? null }),
        (error: unknown) =>
          this.write({
            jsonrpc: '2.0',
            id: requestId,
            error:
              error instanceof JsonRpcRemoteError
                ? error.rpc
                : { code: -32603, message: error instanceof Error ? error.message : String(error) },
          }),
      )
  }
}
