import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as S from 'effect/Schema'

const mask = '••••••••'
const ttl = 30 * 60_000
const secrets = new Map<string, { value: string; timer: ReturnType<typeof setTimeout>; expires: number }>()
const validId = S.is(S.String.check(S.isUUID()))
const labelSchema = S.String.check(S.isMinLength(1), S.isMaxLength(80), S.isPattern(/^[^\r\n[\]]+$/))
const valueSchema = S.String.check(S.isMinLength(1), S.isMaxLength(65536))
const referenceSchema = S.String.check(S.isMaxLength(1024), S.isPattern(/^op:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+$/))

export function deleteEphemeral(id: unknown) {
  if (!validId(id)) return false
  clearTimeout(secrets.get(id)?.timer)
  return secrets.delete(id)
}

export function clearEphemeralSecrets() {
  for (const id of secrets.keys()) deleteEphemeral(id)
}

export function storeEphemeral(label: unknown, value: unknown) {
  // Schema decoding errors can include the input. Never serialize them over IPC.
  if (!S.is(labelSchema)(label) || !label.trim() || !S.is(valueSchema)(value) || label.includes(value) || value.includes('[[/apex-private]]')) {
    throw new Error('Use a distinct public label and a non-empty secret.')
  }
  if (secrets.size >= 64) deleteEphemeral(secrets.keys().next().value)
  const id = randomUUID()
  const timer = setTimeout(() => deleteEphemeral(id), ttl)
  timer.unref()
  secrets.set(id, { value, timer, expires: Date.now() + ttl })
  return { id, label: label.trim(), preview: mask }
}

function runOp(args: string[], timeout: number) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile('op', args, { shell: false, windowsHide: true, timeout, killSignal: 'SIGKILL', maxBuffer: 65536 }, (error, stdout) =>
      error ? reject(new Error('1Password unavailable')) : resolve(stdout),
    )
    child.stdin?.end()
  })
}

export async function check1Password() {
  try {
    await runOp(['--version'], 2500)
    return true
  } catch {
    return false
  }
}

export async function resolveOpReference(reference: unknown, label: unknown = '1Password') {
  if (!S.is(referenceSchema)(reference) || !S.is(labelSchema)(label)) {
    return { ok: false as const, error: 'Enter a label and an op://vault/item/field reference.' }
  }
  try {
    const value = await runOp(['read', '--no-newline', reference], 15000)
    const result = storeEphemeral(label, value)
    return { ok: true as const, id: result.id, label: result.label }
  } catch {
    return { ok: false as const, error: 'Could not read this field. Check your reference and 1Password sign-in.' }
  }
}

// Delimit values on the agent wire so replayed user messages (including truncated
// session previews) can be masked even after the in-memory store expires.
export function resolvePlaceholders(text: string, delimit = false) {
  let count = 0
  return text.replace(/\[\[apex-secret:([^\]]+)\]\]/g, (_, id: string) => {
    const entry = secrets.get(id)
    if (!entry || entry.expires <= Date.now() || ++count > 64) throw new Error('Secret unavailable. Remove and reattach it.')
    return delimit ? '[[apex-private]]' + entry.value + '[[/apex-private]]' : entry.value
  })
}

export function redactKnownSecrets(text: string) {
  if (!secrets.size && !text.includes('[[apex-private]]')) return text
  let result = text.replace(/\[\[apex-private\]\][\s\S]*?(?:\[\[\/apex-private\]\]|$)/g, mask)
  for (const { value } of [...secrets.values()].sort((a, b) => b.value.length - a.value.length)) {
    if (!mask.includes(value)) result = result.replaceAll(value, mask)
  }
  return result
}

const REDACT_SKIP_KEYS = new Set(['type', 'role', 'runtimeId', 'id', 'sessionId', 'filePath', 'projectPath'])

function redactValue(payload: unknown, isRoot: boolean): unknown {
  if (typeof payload === 'string') return redactKnownSecrets(payload)
  if (Array.isArray(payload)) return payload.map((item) => redactValue(item, false))
  if (!payload || Object.getPrototypeOf(payload) !== Object.prototype) return payload
  const record = payload as Record<string, unknown>
  const skipRootCommand = isRoot && record.type === 'response'
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [
      key,
      typeof value === 'string' && (REDACT_SKIP_KEYS.has(key) || (skipRootCommand && key === 'command'))
        ? value
        : redactValue(value, false),
    ]),
  )
}

export function redactAgentPayload(payload: unknown): unknown {
  return redactValue(payload, true)
}

const prompt = S.Struct({ type: S.Literals(['prompt', 'steer', 'follow_up', 'attached_prompt']), message: S.String })

export async function dispatchAgentCommand(command: Record<string, unknown>, send: (command: Record<string, unknown>) => Promise<unknown>) {
  try {
    const outgoing = S.is(prompt)(command) && command.message.includes('[[apex-secret:') ? { ...command, message: resolvePlaceholders(command.message, true) } : command
    return redactAgentPayload(await send(outgoing))
  } catch (error) {
    throw new Error(redactKnownSecrets(error instanceof Error ? error.message : 'Agent command failed.'))
  }
}
