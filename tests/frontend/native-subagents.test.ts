import { describe, expect, it } from 'vitest'
import { createSessionSummarySelector, extractPiSessionWidgets } from '../../apps/desktop/src/components/inspector/session-summary'
import { extractPiSpecialistSessions } from '../../apps/desktop/src/components/inspector/SpecialistsPanel'
import { createReadinessSelector } from '../../apps/desktop/src/components/inspector/readiness'
import { editDiffLines, isEditTool } from '../../apps/desktop/src/components/transcript/edit-diff'
import { isSubagentTool, pairSubagentCalls } from '../../apps/desktop/src/components/transcript/subagent-lane'
import { toolPreview } from '../../apps/desktop/src/components/transcript/timeline'
import { replayApexEvents } from '../../apps/desktop/src/lib/events/reduce'
import { normalizeNativeToolName } from '../../packages/core/src/specialists/records'
import type { MessagePart, TranscriptMessage } from '../../apps/desktop/src/types/api'

const message = (id: string, parts: MessagePart[]): TranscriptMessage => ({ id, role: 'assistant', parts })

describe('normalizeNativeToolName', () => {
  it('strips MCP server prefixes while preserving bare tool names', () => {
    expect(normalizeNativeToolName('apex_delegate_task')).toBe('apex_delegate_task')
    expect(normalizeNativeToolName('mcp__apex__apex_delegate_task')).toBe('apex_delegate_task')
    expect(normalizeNativeToolName('mcp_apex_apex_delegate_task')).toBe('apex_delegate_task')
    expect(normalizeNativeToolName('apex__apex_delegate_task')).toBe('apex_delegate_task')
    expect(normalizeNativeToolName('apex/apex_delegate_task')).toBe('apex_delegate_task')
    expect(normalizeNativeToolName('apex:apex_delegate_task')).toBe('apex_delegate_task')
    expect(normalizeNativeToolName('mcp__apex__apex_task_wait')).toBe('apex_task_wait')
    expect(normalizeNativeToolName('collab_agent')).toBe('collab_agent')
    expect(normalizeNativeToolName('antigravity_subagent')).toBe('antigravity_subagent')
  })
})

