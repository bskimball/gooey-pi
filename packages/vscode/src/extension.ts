import { randomUUID } from 'node:crypto'
import * as vscode from 'vscode'
import { createActor, waitFor } from 'xstate'
import type { EditorBridgeClient } from 'apex-core/sessions/editor-bridge'
import { bridgeConnectionMachine } from './bridgeConnectionMachine'
import { editorContextSnapshot, scopedEditorRequest, workspaceFoldersSnapshot } from './editor'
import { buildAskPayload, DiagnosticActions, FIX_DIAGNOSTIC_COMMAND } from './editor-commands'

const autoConnect = () => vscode.workspace.getConfiguration('apex').get('autoConnect', true)

export function activate(context: vscode.ExtensionContext) {
  const windowId = randomUUID()
  const bridge = createActor(bridgeConnectionMachine, {
    input: {
      autoConnect: autoConnect(),
      options: () => ({ windowId, appName: vscode.env.appName, workspaceFolders: workspaceFoldersSnapshot(), onRequest: scopedEditorRequest }),
    },
  })
  const connect = () => bridge.send({ type: 'CONNECT' })
  const disconnect = () => bridge.send({ type: 'DISCONNECT' })
  const currentClient = () => bridge.getSnapshot().context.client

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right)
  status.command = 'apex.manage'
  status.name = 'Apex Desktop Bridge'

  let timer: NodeJS.Timeout | undefined
  async function pushContext(client: EditorBridgeClient, scheduled: NodeJS.Timeout) {
    try {
      const snapshot = await editorContextSnapshot()
      if (scheduled === timer && client === currentClient()) client.pushContext(snapshot)
    } catch (error) {
      console.warn('Apex could not update editor context', error)
    }
  }
  function scheduleContext() {
    clearTimeout(timer)
    const client = currentClient()
    if (!client) return
    const scheduled = setTimeout(() => void pushContext(client, scheduled), 120)
    timer = scheduled
  }
  function updateWorkspaces() {
    const client = currentClient()
    if (!client) return
    try {
      client.updateWorkspaces(workspaceFoldersSnapshot())
      scheduleContext()
    } catch {
      bridge.send({ type: 'LOST', client })
    }
  }

  bridge.subscribe((snapshot) => {
    const client = snapshot.context.client
    if (client) {
      status.text = '$(link) Apex'
      status.tooltip = 'Connected to Apex Desktop'
      updateWorkspaces()
    } else if (snapshot.matches('paused')) {
      status.text = '$(debug-disconnect) Apex (Paused)'
      status.tooltip = 'Apex Desktop bridge paused'
    } else {
      status.text = '$(plug) Apex'
      status.tooltip = 'Looking for Apex Desktop'
    }
  })

  async function ask(prompt?: string, range?: vscode.Range, uri?: string) {
    if (uri && vscode.window.activeTextEditor?.document.uri.toString() !== uri) return
    const payload = buildAskPayload(prompt, range)
    if (!payload) {
      void vscode.window.showInformationMessage('Open a file in a workspace folder to ask Apex.')
      return
    }
    if (!currentClient() && !bridge.getSnapshot().matches('connecting')) connect()
    const snapshot = await waitFor(bridge, (state) => !state.matches('connecting'))
    const client = snapshot.context.client
    if (!client) {
      if (!snapshot.matches('disposed')) void vscode.window.showInformationMessage('Apex Desktop is offline. Open it and try again.')
      return
    }
    try {
      await client.ask(payload)
    } catch {
      void vscode.window.showInformationMessage('Apex Desktop could not confirm your request.')
    }
  }

  async function manage() {
    const choice = await vscode.window.showQuickPick(
      [
        { label: 'Ask Apex About Active Editor', command: 'apex.askAboutSelection' },
        { label: 'Reconnect to Apex Desktop', command: 'apex.connect' },
        { label: 'Disconnect Bridge', command: 'apex.disconnect' },
      ],
      { title: 'Apex Bridge', placeHolder: String(status.tooltip) },
    )
    if (choice) await vscode.commands.executeCommand(choice.command)
  }

  context.subscriptions.push(
    status,
    {
      dispose() {
        clearTimeout(timer)
        bridge.send({ type: 'DISPOSE' })
      },
    },
    vscode.commands.registerCommand('apex.manage', manage),
    vscode.commands.registerCommand('apex.connect', connect),
    vscode.commands.registerCommand('apex.disconnect', disconnect),
    vscode.commands.registerCommand('apex.askAboutSelection', () => ask()),
    vscode.commands.registerCommand(FIX_DIAGNOSTIC_COMMAND, ask),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, new DiagnosticActions(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.window.registerUriHandler({
      handleUri(uri) {
        if (uri.path === '/connect') connect()
      },
    }),
    vscode.window.onDidChangeActiveTextEditor(scheduleContext),
    vscode.window.onDidChangeTextEditorSelection(scheduleContext),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document === vscode.window.activeTextEditor?.document) scheduleContext()
    }),
    vscode.workspace.onDidSaveTextDocument(scheduleContext),
    vscode.workspace.onDidCloseTextDocument(scheduleContext),
    vscode.window.tabGroups.onDidChangeTabs(scheduleContext),
    vscode.workspace.onDidChangeWorkspaceFolders(updateWorkspaces),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('apex.autoConnect')) {
        if (autoConnect()) connect()
        else disconnect()
      }
    }),
  )
  bridge.start()
  status.show()
}
