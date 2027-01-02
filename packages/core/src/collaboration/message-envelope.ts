import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { LEGACY_DESKTOP_ID, LEGACY_MESSAGE_PREFIX } from '../legacy-desktop'
import type { StoredHarnessId } from '../pi-harness'
import { isRecord } from '../validation'

const BEGIN = '===== BEGIN APEX AGENT MESSAGE ====='
const END = '===== END APEX AGENT MESSAGE ====='
const LEGACY_BEGIN = BEGIN.replace('APEX', LEGACY_MESSAGE_PREFIX)
const LEGACY_END = END.replace('APEX', LEGACY_MESSAGE_PREFIX)
const LEGACY_SEND = `${LEGACY_DESKTOP_ID}_session_send` as const
const LEGACY_HANDOFF = `${LEGACY_DESKTOP_ID}_handoff_update` as const
const HISTORICAL_HARNESSES = new Set<StoredHarnessId>(['pi', 'prime', 'omp'])
const KEY_BYTES = 32
let signingKey: Buffer | undefined

export interface ApexAgentMessage {
  fromSessionId: string
  /** Legacy display metadata is parsed for saved v1 messages, never emitted in new model-facing envelopes. */
  fromTitle?: string
  fromHarness?: StoredHarnessId
  handoffId?: string
  isHandoffReply?: boolean
  text: string
}

interface SignedMetadataV1 {
  version: 1
  from_session_id: string
  from_title: string
  from_harness: StoredHarnessId
  reply_with?: 'session_send'
  nonce: string
  sent_at: string
}

interface SignedMetadataV2 {
  version: 2
  from_session_id: string
  reply_with: 'session_send'
  nonce: string
  sent_at: string
}

interface SignedMetadataV3 {
  version: 3
  from_session_id: string
  reply_with: 'apex_session_send' | typeof LEGACY_SEND
  nonce: string
  sent_at: string
}

interface SignedHandoff {
  version: 4
  from_session_id: string
  handoff_id: string
  reply_with: 'apex_handoff_update' | typeof LEGACY_HANDOFF | 'none'
  nonce: string
  sent_at: string
}

type SignedMetadata = SignedMetadataV1 | SignedMetadataV2 | SignedMetadataV3 | SignedHandoff

function signature(metadata: SignedMetadata, text: string): Buffer {
  if (!signingKey) throw new Error('Apex agent-message signing is not initialized')
  return createHmac('sha256', signingKey).update(JSON.stringify(metadata)).update('\0').update(text).digest()
}

