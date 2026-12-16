import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { createContext, memo, type ReactNode, type Ref, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AnimationPlaybackControls, AnimatePresence, animate, motion, useIsPresent } from "motion/react";
import { pathToFileUrl } from "@/lib/desktop-actions";
import type {
	ExtensionTabControls,
	StampedPointerEvent,
} from "@/hooks/useAgentBrowserTabs";
import type { BrowserAnnotationsApi } from "@/hooks/useBrowserAnnotations";
import type { DesignWorkspaceApi } from "@/hooks/useDesignWorkspace";
import type {
	AgentBrowserTabRecord,
	AutomationScheduleRecord,
	EditorAutocompleteModels,
	EditorBridgeState,
	GitStatus,
	HarnessId,
	InspectorTab,
	NativeExternalEngineId,
	ProjectRecord,
	RuntimeInfo,
	SpecialistRosterEntry,
	TranscriptMessage,
} from "@/types/api";
import { reconcileSpecialists } from "@/lib/specialist-status";
import type { AgentSlotRect } from "./AgentBrowserLayer";
import { ArrowsInSimple, ArrowsOutSimple, SidebarRight } from "./icons";
import { BrowserPanel } from "./inspector/BrowserPanel";
import { ChangesPanel } from "./inspector/ChangesPanel";
import { DesignPanel } from "./inspector/design/DesignPanel";
import { useActorRef } from "@xstate/react";
import { EditorPanel, type EditorSelectionContext } from "./inspector/EditorPanel";
import { editorPanelMachine, type EditorActions, type EditorActor, type EditorRequest } from "./inspector/editorPanelMachine";
import { FilesPanel, type FilesPanelViewState } from "./inspector/FilesPanel";
import { SpecialistsPanel } from "./inspector/SpecialistsPanel";
import { SummaryPanel } from "./inspector/SummaryPanel";
import { createReadinessSelector } from "./inspector/readiness";
import { createSessionSummarySelector } from "./inspector/session-summary";
import { IconButton } from "./ui";
import { InspectorTabStrip } from "./inspector/InspectorTabStrip";
import { initialInspectorTabs, reduceInspectorTabs } from "@/hooks/inspectorTabsMachine";
import { InspectorWindowButton } from "./InspectorWindow";
import { InspectorShell } from "./InspectorShell";
import { useInstantMotion } from "./ContentMotion";

export interface InspectorProps extends EditorActions {
	editorBridge?: EditorBridgeState;
	editorFileRequest?: EditorRequest | null;
	onEditorFileRequestHandled?(id: number): void;
	editorAutocompleteEnabled?: boolean;
	editorAutocompleteModels?: EditorAutocompleteModels;
	editorAutocompleteEngine?: NativeExternalEngineId;
	editorFormatOnSave?: boolean;
	onToggleEditorAutocomplete?(enabled: boolean): void;
	onSelectionChange?(selection: EditorSelectionContext | null): void;
	platform?: NodeJS.Platform;
	homeDir?: string;
	activeTab: InspectorTab;
	openTabs?: readonly InspectorTab[];
	onTabChange(tab: InspectorTab): void;
	onCloseTab?(tab: InspectorTab): void;
	onClose(): void;
	selectedSpecialistId: string | null;
	onSelectSpecialist(id: string): void;
	trackedSpecialists?: readonly SpecialistRosterEntry[];
	/** Agent name for runtime status. */
	agentName?: string;
	/** Agent short name for working copy. */
	shortName?: string;
	harness?: HarnessId;
	project?: ProjectRecord;
	cwd?: string;
	runtime?: RuntimeInfo | null;
	/** Behavior mode reported for the active session, if any. */
	behaviorMode?: string;
	messages: TranscriptMessage[];
	git: GitStatus;
	automations: AutomationScheduleRecord[];
	onOpenAutomation(id: string): void;
	browserHome: string;
	browserNavigationRequest?: { id: number; url: string };
	onBrowserNavigationRequestHandled?(id: number): void;
	browserAnnotations: BrowserAnnotationsApi;
	design?: DesignWorkspaceApi;
	agentBrowserTabs: AgentBrowserTabRecord[];
	activeAgentTabId: string | null;
	agentPreviewSelected: boolean;
	onSelectAgentTab(tabId: string): void;
	onCloseAgentTab(tabId: string): void;
	onShowBrowserPreview(): void;
	onAgentSlotRect(rect: AgentSlotRect | null): void;
	agentSessionKey?: string;
	onPreviewContext(
		webContentsId: number | null,
		sessionFile: string | null,
	): void;
	previewPointerEvent: StampedPointerEvent | null;
	onNavigateAgentTab(
		tabId: string,
		action: "back" | "forward" | "reload",
	): void;
	agentBrowserExtension?: ExtensionTabControls;
	onMentionInChat?(path: string): void;
	onNotify?(message: string): void;
	onRefreshGit(): Promise<void> | void;
	onOpenExternal(url: string): void;
	onRevealPath(path: string): void;
	onGrantProject(): Promise<void> | void;
	overlay?: boolean;
	visible?: boolean;
	instantShell?: boolean;
	onShellMotionComplete?(): void;
	expanded?: boolean;
	onToggleExpanded?(): void;
	browserActive?: boolean;
}


