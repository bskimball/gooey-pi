import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { lazy, memo, type ReactNode, type Ref, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useInstantMotion } from '../ContentMotion'
import { PanelScrim } from '../PanelScrim'
import { useActorRef } from '@xstate/react'
import { pathToFileUrl } from '@/lib/desktop-actions'
import { extractPiSpecialistSessions, type PiSpecialistSession } from '@/lib/specialist-records'
import { reconcileSpecialists, shortModelName } from '@/lib/specialist-status'
import type { useRightDock } from '@/hooks/useRightDock'
import type { InspectorProps } from '../Inspector'
import { ResizeHandle } from '../ResizeHandle'
import { InspectorShell } from '../InspectorShell'
import type { TerminalDrawerHandle, TerminalPaneProps } from '../TerminalDrawer'
import { DOCKED_INSPECTOR_WINDOW, InspectorWindowContext, InspectorTabWindow } from '../InspectorWindow'
import { ApexButton } from '../ui'
import { RightDockLayout } from './RightDockLayout'
import {
  getRightDockTabMeta,
  getSpecialistIdFromDockTab,
  makeSpecialistDockTabId,
  type RightDockSpecialistTabInfo,
  type RightDockTabId,
} from './rightDockTabs'
import { SessionPeekPanel, type SessionPeekPanelProps } from './SessionPeekPanel'
import { editorPanelMachine } from '../inspector/editorPanelMachine'
import { BrowserPanel } from '../inspector/BrowserPanel'
import { ChangesPanel } from '../inspector/ChangesPanel'
import { DesignPanel } from '../inspector/design/DesignPanel'
import { EditorPanel } from '../inspector/EditorPanel'
import { FilesPanel, type FilesPanelViewState } from '../inspector/FilesPanel'
import { SpecialistSessionView } from '../inspector/SpecialistSessionView'
import { orderSpecialistTabs, SpecialistsPanel, type SpecialistBreakOutMode } from '../inspector/SpecialistsPanel'
import { SummaryPanel } from '../inspector/SummaryPanel'
import { createReadinessSelector } from '../inspector/readiness'
import { createSessionSummarySelector } from '../inspector/session-summary'

const TerminalDrawer = lazy(() => import('../TerminalDrawer').then((module) => ({ default: module.TerminalDrawer })))
const WidgetsPanel = lazy(() => import('../inspector/WidgetsPanel').then((module) => ({ default: module.WidgetsPanel })))

export interface RightDockWorkspaceProps extends Omit<InspectorProps, 'resizeHandle' | 'activeTab' | 'openTabs' | 'detachedTabs' | 'onTabChange' | 'onCloseTab' | 'onDetachTab' | 'onDockTab'> {
  resize?: { value: number; min: number; max: number; defaultValue: number; onChange(width?: number): void }
  dock: ReturnType<typeof useRightDock>
  visibleTabs: readonly RightDockTabId[]
  canFitTwoColumns: boolean
  browserGeneration: number
  terminals: Array<TerminalPaneProps & { id: string; ref: Ref<TerminalDrawerHandle> }>
  peek?: SessionPeekPanelProps
  onOpenOverviewSpecialist(id: string): void
  onBreakOutSpecialist?(id: string, mode?: SpecialistBreakOutMode): void
  onFocusBrokenOutSpecialist?(id: string): void
  onRedockSpecialistToHub?(id: string): void
  onTabChange(tab: RightDockTabId, paneId?: string): void
  onCloseTab(tab: RightDockTabId, paneId?: string): void
  onDetachTab?(tab: RightDockTabId): void
  onDockTab(tab: RightDockTabId): void
  onLayoutAction(): void
}

const shellStyles = stylex.create({
  slot: { display: 'contents' },
  terminals: { position: 'relative', flexGrow: 1, minHeight: 0, height: '100%' },
  missingSpecialist: {
    paddingBlock: 24,
    paddingInline: 18,
    color: 'var(--text-secondary)',
    textAlign: 'center',
    display: 'flex',
    flexDirection: 'column',
    rowGap: 10,
    alignItems: 'center',
  },
})

