import { useEffect, useState } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { writeClipboardText } from '@/lib/clipboard'
import { type ComposerCommand, type ComposerCommandAction, parseRuntimeCommands } from '@/lib/composer-commands'
import type { SettingsSection } from '@/pages/settings/contracts'
import type { HarnessId, NativeEngineId, InspectorTab, ApexApi, SessionRecord, TranscriptMessage } from '@/types/api'

/** Last `get_commands` listing per harness, engine, and project, so commands never bleed across runtimes. */
const commandsByProject = new Map<string, ComposerCommand[]>()

interface ComposerCommandsDeps {
  bridge: ApexApi | null
  harness?: HarnessId
  engine?: NativeEngineId
  runtimeId: string | undefined
  projectId: string | undefined
  activeSession: SessionRecord | undefined
  sessions: readonly SessionRecord[]
  messages: readonly TranscriptMessage[]
  newSession(): void
  selectSession(session: SessionRecord): Promise<void> | void
  renameSession(session: SessionRecord, title: string): Promise<void> | void
  openSettings(section: SettingsSection): void
  openInspectorTab(tab: InspectorTab): void
  openDesign?(workspace?: string, close?: boolean): void
  setToast(message: string): void
}

function lastAgentText(messages: readonly TranscriptMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role !== 'assistant') continue
    const text = message.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n\n').trim()
    if (text) return text
  }
  return ''
}

/** The runtime's slash commands and the app actions behind local commands such as `/new` and `/name`. */
export function useComposerCommands(deps: ComposerCommandsDeps) {
  const { bridge, harness = 'pi', engine, runtimeId, projectId } = deps
  const cacheKey = projectId ? `${harness}:${engine ?? ''}:${projectId}` : undefined
  const [runtimeCommands, setRuntimeCommands] = useState(() => (cacheKey ? commandsByProject.get(cacheKey) : undefined))

  useEffect(() => {
    setRuntimeCommands(cacheKey ? commandsByProject.get(cacheKey) : undefined)
    if (!bridge || !runtimeId || !cacheKey) return
    let current = true
    bridge.agent.command(runtimeId, { type: 'get_commands' }).then((response) => {
      const commands = parseRuntimeCommands(response)
      commandsByProject.set(cacheKey, commands)
      if (current) setRuntimeCommands(commands)
    }).catch(() => undefined)
    return () => { current = false }
  }, [bridge, cacheKey, runtimeId])

  const runCommand = useStableCallback((action: ComposerCommandAction) => {
    switch (action.type) {
      case 'new': deps.newSession(); return
      case 'session': deps.openInspectorTab('summary'); return
      case 'design':
        if (deps.openDesign) deps.openDesign(action.workspace, action.close)
        else deps.openInspectorTab('design')
        return
      case 'settings': deps.openSettings(action.section); return
      case 'resume': {
        const session = deps.sessions.find((candidate) => candidate.id === action.sessionId)
        if (session) void deps.selectSession(session)
        return
      }
      case 'name':
        if (deps.activeSession) void deps.renameSession(deps.activeSession, action.title)
        else deps.setToast('Send a message first, then name the session.')
        return
      case 'copy': {
        const text = lastAgentText(deps.messages)
        if (!text) { deps.setToast('There is no agent message to copy yet.'); return }
        void writeClipboardText(text).then(
          () => deps.setToast('Copied the last agent message.'),
          () => deps.setToast('The clipboard is unavailable.'),
        )
      }
    }
  })

  return { runtimeCommands, runCommand }
}