describe('Native-mode sub-agent tracking in session summary & specialist panel', () => {
  it('extracts sync apex_delegate_task for both bare and mcp__apex__ prefixed tool names', () => {
    const messages: TranscriptMessage[] = [
      message('m1', [
        {
          type: 'toolCall',
          id: 'call-sync-1',
          name: 'apex_delegate_task',
          args: {
            task: 'Audit the IPC bridge for race conditions',
            model: 'antigravity/gemini-4-neon',
            wait: true,
          },
        },
        {
          type: 'toolResult',
          name: 'apex_delegate_task',
          text: JSON.stringify({
            taskId: 'ntask-1',
            status: 'done',
            engine: 'antigravity',
            model: 'antigravity/gemini-4-neon',
            report: 'No race conditions found in IPC handlers.',
          }),
        },
        {
          type: 'toolCall',
          id: 'call-sync-2',
          name: 'mcp__apex__apex_delegate_task',
          args: {
            task: 'Write unit tests for native delegation',
            model: 'codex/gpt-6.3-astra',
            role: 'machinist',
            wait: true,
          },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({
            taskId: 'ntask-2',
            status: 'completed',
            engine: 'codex',
            model: 'codex/gpt-6.3-astra',
            role: 'machinist',
            report: 'Added 4 unit tests.',
          }),
        },
      ]),
    ]

    const widgets = extractPiSessionWidgets(messages).specialists
    const sessions = extractPiSpecialistSessions(messages)

    expect(widgets).toHaveLength(2)
    expect(widgets[0]).toMatchObject({
      id: 'call-sync-1',
      taskId: 'ntask-1',
      agent: 'Agent · Neon',
      model: 'antigravity/gemini-4-neon',
      mission: 'Audit the IPC bridge for race conditions',
      status: 'done',
    })
    expect(widgets[1]).toMatchObject({
      id: 'call-sync-2',
      taskId: 'ntask-2',
      agent: 'Machinist',
      model: 'codex/gpt-6.3-astra',
      mission: 'Write unit tests for native delegation',
      status: 'done',
    })

    expect(sessions[0]).toMatchObject({
      id: 'call-sync-1',
      finalReport: 'No race conditions found in IPC handlers.',
    })
    expect(sessions[0]!.messages).toHaveLength(2)
    expect(sessions[0]!.messages[1]).toMatchObject({
      role: 'assistant',
      streaming: false,
      parts: [{ type: 'text', text: 'No race conditions found in IPC handlers.' }],
    })
  })

  it('tracks async parallel apex_delegate_task through running -> batch apex_task_wait -> apex_task_cancel', () => {
    const startParts: MessagePart[] = [
      {
        type: 'toolCall',
        id: 'async-1',
        name: 'mcp__apex__apex_delegate_task',
        args: {
          task: 'Review CSS tokens in packages/ui',
          model: 'antigravity/gemini-4-neon',
          wait: false,
        },
      },
      {
        type: 'toolResult',
        name: 'mcp__apex__apex_delegate_task',
        text: JSON.stringify({
          taskId: 'ntask-a',
          status: 'running',
          engine: 'antigravity',
          model: 'antigravity/gemini-4-neon',
        }),
      },
      {
        type: 'toolCall',
        id: 'async-2',
        name: 'apex/apex_delegate_task',
        args: {
          task: 'Benchmark session replay performance',
          provider: 'codex',
          wait: false,
        },
      },
      {
        type: 'toolResult',
        name: 'apex/apex_delegate_task',
        text: JSON.stringify({
          taskId: 'ntask-b',
          status: 'running',
          engine: 'codex',
          model: 'codex/gpt-6.3-astra',
        }),
      },
    ]

    const whileRunning = extractPiSpecialistSessions([message('m1', startParts)])
    expect(whileRunning).toHaveLength(2)
    expect(whileRunning.map((s) => ({ taskId: s.taskId, agent: s.agent, status: s.status }))).toEqual([
      { taskId: 'ntask-a', agent: 'Agent · Neon', status: 'running' },
      { taskId: 'ntask-b', agent: 'Agent · Astra', status: 'running' },
    ])
    expect(whileRunning[0]!.finalReport).toBeUndefined()
    expect(whileRunning[0]!.messages[1]?.streaming).toBe(true)

    const afterBatchWait = extractPiSpecialistSessions([
      message('m1', startParts),
      message('m2', [
        {
          type: 'toolCall',
          id: 'wait-1',
          name: 'mcp__apex__apex_task_wait',
          args: { taskIds: ['ntask-a', 'ntask-b'] },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_task_wait',
          text: JSON.stringify({
            settled: [
              {
                taskId: 'ntask-a',
                status: 'done',
                report: 'All StyleX tokens align with Astryx theme.',
              },
            ],
            stillRunning: ['ntask-b'],
          }),
        },
      ]),
    ])

    expect(afterBatchWait).toHaveLength(2)
    expect(afterBatchWait[0]).toMatchObject({
      taskId: 'ntask-a',
      status: 'done',
      finalReport: 'All StyleX tokens align with Astryx theme.',
    })
    expect(afterBatchWait[0]!.messages[1]).toMatchObject({
      streaming: false,
      parts: [{ type: 'text', text: 'All StyleX tokens align with Astryx theme.' }],
    })
    expect(afterBatchWait[1]).toMatchObject({
      taskId: 'ntask-b',
      status: 'running',
    })

    const afterCancel = extractPiSpecialistSessions([
      message('m1', startParts),
      message('m2', [
        {
          type: 'toolCall',
          id: 'wait-1',
          name: 'mcp__apex__apex_task_wait',
          args: { taskIds: ['ntask-a', 'ntask-b'] },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_task_wait',
          text: JSON.stringify({
            settled: [{ taskId: 'ntask-a', status: 'done', report: 'All StyleX tokens align with Astryx theme.' }],
            stillRunning: ['ntask-b'],
          }),
        },
        {
          type: 'toolCall',
          id: 'cancel-1',
          name: 'mcp__apex__apex_task_cancel',
          args: { taskId: 'ntask-b' },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_task_cancel',
          text: JSON.stringify({ taskId: 'ntask-b', status: 'cancelled' }),
        },
      ]),
    ])

    expect(afterCancel[1]).toMatchObject({
      taskId: 'ntask-b',
      status: 'closed',
    })
    expect(afterCancel[1]!.messages.some((m) => m.streaming)).toBe(false)
  })

  it('extracts Codex native collab_agent / spawn_agent sub-agents from running to done', () => {
    const runningMessages = [
      message('m1', [
        {
          type: 'toolCall',
          id: 'codex-sub-1',
          name: 'collab_agent',
          args: {
            role: 'reviewer',
            prompt: 'Check error handling in native-records.ts',
            model: 'gpt-6.3-astra',
          },
        },
      ]),
    ]

    const running = extractPiSpecialistSessions(runningMessages)
    expect(running).toHaveLength(1)
    expect(running[0]).toMatchObject({
      id: 'codex-sub-1',
      agent: 'Reviewer',
      model: 'gpt-6.3-astra',
      mission: 'Check error handling in native-records.ts',
      status: 'running',
    })
    expect(running[0]!.messages[1]?.streaming).toBe(true)

    const doneMessages = [
      message('m1', [
        ...runningMessages[0]!.parts,
        {
          type: 'toolResult',
          name: 'collab_agent',
          text: 'Error handling looks solid.',
        },
        {
          type: 'toolCall',
          id: 'codex-sub-2',
          name: 'spawn_agent',
          args: {
            nickname: 'Scout-2',
            task: 'Find all callers of parseSpecialistRecords',
          },
        },
        {
          type: 'toolResult',
          name: 'spawn_agent',
          text: 'Found 2 callers.',
        },
      ]),
    ]

    const done = extractPiSpecialistSessions(doneMessages)
    expect(done).toHaveLength(2)
    expect(done[0]).toMatchObject({
      id: 'codex-sub-1',
      status: 'done',
      finalReport: 'Error handling looks solid.',
    })
    expect(done[1]).toMatchObject({
      id: 'codex-sub-2',
      agent: 'Scout-2',
      mission: 'Find all callers of parseSpecialistRecords',
      status: 'done',
      finalReport: 'Found 2 callers.',
    })
  })

  it('extracts Antigravity native antigravity_subagent / start_subagent from running to done', () => {
    const runningMessages = [
      message('m1', [
        {
          type: 'toolCall',
          id: 'agy-sub-1',
          name: 'antigravity_subagent',
          args: {
            title: 'Explore architecture',
            subagent_type: 'explore',
            task: 'Map native harness files and event flow',
          },
        },
      ]),
    ]

    const running = extractPiSpecialistSessions(runningMessages)
    expect(running).toHaveLength(1)
    expect(running[0]).toMatchObject({
      id: 'agy-sub-1',
      agent: 'Explore',
      mission: 'Map native harness files and event flow',
      status: 'running',
    })
    expect(running[0]!.messages[1]?.streaming).toBe(true)

    const doneMessages = [
      message('m1', [
        ...runningMessages[0]!.parts,
        {
          type: 'toolResult',
          name: 'antigravity_subagent',
          text: 'Mapped 4 native harness files.',
        },
      ]),
    ]

    const done = extractPiSpecialistSessions(doneMessages)
    expect(done).toHaveLength(1)
    expect(done[0]).toMatchObject({
      id: 'agy-sub-1',
      agent: 'Explore',
      status: 'done',
      finalReport: 'Mapped 4 native harness files.',
    })
    expect(done[0]!.messages[1]).toMatchObject({
      role: 'assistant',
      streaming: false,
      parts: [{ type: 'text', text: 'Mapped 4 native harness files.' }],
    })
    expect(extractPiSessionWidgets(doneMessages).specialists[0]).toMatchObject({
      id: 'agy-sub-1',
      agent: 'Explore',
      status: 'done',
    })
  })

  it('surfaces delegated and native sub-agents through createSessionSummarySelector for the Overview Agents section', () => {
    const selectSummary = createSessionSummarySelector()
    const messages: TranscriptMessage[] = [
      message('m-overview', [
        {
          type: 'toolCall',
          id: 'call-neon-1',
          name: 'mcp__apex__apex_delegate_task',
          args: { model: 'antigravity/gemini-4-neon', role: 'Neon', task: 'Review the diff', wait: false },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-neon-1',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({ taskId: 'ntask_9', status: 'running', model: 'antigravity/gemini-4-neon' }),
        },
      ]),
    ]
    const summary = selectSummary(messages)
    expect(summary.specialists).toHaveLength(1)
    expect(summary.specialists[0]).toMatchObject({
      agent: 'Agent · Neon',
      model: 'antigravity/gemini-4-neon',
      status: 'running',
    })
  })

  it('attaches childThreadFile as sessionFile so Agents tab can stream live child transcripts', () => {
    const messages: TranscriptMessage[] = [
      message('m-child-file', [
        {
          type: 'toolCall',
          id: 'call-terra-1',
          name: 'mcp__apex__apex_delegate_task',
          args: { model: 'codex/gpt-6.1-terra', role: 'Terra', task: 'Run targeted audit', wait: false, thinking: 'high' },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-terra-1',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({
            taskId: 'ntask_10',
            status: 'running',
            model: 'codex/gpt-6.1-terra',
            childThreadFile: 'native://codex/thread-terra-1',
            cwd: '/repo',
          }),
        },
      ]),
    ]
    const sessions = extractPiSpecialistSessions(messages)
    expect(sessions[0]).toMatchObject({
      taskId: 'ntask_10',
      sessionFile: 'native://codex/thread-terra-1',
      thinking: 'high',
      cwd: '/repo',
    })
  })

  it('recognizes native sub-agent tools in SubagentLane and folds apex_task_wait into its launch lane', () => {
    expect(isSubagentTool('apex_delegate_task')).toBe(true)
    expect(isSubagentTool('mcp__apex__apex_delegate_task')).toBe(true)
    expect(isSubagentTool('collab_agent')).toBe(true)
    expect(isSubagentTool('antigravity_subagent')).toBe(true)

    const startCall: MessagePart = {
      type: 'toolCall',
      id: 'c-start',
      name: 'mcp__apex__apex_delegate_task',
      args: { model: 'antigravity/gemini-4-neon', task: 'Audit CSS', wait: false },
    }
    const startResult: MessagePart = {
      type: 'toolResult',
      name: 'mcp__apex__apex_delegate_task',
      text: JSON.stringify({ taskId: 'ntask_42', status: 'running' }),
    }
    const waitCall: MessagePart = {
      type: 'toolCall',
      id: 'c-wait',
      name: 'mcp__apex__apex_task_wait',
      args: { taskId: 'ntask_42' },
    }
    const waitResult: MessagePart = {
      type: 'toolResult',
      name: 'mcp__apex__apex_task_wait',
      text: JSON.stringify({ taskId: 'ntask_42', status: 'done', report: 'All clean' }),
    }
    const paired = pairSubagentCalls([startCall, startResult, waitCall, waitResult])
    expect(paired.absorbed.has(waitCall)).toBe(true)
    expect(paired.absorbed.has(waitResult)).toBe(true)
    expect(paired.followUps.get(startCall)).toHaveLength(1)
  })

  it('detects Codex exec_command and Antigravity run_command verification runs in Overview Readiness', () => {
    const selectReadiness = createReadinessSelector()
    const messages: TranscriptMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Verify the build' }] },
      message('a1', [
        { type: 'toolCall', id: 'fc-1', name: 'file_change', args: { path: 'src/index.ts' } },
        { type: 'toolResult', name: 'file_change', text: 'updated' },
        { type: 'toolCall', id: 'sh-1', name: 'exec_command', args: { cmd: 'npm run typecheck && npm test' } },
        { type: 'toolResult', name: 'exec_command', text: 'ok' },
        { type: 'toolCall', id: 'sh-2', name: 'run_command', args: { CommandLine: 'npm run check' } },
        { type: 'toolResult', name: 'run_command', text: 'ok' },
      ]),
    ]
    const readiness = selectReadiness(messages)
    expect(readiness.checks.map((c) => [c.kind, c.outcome, c.changesSince])).toEqual([
      ['test', 'passed', 0],
      ['lint', 'passed', 0],
      ['typecheck', 'passed', 0],
    ])
  })

  it('recognizes Codex commandExecution, fileChange, and prefixed native delegation tools in Readiness', () => {
    const selectReadiness = createReadinessSelector()
    const messages: TranscriptMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Run checks and review' }] },
      message('a1', [
        { type: 'toolCall', id: 'fc-1', name: 'fileChange', args: { changes: [{ path: 'src/a.ts', diff: '+1' }] } },
        { type: 'toolResult', name: 'fileChange', text: 'ok' },
        { type: 'toolCall', id: 'sh-1', name: 'commandExecution', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'commandExecution', text: 'ok' },
        {
          type: 'toolCall',
          id: 'rev-1',
          name: 'mcp__apex__apex_delegate_task',
          args: { role: 'oracle', task: 'Review diff', wait: true },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({ taskId: 'ntask_1', status: 'done', report: 'Verdict: PASS' }),
        },
      ]),
    ]
    const readiness = selectReadiness(messages)
    expect(readiness.lastEditIndex).toBe(0)
    expect(readiness.checks).toEqual([{ kind: 'test', outcome: 'passed', changesSince: 0 }])
    expect(readiness.reviews).toEqual([{ agent: 'oracle', verdict: 'PASS', changesSince: 0 }])
  })

  it('capitalizes lowercase oracle roles and tracks task-specific review roles in Readiness', () => {
    const selectReadiness = createReadinessSelector()
    const legacyOracle = [
      message('m-legacy', [
        {
          type: 'toolCall',
          id: 'rev-legacy',
          name: 'apex_delegate_task',
          args: { role: 'oracle', task: 'Review diff', wait: true },
        },
        {
          type: 'toolResult',
          name: 'apex_delegate_task',
          text: JSON.stringify({ taskId: 'ntask_legacy', status: 'done', role: 'oracle', report: 'Verdict: PASS' }),
        },
      ]),
    ]
    expect(extractPiSessionWidgets(legacyOracle).specialists[0]?.agent).toBe('Oracle')

    const taskSpecific: TranscriptMessage[] = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Review auth diff' }] },
      message('a1', [
        {
          type: 'toolCall',
          id: 'rev-auth',
          name: 'mcp__apex__apex_delegate_task',
          args: { role: 'Auth Diff Review', task: 'Review auth changes', wait: false },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({ taskId: 'ntask_auth123', status: 'running', role: 'Auth Diff Review' }),
        },
        {
          type: 'toolCall',
          id: 'wait-auth',
          name: 'mcp__apex__apex_task_wait',
          args: { taskIds: ['ntask_auth123'] },
        },
        {
          type: 'toolResult',
          name: 'mcp__apex__apex_task_wait',
          text: JSON.stringify({ settled: [{ taskId: 'ntask_auth123', status: 'done', report: 'Verdict: ADVISORY' }] }),
        },
      ]),
    ]
    expect(extractPiSessionWidgets(taskSpecific).specialists[0]?.agent).toBe('Auth Diff Review')
    expect(selectReadiness(taskSpecific).reviews).toEqual([
      { agent: 'oracle', label: 'Auth Diff Review', verdict: 'ADVISORY', changesSince: 0 },
    ])
  })

  it('extracts inline edit diffs and readable previews for Codex fileChange and Antigravity file edits', () => {
    expect(isEditTool('fileChange')).toBe(true)
    expect(isEditTool('replace_file_content')).toBe(true)

    const codexCall: Extract<MessagePart, { type: 'toolCall' }> = {
      type: 'toolCall',
      id: 'fc-diff',
      name: 'fileChange',
      args: {
        changes: [
          { path: 'src/foo.ts', kind: 'update', diff: '@@ -1,2 +1,2 @@\n-const a = 1\n+const a = 2\n' },
          { path: 'src/bar.ts', kind: 'create', content: 'export const b = 3\n' },
        ],
      },
    }
    expect(toolPreview(codexCall)).toBe('src/foo.ts, src/bar.ts')
    const codexDiff = editDiffLines(codexCall)
    expect(codexDiff.some((l) => l.kind === 'remove' && l.text === 'const a = 1')).toBe(true)
    expect(codexDiff.some((l) => l.kind === 'add' && l.text === 'const a = 2')).toBe(true)
    expect(codexDiff.some((l) => l.kind === 'add' && l.text === 'export const b = 3')).toBe(true)

    const agyCall: Extract<MessagePart, { type: 'toolCall' }> = {
      type: 'toolCall',
      id: 'agy-edit',
      name: 'replace_file_content',
      args: {
        TargetFile: 'src/baz.ts',
        TargetContent: 'oldLine()',
        ReplacementContent: 'newLine()',
      },
    }
    expect(toolPreview(agyCall)).toBe('src/baz.ts')
    const agyDiff = editDiffLines(agyCall)
    expect(agyDiff).toEqual([
      { kind: 'remove', text: 'oldLine()' },
      { kind: 'add', text: 'newLine()' },
    ])
  })

  it('pairs parallel apex_task_wait({ taskIds }) with all matched start lanes and absorbs the wait call', () => {
    const startA: MessagePart = {
      type: 'toolCall',
      id: 'c-a',
      name: 'mcp__apex__apex_delegate_task',
      args: { task: 'Task A', wait: false },
    }
    const resA: MessagePart = {
      type: 'toolResult',
      name: 'mcp__apex__apex_delegate_task',
      text: JSON.stringify({ taskId: 'ntask_1', status: 'running' }),
    }
    const startB: MessagePart = {
      type: 'toolCall',
      id: 'c-b',
      name: 'apex/apex_delegate_task',
      args: { task: 'Task B', wait: false },
    }
    const resB: MessagePart = {
      type: 'toolResult',
      name: 'apex/apex_delegate_task',
      text: JSON.stringify({ taskId: 'ntask_2', status: 'running' }),
    }
    const waitCall: MessagePart = {
      type: 'toolCall',
      id: 'c-wait-both',
      name: 'mcp__apex__apex_task_wait',
      args: { taskIds: ['ntask_1', 'ntask_2'] },
    }
    const waitRes: MessagePart = {
      type: 'toolResult',
      name: 'mcp__apex__apex_task_wait',
      text: JSON.stringify({
        settled: [{ taskId: 'ntask_1', status: 'done', report: 'Done A' }],
        stillRunning: ['ntask_2'],
      }),
    }
    const paired = pairSubagentCalls([startA, resA, startB, resB, waitCall, waitRes])
    expect(paired.absorbed.has(waitCall)).toBe(true)
    expect(paired.absorbed.has(waitRes)).toBe(true)
    expect(paired.followUps.get(startA)).toHaveLength(1)
    expect(paired.followUps.get(startB)).toHaveLength(1)
  })

  it('attaches late tool_execution_end to the original apex_delegate_task call after a user steer instead of creating a phantom Agent entry', () => {
    const transcript = replayApexEvents([], [
      {
        type: 'tool_execution_start',
        toolCallId: 'call-builder-1',
        toolName: 'mcp__apex__apex_delegate_task',
        args: { model: 'codex/gpt-6.3-astra', role: 'Builder', task: 'Fix the sidebar' },
      },
      {
        type: 'desktop_steer_queued',
        prompt: { id: 'steer-1', text: 'Also check the top of the sidebar', timestamp: 1000 },
      },
      {
        type: 'tool_execution_end',
        toolCallId: 'call-builder-1',
        toolName: 'mcp__apex__apex_delegate_task',
        isError: false,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ taskId: 'ntask_1', status: 'cancelled', role: 'Builder' }) }],
        },
      },
    ])

    const specialists = extractPiSpecialistSessions(transcript)
    expect(specialists).toHaveLength(1)
    expect(specialists[0]).toMatchObject({
      agent: 'Builder',
      taskId: 'ntask_1',
      status: 'error',
    })
  })

  it('recovers completed sub-agent status and verdict from legacy storage-truncated apex_task_wait JSON', () => {
    const rawWaitJson = JSON.stringify({
      settled: [
        {
          taskId: 'ntask_8ab4782c-089',
          status: 'completed',
          engine: 'codex-app-server',
          model: 'codex/gpt-6.3-astra',
          thinking: 'high',
          role: 'Harness Reliability Audit',
          childThreadFile: 'native://codex/01a2b05d-414c-7d10-b9c7-71b189e0ee01',
          report: `Verdict: PASS\n\n${'a'.repeat(25_000)}\n\\escaped tail ${'b'.repeat(9_000)}`,
        },
      ],
      stillRunning: ['ntask_c36f43d0-df4'],
    })
    // Simulate legacy raw truncation splicing unescaped newlines directly into the JSON string
    // (including a dangling backslash right before the truncation boundary).
    const splitAt = rawWaitJson.indexOf('\\\\escaped') + 1
    const legacyCorrupted = `${rawWaitJson.slice(0, splitAt)}\n…[truncated 50 chars for transcript storage]…\n${rawWaitJson.slice(splitAt + 50)}`
    expect(() => JSON.parse(legacyCorrupted)).toThrow()

    const messages: TranscriptMessage[] = [
      message('m1', [
        {
          type: 'toolCall',
          id: 'call-audit',
          name: 'mcp__apex__apex_delegate_task',
          args: { model: 'codex/gpt-6.3-astra', role: 'Harness Reliability Audit', task: 'Audit harness', wait: false },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-audit',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({
            taskId: 'ntask_8ab4782c-089',
            status: 'running',
            model: 'codex/gpt-6.3-astra',
            role: 'Harness Reliability Audit',
            childThreadFile: 'native://codex/01a2b05d-414c-7d10-b9c7-71b189e0ee01',
          }),
        },
        {
          type: 'toolCall',
          id: 'call-other',
          name: 'mcp__apex__apex_delegate_task',
          args: { model: 'antigravity/gemini-4-carbon', role: 'Run Forensics Analyst', task: 'Forensics', wait: false },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-other',
          name: 'mcp__apex__apex_delegate_task',
          text: JSON.stringify({ taskId: 'ntask_c36f43d0-df4', status: 'running', role: 'Run Forensics Analyst' }),
        },
        {
          type: 'toolCall',
          id: 'call-wait',
          name: 'mcp__apex__apex_task_wait',
          args: { taskIds: ['ntask_c36f43d0-df4', 'ntask_8ab4782c-089'] },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-wait',
          name: 'mcp__apex__apex_task_wait',
          text: legacyCorrupted,
        },
      ]),
    ]

    const specialists = extractPiSpecialistSessions(messages)
    expect(specialists).toHaveLength(2)
    expect(specialists[0]).toMatchObject({
      taskId: 'ntask_8ab4782c-089',
      agent: 'Harness Reliability Audit',
      status: 'done',
    })
    expect(specialists[0]?.finalReport).toContain('Verdict: PASS')
    expect(specialists[0]?.messages.some((m) => m.streaming)).toBe(false)
    expect(specialists[1]).toMatchObject({
      taskId: 'ntask_c36f43d0-df4',
      status: 'running',
    })

    const readiness = createReadinessSelector()(messages)
    expect(readiness.reviews).toContainEqual(expect.objectContaining({
      agent: 'oracle',
      label: 'Harness Reliability Audit',
      verdict: 'PASS',
    }))
  })
})
