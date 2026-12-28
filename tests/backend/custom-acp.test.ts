import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HarnessDiscoveryService } from '../../apps/desktop/electron/main/harness-discovery'
import { isNativeSessionId, nativeEngineForModelKey } from 'apex-core/native-engines'
import { CustomAcpStore } from '../../apps/desktop/electron/main/native-harnesses/custom-acp-store'
import { probe } from '../../apps/desktop/electron/main/native-harnesses/custom-acp-driver'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'

const script = `
const send = data => console.log(JSON.stringify({jsonrpc:'2.0', ...data}))
let pending
const update = update => send({method:'session/update', params:{sessionId:'abc',update}})
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {method, id, params, result} = JSON.parse(line)
  const reply = result => send({id, result})
  if (method === 'initialize') reply({
    protocolVersion: 1, agentInfo: {name:process.env.TEST_AGENT,version:'2.1'},
    agentCapabilities: {loadSession:true}
  })
  if (method === 'session/new' || method === 'session/load') reply({
    sessionId:'abc', configOptions:[{id:'choice', category:'model',currentValue:'one',options:[{value:'one'},{value:'vendor/two'}]}]
  })
  if (method === 'session/set_config_option' && params.configId === 'choice') reply({})
  if (method === 'session/prompt') {
    pending = id
    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:params.prompt[0].text}})
    if (params.prompt[0].text === 'wait') return
    send({method:'session/request_permission',id:77,params:{sessionId:'abc',toolCall:{title:'Read'},options:[{kind:'allow_once',name:'Allow',optionId:'yes'}]}})
  }
  if (method === 'session/cancel') send({id:pending,result:{stopReason:'cancelled'}})
  if (id === 77 && result?.outcome.optionId === 'yes') {
    update({sessionUpdate:'tool_call',toolCallId:'read',title:'Read',status:'pending'})
    update({sessionUpdate:'tool_call_update',toolCallId:'read',status:'completed',rawOutput:'done'})
    send({id:pending,result:{stopReason:'end_turn'}})
  }
})
`
const row = { id: 'my-agent2', name: 'My agent', command: process.execPath, args: ['-e', script], env: { TEST_AGENT: 'Mock', NODE_OPTIONS: '--invalid-option' }, enabled: true }
const dirs: string[] = []
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'custom-acp-'))
  dirs.push(cwd)
  const path = join(cwd, 'providers.json')
  return { cwd, path, store: new CustomAcpStore(path) }
}
afterEach(() => {
  for (const cwd of dirs.splice(0)) rmSync(cwd, { recursive: true, force: true })
})

