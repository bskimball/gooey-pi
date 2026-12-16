import * as Schema from 'effect/Schema'
import type { EditorDiagnostic } from 'apex-core/types/api'

const limit = 200
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))
const payload = (value: unknown) => (typeof value === 'string' ? decodeJson(value) : value)
const position = Schema.Struct({ line: Schema.Int, column: Schema.Int })
const optionalNumber = Schema.optional(Schema.Int)
type Position = typeof position.Type

function diagnostic(message: string, severity: string, source: string | undefined, start: Position, end?: Position): EditorDiagnostic {
  const line = Math.max(1, start.line)
  const column = Math.max(1, start.column)
  const endLine = Math.max(line, end?.line ?? line)
  return {
    line,
    column,
    endLine,
    endColumn: Math.max(endLine === line ? column : 1, end?.column ?? column + 1),
    severity: severity === 'error' || severity === 'fatal' ? 'error' : severity === 'warning' || severity === 'warn' ? 'warning' : severity === 'hint' ? 'hint' : 'info',
    message,
    source,
  }
}

const decodeVsCode = Schema.decodeUnknownSync(
  Schema.Struct({
    diagnostics: Schema.Array(
      Schema.Struct({
        start: position,
        end: position,
        severity: Schema.String,
        message: Schema.String,
        source: Schema.optional(Schema.String),
      }),
    ),
  }),
)

export function mapVsCodeDiagnostics(value: unknown): EditorDiagnostic[] {
  // The extension converts VS Code's range to one-based line and column values.
  return decodeVsCode(value)
    .diagnostics.slice(0, limit)
    .map((item) => diagnostic(item.message, item.severity, item.source, item.start, item.end))
}

const decodeOxlint = Schema.decodeUnknownSync(
  Schema.Struct({
    diagnostics: Schema.Array(
      Schema.Struct({
        message: Schema.String,
        severity: Schema.String,
        labels: Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Int, column: Schema.Int, length: optionalNumber, offset: optionalNumber }) })),
      }),
    ),
  }),
)

export function parseOxlintDiagnostics(value: unknown, source?: Buffer): EditorDiagnostic[] {
  const positionAt = source && bytePositions(source)
  return decodeOxlint(payload(value))
    .diagnostics.slice(0, limit)
    .map((item) => {
      const start = item.labels[0]?.span ?? { line: 1, column: 1 }
      if (positionAt && start.offset !== undefined) {
        return diagnostic(item.message, item.severity, 'oxlint', positionAt(start.offset), positionAt(start.offset + (start.length ?? 1)))
      }
      return diagnostic(item.message, item.severity, 'oxlint', start, { line: start.line, column: start.column + Math.max(1, start.length ?? 1) })
    })
}

const decodeEslint = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      messages: Schema.Array(
        Schema.Struct({
          message: Schema.String,
          severity: Schema.Int,
          line: optionalNumber,
          column: optionalNumber,
          endLine: optionalNumber,
          endColumn: optionalNumber,
        }),
      ),
    }),
  ),
)

export function parseEslintDiagnostics(value: unknown): EditorDiagnostic[] {
  const messages = decodeEslint(payload(value)).flatMap((file) => file.messages)
  return messages.slice(0, limit).map((item) => {
    const start = { line: item.line ?? 1, column: item.column ?? 1 }
    return diagnostic(item.message, item.severity === 2 ? 'error' : 'warning', 'eslint', start, { line: item.endLine ?? start.line, column: item.endColumn ?? start.column + 1 })
  })
}

const ruffPosition = Schema.Struct({ row: Schema.Int, column: Schema.Int })
const decodeRuff = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      message: Schema.String,
      severity: Schema.optional(Schema.String),
      location: ruffPosition,
      end_location: ruffPosition,
    }),
  ),
)

export function parseRuffDiagnostics(value: unknown): EditorDiagnostic[] {
  return decodeRuff(payload(value))
    .slice(0, limit)
    .map((item) => diagnostic(item.message, item.severity ?? 'error', 'ruff', { line: item.location.row, column: item.location.column }, { line: item.end_location.row, column: item.end_location.column }))
}

const decodeBiome = Schema.decodeUnknownSync(
  Schema.Struct({
    diagnostics: Schema.Array(
      Schema.Struct({
        description: Schema.String,
        severity: Schema.String,
        location: Schema.Struct({
          span: Schema.optional(Schema.NullOr(Schema.Tuple([Schema.Int, Schema.Int]))),
          sourceCode: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      }),
    ),
  }),
)

// Biome and oxlint count UTF-8 bytes, while the editor uses UTF-16 columns.
function bytePositions(bytes: Buffer) {
  let line = 1
  let start = 0
  return (offset: number): Position => {
    if (offset < start) {
      line = 1
      start = 0
    }
    const prefix = bytes.subarray(0, Math.max(0, offset))
    for (let i = prefix.indexOf(10, start); i !== -1; i = prefix.indexOf(10, start)) {
      line++
      start = i + 1
    }
    return { line, column: prefix.toString('utf8', start).length + 1 }
  }
}

export function parseBiomeDiagnostics(value: unknown, sourceText: Buffer | string = ''): EditorDiagnostic[] {
  const positions = new Map<string | Buffer, ReturnType<typeof bytePositions>>()
  function positionsFor(text: string | Buffer) {
    let lookup = positions.get(text)
    if (!lookup) {
      lookup = bytePositions(Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8'))
      positions.set(text, lookup)
    }
    return lookup
  }
  return decodeBiome(payload(value))
    .diagnostics.slice(0, limit)
    .map((item) => {
      const { span, sourceCode } = item.location
      const positionAt = positionsFor(sourceCode || sourceText)
      return diagnostic(item.description, item.severity, 'biome', positionAt(span?.[0] ?? 0), span ? positionAt(span[1]) : undefined)
    })
}