/** Loads the app-local signing key, creating it with owner-only permissions on first use. */
export function loadOrCreateApexAgentMessageKey(path: string): Buffer {
  const readExisting = (): Buffer => {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size !== KEY_BYTES) throw new Error('The Apex agent-message signing key is invalid')
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) chmodSync(path, 0o600)
    const existing = readFileSync(path)
    if (existing.length !== KEY_BYTES) throw new Error('The Apex agent-message signing key is invalid')
    return existing
  }
  try {
    return readExisting()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const created = randomBytes(KEY_BYTES)
  try {
    writeFileSync(path, created, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return readExisting()
  }
  return created
}

export function configureApexAgentMessageSigning(key: Uint8Array): void {
  if (key.byteLength !== KEY_BYTES) throw new Error('The Apex agent-message signing key must be 32 bytes')
  signingKey = Buffer.from(key)
}

export function encodeApexAgentMessage(message: Pick<ApexAgentMessage, 'fromSessionId' | 'text'>, handoff?: { id: string; returning: boolean }): string {
  const unsigned: SignedMetadataV3 | SignedHandoff = handoff ? {
    version: 4,
    from_session_id: message.fromSessionId,
    handoff_id: handoff.id,
    reply_with: handoff.returning ? 'none' : 'apex_handoff_update',
    nonce: randomUUID(),
    sent_at: new Date().toISOString(),
  } : {
    version: 3,
    from_session_id: message.fromSessionId,
    reply_with: 'apex_session_send',
    nonce: randomUUID(),
    sent_at: new Date().toISOString(),
  }
  const metadata = JSON.stringify({ ...unsigned, signature: signature(unsigned, message.text).toString('base64url') })
  return `${BEGIN}\n${metadata}\n${END}\n\n${message.text}`
}

/** Recognizes only the exact app-owned envelope shape at the start of a user record. */
export function parseApexAgentMessage(value: string, options?: { directReplyOnly: boolean }): ApexAgentMessage | undefined {
  const legacy = value.startsWith(LEGACY_BEGIN + '\n')
  const begin = legacy ? LEGACY_BEGIN : BEGIN
  const end = legacy ? LEGACY_END : END
  if (!legacy && !value.startsWith(BEGIN + '\n')) return undefined
  const metadataEnd = value.indexOf(`\n${end}\n`, begin.length + 1)
  if (metadataEnd < 0) return undefined
  let metadata: unknown
  try {
    metadata = JSON.parse(value.slice(begin.length + 1, metadataEnd))
  } catch {
    return undefined
  }
  if (!isRecord(metadata) || (metadata.version !== 1 && metadata.version !== 2 && metadata.version !== 3 && metadata.version !== 4)) return undefined
  if (options?.directReplyOnly && metadata.version !== 3) return undefined
  const fromSessionId = metadata.from_session_id
  const replyWith = metadata.reply_with
  const nonce = metadata.nonce
  const sentAt = metadata.sent_at
  const encodedSignature = metadata.signature
  if (typeof fromSessionId !== 'string' || fromSessionId.length < 1 || fromSessionId.length > 128) return undefined
  if (metadata.version === 2 && replyWith !== 'session_send') return undefined
  if (metadata.version === 1 && replyWith !== undefined && replyWith !== 'session_send') return undefined
  if (typeof nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) return undefined
  if (typeof sentAt !== 'string' || sentAt.length > 64 || !Number.isFinite(Date.parse(sentAt))) return undefined
  if (typeof encodedSignature !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(encodedSignature)) return undefined
  const text = value.slice(metadataEnd + end.length + 2).replace(/^\n/, '')
  if (!text) return undefined
  if (!signingKey) return undefined
  let fromTitle: string | undefined
  let fromHarness: StoredHarnessId | undefined
  let handoffId: string | undefined
  let isHandoffReply: boolean | undefined
  let unsigned: SignedMetadata
  if (metadata.version === 1) {
    if (typeof metadata.from_title !== 'string' || metadata.from_title.length < 1 || metadata.from_title.length > 200) return undefined
    if (typeof metadata.from_harness !== 'string' || !HISTORICAL_HARNESSES.has(metadata.from_harness as StoredHarnessId)) return undefined
    fromTitle = metadata.from_title
    fromHarness = metadata.from_harness as StoredHarnessId
    unsigned = {
      version: 1,
      from_session_id: fromSessionId,
      from_title: fromTitle,
      from_harness: fromHarness,
      ...(replyWith === 'session_send' ? { reply_with: replyWith } : {}),
      nonce,
      sent_at: sentAt,
    }
  } else if (metadata.version === 4) {
    if (replyWith !== (legacy ? LEGACY_HANDOFF : 'apex_handoff_update') && replyWith !== 'none') return undefined
    if (typeof metadata.handoff_id !== 'string' || !metadata.handoff_id || metadata.handoff_id.length > 128) return undefined
    handoffId = metadata.handoff_id
    isHandoffReply = replyWith === 'none'
    unsigned = { version: 4, from_session_id: fromSessionId, handoff_id: metadata.handoff_id, reply_with: replyWith, nonce, sent_at: sentAt }
  } else if (metadata.version === 2) {
    unsigned = { version: 2, from_session_id: fromSessionId, reply_with: 'session_send', nonce, sent_at: sentAt }
  } else {
    const send = legacy ? LEGACY_SEND : 'apex_session_send'
    if (replyWith !== send) return undefined
    unsigned = { version: 3, from_session_id: fromSessionId, reply_with: send, nonce, sent_at: sentAt }
  }
  const actual = Buffer.from(encodedSignature, 'base64url')
  const expected = signature(unsigned, text)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined
  return {
    fromSessionId,
    ...(fromTitle ? { fromTitle } : {}),
    ...(fromHarness ? { fromHarness } : {}),
    ...(handoffId ? { handoffId } : {}),
    ...(isHandoffReply !== undefined ? { isHandoffReply } : {}),
    text,
  }
}