// Keep the portal owner outside the pane tree, including while the native window owns its DOM.
export const RightDockWorkspace = memo(function RightDockWorkspace(props: RightDockWorkspaceProps) {
  const {
    project,
    harness,
    cwd,
    dock,
    visibleTabs,
    canFitTwoColumns,
    browserGeneration,
    terminals,
    peek,
    onOpenOverviewSpecialist,
    onBreakOutSpecialist,
    onFocusBrokenOutSpecialist,
    onRedockSpecialistToHub,
    onLayoutAction,
    editorBridge,
    editorAutocompleteEnabled,
    editorAutocompleteModels,
    editorAutocompleteEngine,
    editorFormatOnSave,
    onToggleEditorAutocomplete,
    onSelectionChange,
    onOpenInEditor,
    onOpenInVsCode,
    detachedPopups = {},
    onTabChange,
    onCloseTab,
    onDetachTab,
    onDockTab,
    onClose,
    selectedSpecialistId,
    onSelectSpecialist,
    runtime,
    behaviorMode,
    messages,
    loading = false,
    git,
    automations,
    onOpenAutomation,
    browserHome,
    browserNavigationRequest,
    onBrowserNavigationRequestHandled,
    browserAnnotations,
    design,
    widgets,
    onWidgetFeedback,
    agentBrowserTabs,
    activeAgentTabId,
    agentPreviewSelected,
    onSelectAgentTab,
    onCloseAgentTab,
    onShowBrowserPreview,
    onAgentSlotRect,
    agentSessionKey,
    onPreviewContext,
    previewPointerEvent,
    onNavigateAgentTab,
    agentBrowserExtension,
    onMentionInChat,
    onNotify,
    onRefreshGit,
    onOpenExternal,
    onRevealPath,
    onGrantProject,
    overlay = false,
    resize,
    visible = true,
    instantShell = false,
    onShellMotionComplete,
    browserFocus,
    browserActive = false,
    platform = 'darwin',
    homeDir,
    models,
    trackedSpecialists,
  } = props
  const { editorFileRequest, onEditorFileRequestHandled } = props
  const editor = useActorRef(editorPanelMachine)
  const editorHarness = project?.harness ?? harness ?? 'pi'
  const projectKey = JSON.stringify([editorHarness, project?.id, cwd ?? project?.primaryFolder])
  useLayoutEffect(() => {
    editor.send({ type: 'SYNC_PROJECT', projectKey })
  }, [projectKey, editor])
  useLayoutEffect(() => {
    if (!editorFileRequest) return
    editor.send({ type: 'OPEN_FILE', file: editorFileRequest })
    onEditorFileRequestHandled?.(editorFileRequest.id)
  }, [editorFileRequest, onEditorFileRequestHandled, editor])

  const dockedVisible = visible && dock.dockedTabs.length > 0
  const browserDetached = Boolean(detachedPopups.browser)
  const browserSelected = visibleTabs.includes('browser')
  const [browserVisited, setBrowserVisited] = useState(false)
  const [designVisited, setDesignVisited] = useState(false)
  const filesViewState = useRef(new Map<string, FilesPanelViewState>())
  const targets = useRef(new Map<RightDockTabId, HTMLDivElement>())
  const [shellViewport, setShellViewport] = useState<HTMLDivElement | null>(null)
  // Keep the guest visible from the first closing render, before Motion starts its driver.
  const [settledVisibility, setSettledVisibility] = useState<boolean | null>(dockedVisible)
  const shellSliding = !useInstantMotion() && !instantShell && settledVisibility !== dockedVisible
  const mountedTabs = new Set([...visibleTabs, ...dock.detachedTabs])
  const hasBrowser = mountedTabs.has('browser')
  const hasDesign = dock.allOpenTabs.includes('design')
  useEffect(() => {
    if (hasBrowser) setBrowserVisited(true)
    if (hasDesign) setDesignVisited(true)
  }, [hasBrowser, hasDesign])
  if (browserVisited) mountedTabs.add('browser')
  if (designVisited || hasDesign) mountedTabs.add('design')
  if (terminals.length) mountedTabs.add('terminal')
  const [selectSummary] = useState(createSessionSummarySelector)
  const rawSummary = useMemo(() => selectSummary(messages), [messages, selectSummary])
  const summary = useMemo(() => {
    const specialists = reconcileSpecialists(rawSummary.specialists, trackedSpecialists)
    return specialists === rawSummary.specialists ? rawSummary : { ...rawSummary, specialists }
  }, [rawSummary, trackedSpecialists])
  const parsedSpecialists = useMemo(() => extractPiSpecialistSessions(messages), [messages])
  const sessionSpecialists = useMemo(
    () =>
      orderSpecialistTabs(
        reconcileSpecialists(parsedSpecialists, trackedSpecialists, (entry) => ({
          ...entry,
          prompt: entry.mission,
          messages: [],
        })),
      ),
    [parsedSpecialists, trackedSpecialists],
  )
  const specialistById = useMemo(() => {
    const map = new Map<string, PiSpecialistSession>()
    for (const spec of sessionSpecialists) {
      map.set(spec.id, spec)
    }
    return map
  }, [sessionSpecialists])
  const specialistTabs = useMemo(() => {
    const map = new Map<RightDockTabId, RightDockSpecialistTabInfo>()
    for (const spec of sessionSpecialists) {
      const tabId = makeSpecialistDockTabId(spec.id)
      map.set(tabId, {
        id: spec.id,
        tabId,
        label: spec.agent,
        status: spec.status,
        model: shortModelName(spec.model),
        mission: spec.mission,
      })
    }
    return map
  }, [sessionSpecialists])
  const brokenOutSpecialistIds = useMemo(() => {
    const ids = new Set<string>()
    for (const tab of dock.allOpenTabs) {
      const id = getSpecialistIdFromDockTab(tab)
      if (id) ids.add(id)
    }
    return ids
  }, [dock.allOpenTabs])
  const [selectReadiness] = useState(createReadinessSelector)
  const readiness = useMemo(() => selectReadiness(messages), [messages, selectReadiness])
  const counts: Partial<Record<RightDockTabId, number>> = { changes: git.files.length, specialists: summary.specialists.length, design: design?.pins.length, widgets: widgets?.widgets.length }
  const handleOpenFile = useCallback((path: string) => onOpenExternal(pathToFileUrl(path)), [onOpenExternal])
  const renderTabPanel = (tab: RightDockTabId): ReactNode => {
    const specialistId = getSpecialistIdFromDockTab(tab)
    if (specialistId) {
      const specialist = specialistById.get(specialistId)
      if (!specialist) {
        return (
          <div className={`inspector-scroll scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.inspectorScroll).className ?? ''}`}>
            <div {...stylex.props(shellStyles.missingSpecialist)}>
              <span>{loading ? 'Loading sub-agent transcript…' : 'This sub-agent is not in the current session.'}</span>
              {onRedockSpecialistToHub ? (
                <ApexButton variant="quiet" compact onClick={() => onRedockSpecialistToHub(specialistId)}>
                  Return to Agents
                </ApexButton>
              ) : null}
            </div>
          </div>
        )
      }
      return (
        <SpecialistSessionView
          key={`${agentSessionKey ?? 'no-session'}:${specialist.id}`}
          specialist={specialist}
          models={models}
          onSelect={onSelectSpecialist}
          homeDir={homeDir}
          sessionKey={agentSessionKey}
          cwd={cwd}
          presentation="tab"
          onRedockToHub={onRedockSpecialistToHub}
        />
      )
    }
    switch (tab) {
      case 'terminal':
        return (
          <div {...stylex.props(shellStyles.terminals)}>
            {terminals.map(({ id, ...panel }) => (
              <Suspense key={id} fallback={panel.visible ? <div role="status">Loading terminal...</div> : null}>
                <TerminalDrawer presentation="pane" instant={instantShell} {...panel} />
              </Suspense>
            ))}
            {(dock.detachedTabs.includes('terminal') || (dockedVisible && visibleTabs.includes('terminal'))) && !terminals.some((panel) => panel.visible) && (
              <ApexButton variant="quiet" onClick={() => onTabChange('terminal')}>
                Open terminal
              </ApexButton>
            )}
          </div>
        )
      case 'peek':
        return peek ? <SessionPeekPanel instant={instantShell} {...peek} /> : null
      case 'summary':
        return (
          <div className={`inspector-scroll scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.inspectorScroll).className ?? ''}`}>
            <SummaryPanel
              runtime={runtime}
              harness={harness}
              behaviorMode={behaviorMode}
              cwd={cwd}
              sessionKey={agentSessionKey}
              loading={loading}
              summary={summary}
              readiness={readiness}
              git={git}
              automations={automations}
              onOpenAutomation={onOpenAutomation}
              onOpenSpecialist={onOpenOverviewSpecialist}
            />
          </div>
        )
      case 'specialists':
        return (
          <SpecialistsPanel
            key={agentSessionKey ?? 'no-session'}
            cwd={cwd}
            messages={messages}
            models={models}
            trackedSpecialists={trackedSpecialists}
            selectedId={selectedSpecialistId}
            onSelect={onSelectSpecialist}
            homeDir={homeDir}
            sessionKey={agentSessionKey}
            brokenOutIds={brokenOutSpecialistIds}
            onBreakOutSpecialist={onBreakOutSpecialist}
            onFocusBrokenOutSpecialist={onFocusBrokenOutSpecialist}
            onRedockSpecialistToHub={onRedockSpecialistToHub}
          />
        )
      case 'changes':
        return (
          <ChangesPanel
            repositories={project?.repositories}
            key={cwd ?? 'no-workspace'}
            cwd={cwd ?? project?.primaryFolder}
            harness={editorHarness}
            onOpenInEditor={onOpenInEditor}
            onOpenInVsCode={onOpenInVsCode}
            git={git}
            readOnly={project?.readOnly === true}
            onGrantProject={onGrantProject}
            onRefreshGit={onRefreshGit}
          />
        )
      case 'files':
        return (
          <FilesPanel
            viewStateCache={filesViewState.current}
            editorActor={editor}
            onMentionInChat={onMentionInChat}
            onNotify={onNotify}
            onOpenInEditor={onOpenInEditor}
            onOpenInVsCode={onOpenInVsCode}
            project={project}
            git={git}
            platform={platform}
            onOpen={handleOpenFile}
            onReveal={onRevealPath}
            onGrantProject={onGrantProject}
            onRefreshGit={onRefreshGit}
            onPathRenamed={(event) => editor.send({ type: 'PATH_RENAMED', ...event })}
            onPathDeleted={(event) => editor.send({ type: 'PATH_DELETED', ...event })}
          />
        )
      case 'editor':
        return (
          <EditorPanel
            instantTabs={instantShell}
            actor={editor}
            project={project}
            harness={editorHarness}
            cwd={cwd}
            editorBridge={editorBridge}
            editorAutocompleteEnabled={editorAutocompleteEnabled}
            editorAutocompleteModels={editorAutocompleteModels}
            editorAutocompleteEngine={editorAutocompleteEngine}
            editorFormatOnSave={editorFormatOnSave}
            onToggleEditorAutocomplete={onToggleEditorAutocomplete}
            onSelectionChange={onSelectionChange}
            onOpenInEditor={onOpenInEditor}
            onOpenInVsCode={onOpenInVsCode}
            onBrowse={() => onTabChange('files')}
          />
        )
      case 'design':
        return design ? (
          <DesignPanel
            design={design}
            visible={Boolean(detachedPopups.design) || (dockedVisible && visibleTabs.includes('design'))}
            onRevealPath={onRevealPath}
          />
        ) : null
      case 'widgets':
        return widgets ? (
          <Suspense fallback={null}>
            <WidgetsPanel widgets={widgets} onWidgetFeedback={onWidgetFeedback} />
          </Suspense>
        ) : null
      case 'browser':
        return (
          <BrowserPanel
            instant={instantShell}
            browserFocus={browserDetached ? undefined : browserFocus}
            visible={browserDetached || (dockedVisible && browserSelected)}
            sliding={!browserDetached && browserSelected && shellSliding}
            shellViewport={browserDetached || overlay ? undefined : shellViewport}
            key={`${browserGeneration}:${project?.id ?? 'none'}:${cwd ?? ''}`}
            cwd={cwd}
            platform={platform}
            home={browserHome}
            navigationRequest={browserNavigationRequest}
            onNavigationRequestHandled={onBrowserNavigationRequestHandled}
            onOpenExternal={onOpenExternal}
            annotations={browserAnnotations}
            agentTabs={agentBrowserTabs}
            activeAgentTabId={activeAgentTabId}
            previewSelected={agentPreviewSelected}
            onSelectAgentTab={onSelectAgentTab}
            onCloseAgentTab={onCloseAgentTab}
            onShowPreview={onShowBrowserPreview}
            onAgentSlotRect={onAgentSlotRect}
            agentSessionKey={agentSessionKey}
            onPreviewContext={onPreviewContext}
            previewPointerEvent={previewPointerEvent}
            onNavigateAgentTab={onNavigateAgentTab}
            extension={agentBrowserExtension}
          />
        )
    }
  }

  return (
    <InspectorWindowContext value={DOCKED_INSPECTOR_WINDOW}>
      <InspectorShell
        visible={dockedVisible}
        overlay={overlay}
        onClose={onClose}
        label="Session inspector"
        instant={instantShell}
        viewportRef={setShellViewport}
        onMotionStart={() => setSettledVisibility(null)}
        onMotionComplete={() => {
          setSettledVisibility(dockedVisible)
          onShellMotionComplete?.()
        }}
      >
        {resize && <ResizeHandle orientation="vertical" inspector label="Resize inspector" {...resize} onReset={() => resize.onChange()} />}
        <RightDockLayout
          layout={dock.layout}
          mountedTabs={mountedTabs}
          detachedTabs={dock.detachedTabs}
          counts={counts}
          specialistTabs={specialistTabs}
          browserActive={browserActive}
          browserFocus={browserFocus}
          canFitTwoColumns={canFitTwoColumns}
          dockVisible={dockedVisible}
          instant={instantShell}
          renderTab={(tab) => (
            <div
              {...stylex.props(shellStyles.slot)}
              ref={(node) => {
                if (node) targets.current.set(tab, node)
                else targets.current.delete(tab)
              }}
            />
          )}
          renderTabWindow={(tab) => {
            const { label, Icon } = getRightDockTabMeta(tab, specialistTabs)
            return (
              <InspectorTabWindow
                tab={tab}
                label={label}
                icon={<Icon size={16} />}
                count={counts[tab]}
                browserActive={tab === 'browser' && browserActive}
                popup={detachedPopups[tab] ?? null}
                getDockTarget={() => targets.current.get(tab) ?? null}
                dockKey={0}
                onDock={() => onDockTab(tab)}
              >
                {renderTabPanel(tab)}
              </InspectorTabWindow>
            )
          }}
          onSelectTab={onTabChange}
          onAddTab={onTabChange}
          onCloseTab={onCloseTab}
          onMoveTab={(...args) => {
            onLayoutAction()
            dock.moveTab(...args)
          }}
          onSplitPane={(id, axis, options) => {
            onLayoutAction()
            dock.splitPane(id, axis === 'x' ? 'horizontal' : 'vertical', options)
          }}
          onSplitDockEdge={(edge, moveTab) => {
            onLayoutAction()
            dock.splitDockEdge(edge, moveTab)
          }}
          onResizeColumns={(sizes) => {
            onLayoutAction()
            dock.resizeColumns(sizes)
          }}
          onResizeRows={(id, sizes) => {
            onLayoutAction()
            dock.resizeRows(id, sizes)
          }}
          onEqualizePanes={() => {
            onLayoutAction()
            dock.equalizeAll()
          }}
          onFocusPane={dock.focusPane}
          onToggleMaximizePane={(id) => {
            onLayoutAction()
            dock.toggleMaximizePane(id)
          }}
          onCloseOtherTabs={(id, keep) => {
            onLayoutAction()
            dock.closeOtherTabs(id, keep)
          }}
          onClosePane={(id) => {
            onLayoutAction()
            dock.closePane(id)
          }}
          onPromoteEphemeralPane={dock.promoteEphemeralPane}
          onDetachTab={onDetachTab}
          onRedockSpecialistToHub={onRedockSpecialistToHub}
        />
      </InspectorShell>
      <PanelScrim panel="inspector" visible={overlay && dockedVisible} instant={instantShell} onClose={onClose} />
    </InspectorWindowContext>
  )
})