describe('custom ACP', () => {
  it('rejects reserved and malformed inputs before writing', () => {
    const { store } = fixture()
    for (const id of ['pi', 'codex', 'antigravity', 'claude', 'native', 'a', 'x'.repeat(33), '-bad', 'Bad', 'a/b']) {
      expect(() => store.save({ ...row, id })).toThrow()
    }
    for (const command of ['', ' ', 'x\0', 'cli\ny', 'cli --foo', './repo-tool']) {
      expect(() => store.save({ ...row, command })).toThrow()
    }
    expect(() => store.save({ ...row, env: { 'bad=key': 'value' } })).toThrow()
    expect(store.list()).toEqual([])
  })

  it('discovers enabled providers without launching them and accepts canonical session URLs', async () => {
    const { store } = fixture()
    const discovery = new HarnessDiscoveryService(() => ({ pi: '' }), { customAcp: store, findExecutable: async () => null })
    store.save({ ...row, command: 'no-binary-required' })
    expect((await discovery.refresh()).native.version).toContain('acp-my-agent2')
    store.remove(row.id)
    expect((await discovery.refresh()).native.version ?? '').not.toContain('acp-my-agent2')
    expect(isNativeSessionId('native://acp-my-agent2/path%2Fthread')).toBe(true)
    expect(isNativeSessionId('native://acp-my-agent2/path/thread')).toBe(false)
    expect(nativeEngineForModelKey('acp-pi/model')).toBeUndefined()
  })

  it('atomically replaces private config, validates on read and preserves corrupt data', () => {
    const { store, cwd, path } = fixture()
    store.save(row)
    store.save({ ...row, enabled: false })
    expect(new CustomAcpStore(path).list()).toEqual([{ ...row, enabled: false }])
    expect(readdirSync(cwd)).toEqual(['providers.json'])
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600)
    store.remove(row.id)
    expect(store.list()).toEqual([])
    writeFileSync(path, '[{"id":"broken"}]')
    expect(() => store.save(row)).toThrow(/Cannot read/)
  })

  it('probes a stdio process, filters unsafe environment and reports spawn errors', async () => {
    expect(await probe(row)).toEqual({ ok: true, agentName: 'Mock', agentVersion: '2.1', models: ['one', 'vendor/two'] })
    expect(await probe({ ...row, command: 'missing-acp-test-command' })).toMatchObject({ ok: false, error: expect.any(String) })
  })

  it('routes catalog, streaming, supervised approvals, model changes, abort and resume', async () => {
    const { cwd, path, store } = fixture()
    store.save(row)
    const unavailable = () => { throw new Error('not installed') }
    const options = {
      authorizeCwd: async (dir: string) => dir, sessionStorePath: join(cwd, 'sessions.json'), customAcp: new CustomAcpStore(path),
      resolveClaude: unavailable, resolveCodex: unavailable, resolveAntigravity: unavailable,
    }
    const manager = new NativeHarnessManager(options)
    const events: Record<string, unknown>[] = []
    manager.subscribe(({ event }) => events.push(event))
    const model = 'acp-my-agent2/vendor/two'
    const engine = nativeEngineForModelKey(model)
    expect(engine).toBe('acp-my-agent2')
    try {
      const catalog = () => manager.nativeCatalog(new Set(), new Set())
      expect((await catalog()).models[0]?.key).toBe('acp-my-agent2/default')
      await manager.testCustomAcp(row.id)
      expect((await catalog()).models.map(m => m.key)).toContain(model)
      const runtime = await manager.start({ cwd, engine, model })
      const { runtimeId, sessionFile } = runtime
      expect(manager.owns(runtimeId)).toBe(true)
      expect(sessionFile).toBe('native://acp-my-agent2/abc')
      expect(runtime.model?.id).toBe('vendor/two')
      const send = (type: string, fields = {}) => manager.command(runtimeId, { type, ...fields })
      const turn = send('prompt', { message: 'hello' })
      const dialog = () => events.find(event => event.type === 'extension_ui_request')
      await vi.waitFor(() => expect(dialog()).toBeDefined())
      await send('extension_ui_response', { id: dialog()?.id, value: 'Allow' })
      await turn
      expect(events.map(event => event.type)).toEqual(expect.arrayContaining([
        'turn_start', 'message_update', 'extension_ui_resolved', 'tool_execution_start', 'tool_execution_end', 'turn_end', 'agent_end',
      ]))
      await send('set_model', { modelId: 'one' })
      await send('set_permission_mode', { mode: 'full' })
      expect(manager.list()[0]).toMatchObject({ model: { id: 'one' }, permissionMode: 'full' })
      await send('prompt', { message: 'auto' })
      expect(events.filter(event => event.type === 'extension_ui_request')).toHaveLength(1)
      const pending = send('prompt', { message: 'wait' })
      await send('abort')
      expect(await pending).toMatchObject({ stopReason: 'aborted' })
      await manager.stop(runtimeId)
      expect(manager.list()).toEqual([])
      store.save({ ...row, enabled: false })
      expect((await catalog()).models).toEqual([])
      await expect(manager.start({ cwd, engine })).rejects.toThrow(/disabled/)
      store.save(row)
    } finally {
      await manager.dispose()
    }
    const reopened = new NativeHarnessManager(options)
    try {
      const threadFile = 'native://acp-my-agent2/abc'
      expect(await reopened.readSession(threadFile)).not.toHaveLength(0)
      expect(await reopened.start({ cwd, engine, threadFile })).toMatchObject({ sessionFile: threadFile })
    } finally {
      await reopened.dispose()
    }
  })
})