const SLIDE_TRANSITION = { duration: 0.15, ease: [0.23, 1, 0.32, 1] as const };
const slideOffset = (dir: number) => `${dir * 100}%`;

const slideStyles = stylex.create({
	viewport: { position: "relative" },
	browserLeaving: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
});

/** Direction of the latest tab change in visible order (+1 = toward the right). */
interface SlideNav { tab: InspectorTab; dir: -1 | 0 | 1; instant: boolean }
const SlideContext = createContext<SlideNav>({ tab: "summary", dir: 0, instant: true });

/**
 * One non-browser panel. Exiting copies read the live direction from context
 * so a rapid reversal exits the correct way, and turn inert the moment they
 * stop being the selected panel.
 */
function SlidePane({ children, ref }: { children: ReactNode; ref?: Ref<HTMLDivElement> }) {
	const isPresent = useIsPresent();
	const { dir, instant } = useContext(SlideContext);
	return (
		<motion.div
			ref={ref}
			{...stylex.props(inspectorStyles.inspectorPanelMotion)}
			inert={!isPresent}
			aria-hidden={isPresent ? undefined : true}
			initial={instant || dir === 0 ? false : { x: slideOffset(dir) }}
			animate={{ x: "0%" }}
			exit={instant ? { x: "0%", opacity: 0, transition: { duration: 0 } } : { x: slideOffset(-dir) }}
			transition={instant ? { duration: 0 } : SLIDE_TRANSITION}
		>
			{isPresent || !instant ? children : null}
		</motion.div>
	);
}

/** Memoized so streaming transcript updates (which this component no longer consumes outside the Summary tab) do not re-render the inspector shell. */
export const Inspector = memo(function Inspector(props: InspectorProps) {
	const { editorFileRequest, onEditorFileRequestHandled, project, harness, cwd } = props;
	const editor = useActorRef(editorPanelMachine);
	const editorHarness = project?.harness ?? harness ?? "pi";
	const projectKey = JSON.stringify([editorHarness, project?.id, cwd ?? project?.primaryFolder]);
	useLayoutEffect(() => {
		editor.send({ type: "SYNC_PROJECT", projectKey });
	}, [projectKey, editor]);
	useLayoutEffect(() => {
		if (!editorFileRequest) return;
		editor.send({ type: "OPEN_FILE", file: editorFileRequest });
		onEditorFileRequestHandled?.(editorFileRequest.id);
	}, [editorFileRequest, onEditorFileRequestHandled, editor]);

	return <InspectorContent {...props} editor={editor} />;
});

