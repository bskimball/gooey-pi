import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  check1Password,
  clearEphemeralSecrets,
  deleteEphemeral,
  dispatchAgentCommand,
  redactAgentPayload,
  redactKnownSecrets,
  resolveOpReference,
  resolvePlaceholders,
  storeEphemeral,
} from '../../apps/desktop/electron/main/secrets'

const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile }))

const token = (id: string) => `[[apex-secret:${id}]]`

afterEach(() => {
  clearEphemeralSecrets()
  vi.useRealTimers()
  execFile.mockReset()
})

describe('ephemeral secrets', () => {
  it('returns opaque metadata and resolves literal values only until deletion', () => {
    const item = storeEphemeral('label', '$&private')
    expect(item).toEqual({ id: expect.any(String), label: 'label', preview: '••••••••' })
    expect(resolvePlaceholders('send ' + token(item.id))).toBe('send $&private')
    expect(redactKnownSecrets('failed $&private $&private')).toBe('failed •••••••• ••••••••')
    expect(deleteEphemeral(item.id)).toBe(true)
    expect(() => resolvePlaceholders(token(item.id))).toThrow()
    expect(() => storeEphemeral('same', 'same')).toThrow()
  })

  it('evicts the oldest of 65 entries and expires remaining entries after 30 minutes', () => {
    vi.useFakeTimers()
    const ids = Array.from({ length: 65 }, (_, i) => storeEphemeral('key', 'secret-' + i).id)
    expect(() => resolvePlaceholders(token(ids[0]))).toThrow()
    expect(resolvePlaceholders(token(ids[1]))).toBe('secret-1')
    vi.advanceTimersByTime(1800000)
    expect(() => resolvePlaceholders(token(ids[64]))).toThrow()
  })

  it('rejects malformed references before invoking op', async () => {
    for (const ref of ['op://a/b', 'op://a//b', 'op://a/b/c/d', 'op://a/b/c d', 'op://a/b/c\n', 'https://a/b/c']) {
      expect((await resolveOpReference(ref)).ok).toBe(false)
    }
    expect(execFile).not.toHaveBeenCalled()
  })

  it('uses bounded non-shell commands and hides stdout and errors', async () => {
    execFile.mockImplementation((_cmd, _args, _opts, done) => {
      done(null, 'from-vault')
      return {}
    })
    expect(await check1Password()).toBe(true)
    const ref = 'op://vault/item/field'
    const result = await resolveOpReference(ref)
    expect(execFile).toHaveBeenLastCalledWith('op', ['read', '--no-newline', ref], expect.objectContaining({ shell: false, timeout: 15000 }), expect.any(Function))
    expect(JSON.stringify(result)).not.toContain('from-vault')
    expect(result.ok && resolvePlaceholders(token(result.id))).toBe('from-vault')
    execFile.mockImplementation(() => {
      throw new Error('from-vault')
    })
    expect(await check1Password()).toBe(false)
    expect(JSON.stringify(await resolveOpReference(ref))).not.toContain('from-vault')
  })

  it.each(['prompt', 'steer', 'follow_up', 'attached_prompt'])('masks %s echoes and errors, including replay after quit', async (type) => {
    const command = { type, message: token(storeEphemeral('key', 'hidden').id) }
    await expect(
      dispatchAgentCommand(command, async () => {
        throw new Error('failed hidden')
      }),
    ).rejects.toThrow('failed ••••••••')
    const response = await dispatchAgentCommand(command, async (outgoing) => {
      expect(outgoing.message).toContain('hidden')
      clearEphemeralSecrets()
      return { data: [{ text: outgoing.message }] }
    })
    expect(response).toEqual({ data: [{ text: '••••••••' }] })
    expect(command.message).not.toContain('hidden')
  })

  it('redacts secrets inside nested tool args.command while preserving root response command names', () => {
    storeEphemeral('token', 'super-secret-token')
    const toolEvent = redactAgentPayload({
      type: 'tool_execution_start',
      toolName: 'bash',
      args: { command: 'curl -H "Authorization: Bearer super-secret-token" https://example.com' },
    }) as { args: { command: string } }
    expect(toolEvent.args.command).toBe('curl -H "Authorization: Bearer ••••••••" https://example.com')

    const rpcResponse = redactAgentPayload({
      type: 'response',
      command: 'prompt',
      data: { title: 'Use [[apex-private]]super-secret-token[[/apex-private]]', preview: 'super-secret-token' },
    }) as { command: string; data: { title: string; preview: string } }
    expect(rpcResponse.command).toBe('prompt')
    expect(rpcResponse.data.title).toBe('Use ••••••••')
    expect(rpcResponse.data.preview).toBe('••••••••')
  })
})