// Child panels subscribe to the editor state they need.
const InspectorContent = memo(function InspectorContent({
	activeTab,
	editorBridge,
	editor,
	editorAutocompleteEnabled,
	editorAutocompleteModels,
	editorAutocompleteEngine,
	editorFormatOnSave,
	onToggleEditorAutocomplete,
	onSelectionChange,
	onOpenInEditor,
	onOpenInVsCode,
	openTabs: controlledTabs,
	onTabChange,
	onCloseTab,
	onClose,
	selectedSpecialistId,
	onSelectSpecialist,
	harness,
	project,
	cwd,
	runtime,
	behaviorMode,
	messages,
	git,
	automations,
	onOpenAutomation,
	browserHome,
	browserNavigationRequest,
	onBrowserNavigationRequestHandled,
	browserAnnotations,
	design,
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
	visible = true,
	instantShell = false,
	onShellMotionComplete,
	expanded = false,
	onToggleExpanded,
	browserActive = false,
	platform = "darwin",
	homeDir,
	trackedSpecialists,
}: InspectorProps & { editor: EditorActor }) {
	const editorHarness = project?.harness ?? harness ?? "pi";
	// Standalone inspectors control only the selection. Keep their strip in sync
	// on the same render, including when a story changes activeTab externally.
	const [localTabs, setLocalTabs] = useState(initialInspectorTabs);
	const controlled = controlledTabs && onCloseTab;
	let local = localTabs;
	if (!controlled && local.context.activeTab !== activeTab) {
		local = reduceInspectorTabs(local, { type: "select", tab: activeTab });
		setLocalTabs(local);
	}
	const openTabs = controlled ? controlledTabs : local.context.openTabs;
	const closeTab = (tab: InspectorTab) => {
		if (controlled) return onCloseTab(tab);
		const next = reduceInspectorTabs(local, { type: "close", tab });
		setLocalTabs(next);
		if (next.context.activeTab !== activeTab) onTabChange(next.context.activeTab);
	};
	const [browserVisited, setBrowserVisited] = useState(activeTab === "browser");
	useEffect(() => { if (activeTab === "browser") setBrowserVisited(true); }, [activeTab]);
	const reducedMotion = useInstantMotion();
	const [shellViewport, setShellViewport] = useState<HTMLDivElement | null>(null);
	const [shellAnimating, setShellAnimating] = useState(false);
	const [shellSettledVisible, setShellSettledVisible] = useState(visible);
	const filesViewState = useRef(new Map<string, FilesPanelViewState>());
	const shellVisibleRef = useRef(visible);
	shellVisibleRef.current = visible;
	const shellSliding = !reducedMotion && !instantShell && (shellAnimating || shellSettledVisible !== visible);
	const startShellMotion = useCallback(() => setShellAnimating(true), []);
	const completeShellMotion = useCallback(() => {
		setShellAnimating(false);
		setShellSettledVisible(shellVisibleRef.current);
		onShellMotionComplete?.();
	}, [onShellMotionComplete]);
	// Keyboard tab moves switch instantly; pointer/programmatic moves slide.
	const keyboardNavRef = useRef(false);
	const [nav, setNav] = useState<SlideNav>({ tab: activeTab, dir: 0, instant: true });
	let slideNav = nav;
	if (nav.tab !== activeTab) {
		// A closed selection always falls back to its left neighbor.
		const previous = openTabs.indexOf(nav.tab);
		const dir = previous >= 0 && openTabs.indexOf(activeTab) > previous ? 1 : -1;
		slideNav = { tab: activeTab, dir, instant: instantShell || keyboardNavRef.current };
		setNav(slideNav);
	}
	if (reducedMotion && !slideNav.instant) slideNav = { ...slideNav, instant: true };
	// Cleared after commit (not during render) so StrictMode double renders agree.
	useEffect(() => { keyboardNavRef.current = false; }, [nav.tab]);
	const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
	const browserPaneRef = useRef<HTMLDivElement | null>(null);
	const browserAnimRef = useRef<AnimationPlaybackControls | null>(null);
	const browserWasActiveRef = useRef(activeTab === "browser");
	const [browserSliding, setBrowserSliding] = useState(false);
	const browserSelected = activeTab === "browser";
	// The Browser pane is never remounted: slide the persistent element itself.
	useLayoutEffect(() => {
		if (browserWasActiveRef.current === browserSelected) return;
		browserWasActiveRef.current = browserSelected;
		const pane = browserPaneRef.current;
		const running = browserAnimRef.current;
		running?.stop();
		browserAnimRef.current = null;
		if (!pane) return;
		if (slideNav.instant || slideNav.dir === 0) {
			animate(pane, { x: "0%" }, { duration: 0 });
			setBrowserSliding(false);
			return;
		}
		const target = browserSelected ? "0%" : slideOffset(-slideNav.dir);
		// A reversal mid-flight continues from the current offset.
		const keyframes = running || !browserSelected ? target : [slideOffset(slideNav.dir), target];
		const controls = animate(pane, { x: keyframes }, SLIDE_TRANSITION);
		browserAnimRef.current = controls;
		setBrowserSliding(true);
		void controls.then(() => {
			if (browserAnimRef.current !== controls) return;
			browserAnimRef.current = null;
			setBrowserSliding(false);
		});
	}, [browserSelected, slideNav]);
	useEffect(() => () => browserAnimRef.current?.stop(), []);
	const [selectSummary] = useState(createSessionSummarySelector);
	const rawSummary = useMemo(() => selectSummary(messages), [messages, selectSummary]);
	const summary = useMemo(() => {
		const specialists = reconcileSpecialists(rawSummary.specialists, trackedSpecialists);
		return specialists === rawSummary.specialists ? rawSummary : { ...rawSummary, specialists };
	}, [rawSummary, trackedSpecialists]);
	const [selectReadiness] = useState(createReadinessSelector);
	const readiness = useMemo(() => selectReadiness(messages), [messages, selectReadiness]);
	const counts: Partial<Record<InspectorTab, number>> = { changes: git.files.length, specialists: summary.specialists.length, design: design?.pins.length };
	const handleOpenFile = useCallback(
		(path: string) => onOpenExternal(pathToFileUrl(path)),
		[onOpenExternal],
	);
	return (
		<InspectorShell visible={visible} overlay={overlay} onClose={onClose} label="Session inspector" instant={instantShell} onMotionStart={startShellMotion} onMotionComplete={completeShellMotion} viewportRef={setShellViewport}>
			<div
				className={`inspector__tabs ${stylex.props(inspectorStyles.inspectorTabs, [responsiveStyles.inspectorTabs, responsiveLayoutStyles.inspectorTabs]).className ?? ""}`}
			>
				<InspectorTabStrip
					openTabs={openTabs}
					activeTab={activeTab}
					counts={counts}
					browserActive={browserActive}
					instant={reducedMotion || instantShell}
					instantIndicator={slideNav.instant}
					onSelect={(tab, keyboard) => {
						keyboardNavRef.current = keyboard && tab !== activeTab;
						onTabChange(tab);
					}}
					onClose={closeTab}
				/>
				<InspectorWindowButton />
				{onToggleExpanded && !overlay ? <IconButton xstyle={inspectorStyles.inspectorHeaderButton} label={expanded ? "Restore inspector width" : "Expand inspector"} onClick={onToggleExpanded}>{expanded ? <ArrowsInSimple size={16} /> : <ArrowsOutSimple size={16} />}</IconButton> : null}
				{overlay ? <IconButton xstyle={inspectorStyles.inspectorHeaderButton} label="Close inspector" onClick={onClose}>
					<SidebarRight size={16} />
				</IconButton> : null}
			</div>
			<SlideContext value={slideNav}>
			<div
				ref={setBodyEl}
				id={`inspector-panel-${activeTab}`}
				className={`inspector__body ${stylex.props(inspectorStyles.inspectorBody, slideStyles.viewport).className ?? ""}`}
				role="tabpanel"
				aria-labelledby={`inspector-tab-${activeTab}`}
				tabIndex={0}
			>
				<AnimatePresence initial={false} mode="popLayout">
				{activeTab !== "browser" ? (
					<SlidePane key={activeTab}>
						{activeTab === "summary" ? (
							<div className={`inspector-scroll scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.inspectorScroll).className ?? ""}`}>
								<SummaryPanel
									runtime={runtime}
									harness={harness}
									behaviorMode={behaviorMode}
									cwd={cwd}
									sessionKey={agentSessionKey}
									summary={summary}
									readiness={readiness}
									git={git}
									automations={automations}
									onOpenAutomation={onOpenAutomation}
									onOpenSpecialist={(id) => {
										onSelectSpecialist(id);
										onTabChange("specialists");
									}}
								/>
							</div>
						) : null}
						{activeTab === "specialists" ? (
							<SpecialistsPanel
								key={agentSessionKey ?? "no-session"}
								cwd={cwd}
								messages={messages}
								trackedSpecialists={trackedSpecialists}
								selectedId={selectedSpecialistId}
								onSelect={onSelectSpecialist}
								homeDir={homeDir}
								sessionKey={agentSessionKey}
							/>
						) : null}
						{activeTab === "changes" ? (
							<ChangesPanel
								key={cwd ?? "no-workspace"}
								cwd={cwd ?? project?.primaryFolder}
								harness={editorHarness}
								onOpenInEditor={onOpenInEditor}
								onOpenInVsCode={onOpenInVsCode}
								git={git}
								readOnly={project?.readOnly === true}
								onGrantProject={onGrantProject}
								onRefreshGit={onRefreshGit}
							/>
						) : null}
						{activeTab === "files" ? (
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
								onPathRenamed={(event) => editor.send({ type: "PATH_RENAMED", ...event })}
								onPathDeleted={(event) => editor.send({ type: "PATH_DELETED", ...event })}
							/>
						) : null}
						{activeTab === "editor" ? (
							<EditorPanel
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
								onBrowse={() => onTabChange("files")}
							/>
						) : null}
						{activeTab === "design" && design ? (
							<DesignPanel
								design={design}
								onRevealPath={onRevealPath}
							/>
						) : null}
					</SlidePane>
				) : null}
				</AnimatePresence>
				{activeTab === "browser" || browserVisited ? (
					<div ref={browserPaneRef} className={`inspector__browser-panel ${stylex.props(inspectorStyles.inspectorBrowserPanel, !browserSelected && browserSliding && slideStyles.browserLeaving).className ?? ""}`} hidden={!browserSelected && !browserSliding} inert={!browserSelected} aria-hidden={browserSelected ? undefined : true}>
					<BrowserPanel
						visible={visible && activeTab === "browser"}
						sliding={(visible && browserSliding) || (browserSelected && shellSliding)}
						slideViewport={bodyEl}
						shellViewport={overlay ? undefined : shellViewport}
						key={`${cwd ?? ''}:${agentSessionKey ?? ''}`}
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
					</div>
				) : null}
			</div>
			</SlideContext>
		</InspectorShell>
	);
});
