import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { createContext, lazy, memo, type ReactNode, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AnimationPlaybackControls, AnimatePresence, animate, motion, useIsPresent } from "motion/react";
import { pathToFileUrl } from "@/lib/desktop-actions";
import type {
	ExtensionTabControls,
	StampedPointerEvent,
} from "@/hooks/useAgentBrowserTabs";
import type { BrowserAnnotationsApi } from "@/hooks/useBrowserAnnotations";
import type { DesignWorkspaceApi } from "@/hooks/useDesignWorkspace";
import type { WidgetWorkspaceApi } from "@/hooks/useWidgetWorkspace";
import type {
	ApexModelDescriptor,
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
import { focusStyles, type BrowserFocusControls } from "./BrowserFocus";
import { ArrowSquareOut, ArrowsInSimple, ArrowsOutSimple, SidebarRight } from "./icons";
import { BrowserPanel } from "./inspector/BrowserPanel";
import { ChangesPanel } from "./inspector/ChangesPanel";
import { DesignPanel } from "./inspector/design/DesignPanel";

const WidgetsPanel = lazy(() =>
	import("./inspector/WidgetsPanel").then((module) => ({ default: module.WidgetsPanel })),
);
import { useActorRef } from "@xstate/react";
import { EditorPanel, type EditorSelectionContext } from "./inspector/EditorPanel";
import { editorPanelMachine, type EditorActions, type EditorActor, type EditorRequest } from "./inspector/editorPanelMachine";
import { FilesPanel, type FilesPanelViewState } from "./inspector/FilesPanel";
import { SpecialistsPanel } from "./inspector/SpecialistsPanel";
import { SummaryPanel } from "./inspector/SummaryPanel";
import { createReadinessSelector } from "./inspector/readiness";
import { createSessionSummarySelector } from "./inspector/session-summary";
import { inspectorTabs } from "./inspector/tabs";
import { IconButton } from "./ui";
import { InspectorTabStrip } from "./inspector/InspectorTabStrip";
import { initialInspectorTabs, reduceInspectorTabs } from "@/hooks/inspectorTabsMachine";
import { type DetachedTabPopups, InspectorTabWindow } from "./InspectorWindow";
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
	detachedTabs?: readonly InspectorTab[];
	detachedPopups?: DetachedTabPopups;
	onTabChange(tab: InspectorTab): void;
	onCloseTab?(tab: InspectorTab): void;
	onDetachTab?(tab: InspectorTab): void;
	onDockTab?(tab: InspectorTab): void;
	onClose(): void;
	selectedSpecialistId: string | null;
	onSelectSpecialist(id: string): void;
	models?: readonly ApexModelDescriptor[];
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
	loading?: boolean;
	git: GitStatus;
	automations: AutomationScheduleRecord[];
	onOpenAutomation(id: string): void;
	browserHome: string;
	browserNavigationRequest?: { id: number; url: string };
	onBrowserNavigationRequestHandled?(id: number): void;
	browserAnnotations: BrowserAnnotationsApi;
	design?: DesignWorkspaceApi;
	widgets?: WidgetWorkspaceApi;
	onWidgetFeedback?(text: string): void;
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
	resizeHandle?: ReactNode;
	visible?: boolean;
	instantShell?: boolean;
	onShellMotionComplete?(): void;
	expanded?: boolean;
	onToggleExpanded?(): void;
	browserFocus?: BrowserFocusControls;
	browserActive?: boolean;
}


const SLIDE_TRANSITION = { duration: 0.15, ease: [0.23, 1, 0.32, 1] as const };
const slideOffset = (dir: number) => `${dir * 100}%`;
const EMPTY_DETACHED_TABS: readonly InspectorTab[] = [];
const EMPTY_DETACHED_POPUPS: DetachedTabPopups = {};

const slideStyles = stylex.create({
	viewport: { position: "relative" },
	browserLeaving: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
});

/** Direction of the latest tab change in visible order (+1 = toward the right). */
interface SlideNav { tab: InspectorTab; dir: -1 | 0 | 1; instant: boolean; seq: number }
const SlideContext = createContext<SlideNav>({ tab: "summary", dir: 0, instant: true, seq: 0 });

/**
 * One non-browser docked panel slot. Exiting copies read the live direction
 * from context so a rapid reversal exits the correct way, and turn inert the
 * moment they stop being the selected panel.
 */
function SlidePane({
	tab,
	onSlotMount,
	onSlotUnmount,
}: {
	tab: InspectorTab;
	onSlotMount(tab: InspectorTab, node: HTMLDivElement): void;
	onSlotUnmount(tab: InspectorTab, node: HTMLDivElement): void;
}) {
	const isPresent = useIsPresent();
	const { dir, instant } = useContext(SlideContext);
	const mountedRef = useRef<HTMLDivElement | null>(null);
	const bindRef = useCallback((node: HTMLDivElement | null) => {
		if (node) {
			mountedRef.current = node;
			onSlotMount(tab, node);
		} else if (mountedRef.current) {
			onSlotUnmount(tab, mountedRef.current);
			mountedRef.current = null;
		}
	}, [tab, onSlotMount, onSlotUnmount]);
	return (
		<motion.div
			ref={bindRef}
			{...stylex.props(inspectorStyles.inspectorPanelMotion)}
			inert={!isPresent}
			aria-hidden={isPresent ? undefined : true}
			initial={instant || dir === 0 ? false : { x: slideOffset(dir) }}
			animate={{ x: "0%" }}
			exit={instant ? { x: "0%", opacity: 0, transition: { duration: 0 } } : { x: slideOffset(-dir) }}
			transition={instant ? { duration: 0 } : SLIDE_TRANSITION}
		/>
	);
}

/** App supplies a stable transcript snapshot for Overview and Agents between tool or turn updates. */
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
	detachedTabs = EMPTY_DETACHED_TABS,
	detachedPopups = EMPTY_DETACHED_POPUPS,
	onTabChange,
	onCloseTab,
	onDetachTab,
	onDockTab,
	onClose,
	selectedSpecialistId,
	onSelectSpecialist,
	harness,
	project,
	cwd,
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
	resizeHandle,
	visible = true,
	instantShell = false,
	onShellMotionComplete,
	expanded = false,
	onToggleExpanded,
	browserFocus,
	browserActive = false,
	platform = "darwin",
	homeDir,
	models,
	trackedSpecialists,
}: InspectorProps & { editor: EditorActor }) {
	const editorHarness = project?.harness ?? harness ?? "pi";
	// Standalone inspectors control only the selection. Keep their strip in sync
	// on the same render, including when a story changes activeTab externally.
	const [localTabs, setLocalTabs] = useState(initialInspectorTabs);
	const controlled = controlledTabs !== undefined && onCloseTab !== undefined;
	let local = localTabs;
	if (!controlled && local.context.activeTab !== activeTab) {
		local = reduceInspectorTabs(local, { type: "select", tab: activeTab });
		setLocalTabs(local);
	}
	const openTabs = controlled ? controlledTabs : local.context.openTabs;
	const hasDockedTabs = openTabs.length > 0;
	const dockedVisible = visible && hasDockedTabs;
	const closeTab = (tab: InspectorTab) => {
		if (controlled) return onCloseTab(tab);
		const next = reduceInspectorTabs(local, { type: "close", tab });
		setLocalTabs(next);
		if (next.context.activeTab !== activeTab) onTabChange(next.context.activeTab);
	};
	const browserDetached = Boolean(detachedPopups.browser);
	const [browserVisited, setBrowserVisited] = useState(activeTab === "browser" || browserDetached);
	useEffect(() => {
		if ((hasDockedTabs && activeTab === "browser") || browserDetached) setBrowserVisited(true);
	}, [activeTab, browserDetached, hasDockedTabs]);
	const reducedMotion = useInstantMotion();
	const [shellViewport, setShellViewport] = useState<HTMLDivElement | null>(null);
	const [shellAnimating, setShellAnimating] = useState(false);
	const [shellSettledVisible, setShellSettledVisible] = useState(dockedVisible);
	const filesViewState = useRef(new Map<string, FilesPanelViewState>());
	const shellVisibleRef = useRef(dockedVisible);
	shellVisibleRef.current = dockedVisible;
	const shellSliding = !reducedMotion && !instantShell && (shellAnimating || shellSettledVisible !== dockedVisible);
	const startShellMotion = useCallback(() => setShellAnimating(true), []);
	const completeShellMotion = useCallback(() => {
		setShellAnimating(false);
		setShellSettledVisible(shellVisibleRef.current);
		onShellMotionComplete?.();
	}, [onShellMotionComplete]);
	// Keyboard tab moves and detach/dock transitions switch instantly; pointer moves slide.
	const keyboardNavRef = useRef(false);
	const detachedSignature = detachedTabs.join(",");
	const [prevDetachedSignature, setPrevDetachedSignature] = useState(detachedSignature);
	const detachmentChanged = prevDetachedSignature !== detachedSignature;
	if (detachmentChanged) setPrevDetachedSignature(detachedSignature);
	const [nav, setNav] = useState<SlideNav>({ tab: activeTab, dir: 0, instant: true, seq: 0 });
	const [exitingTabs, setExitingTabs] = useState<readonly InspectorTab[]>([]);
	let slideNav = nav;
	if (nav.tab !== activeTab) {
		// A closed selection always falls back to its left neighbor.
		const previous = openTabs.indexOf(nav.tab);
		const dir = previous >= 0 && openTabs.indexOf(activeTab) > previous ? 1 : -1;
		const instantMove = reducedMotion || instantShell || keyboardNavRef.current || detachmentChanged;
		slideNav = { tab: activeTab, dir, instant: instantMove, seq: nav.seq + 1 };
		setNav(slideNav);
		if (!instantMove && nav.tab !== "browser" && !detachedPopups[nav.tab]) {
			setExitingTabs((current) => current.includes(nav.tab) ? current : [...current, nav.tab]);
		} else if (exitingTabs.length > 0) {
			setExitingTabs([]);
		}
	}
	if (reducedMotion && !slideNav.instant) slideNav = { ...slideNav, instant: true };
	const clearExitingTabs = useCallback(() => {
		setExitingTabs((current) => current.length > 0 ? [] : current);
	}, []);
	// Cleared after commit (not during render) so StrictMode double renders agree.
	useEffect(() => { keyboardNavRef.current = false; }, [nav.tab]);
	const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
	const dockSlotRefs = useRef(new Map<InspectorTab, HTMLDivElement>());
	const handleSlotMount = useCallback((tab: InspectorTab, node: HTMLDivElement) => {
		dockSlotRefs.current.set(tab, node);
	}, []);
	const handleSlotUnmount = useCallback((tab: InspectorTab, node: HTMLDivElement) => {
		if (dockSlotRefs.current.get(tab) === node) dockSlotRefs.current.delete(tab);
	}, []);
	const browserPaneRef = useRef<HTMLDivElement | null>(null);
	const browserAnimRef = useRef<AnimationPlaybackControls | null>(null);
	const browserSelected = hasDockedTabs && activeTab === "browser" && !browserDetached;
	const browserWasActiveRef = useRef(browserSelected);
	const [browserSliding, setBrowserSliding] = useState(false);
	// The Browser pane is never remounted: slide the persistent element itself when docked.
	useLayoutEffect(() => {
		if (browserWasActiveRef.current === browserSelected) return;
		browserWasActiveRef.current = browserSelected;
		const pane = browserPaneRef.current;
		const running = browserAnimRef.current;
		running?.stop();
		browserAnimRef.current = null;
		if (!pane) return;
		if (slideNav.instant || slideNav.dir === 0 || browserDetached) {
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
	}, [browserDetached, browserSelected, slideNav]);
	useEffect(() => () => browserAnimRef.current?.stop(), []);
	const [selectSummary] = useState(createSessionSummarySelector);
	const rawSummary = useMemo(() => selectSummary(messages), [messages, selectSummary]);
	const summary = useMemo(() => {
		const specialists = reconcileSpecialists(rawSummary.specialists, trackedSpecialists);
		return specialists === rawSummary.specialists ? rawSummary : { ...rawSummary, specialists };
	}, [rawSummary, trackedSpecialists]);
	const [selectReadiness] = useState(createReadinessSelector);
	const readiness = useMemo(() => selectReadiness(messages), [messages, selectReadiness]);
	const counts: Partial<Record<InspectorTab, number>> = { changes: git.files.length, specialists: summary.specialists.length, design: design?.pins.length, widgets: widgets?.widgets.length };
	const handleOpenFile = useCallback(
		(path: string) => onOpenExternal(pathToFileUrl(path)),
		[onOpenExternal],
	);
	const activeTabMeta = inspectorTabs.find((entry) => entry.id === activeTab);
	const dockKey = slideNav.seq + (hasDockedTabs ? 100000 : 0);
	const browserMounted = browserSelected || browserVisited || browserDetached;

	const renderTabPanel = (tab: InspectorTab): ReactNode => {
		switch (tab) {
			case "summary":
				return (
					<div className={`inspector-scroll scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.inspectorScroll).className ?? ""}`}>
						<SummaryPanel
							runtime={runtime}
							harness={harness}
							behaviorMode={behaviorMode}
							cwd={cwd}
							sessionKey={agentSessionKey}
							loading={loading || exitingTabs.includes("summary")}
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
				);
			case "specialists":
				return (
					<SpecialistsPanel
						key={agentSessionKey ?? "no-session"}
						cwd={cwd}
						messages={messages}
						models={models}
						trackedSpecialists={trackedSpecialists}
						selectedId={selectedSpecialistId}
						onSelect={onSelectSpecialist}
						homeDir={homeDir}
						sessionKey={agentSessionKey}
					/>
				);
			case "changes":
				return (
					<ChangesPanel
						repositories={project?.repositories}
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
				);
			case "files":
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
						onPathRenamed={(event) => editor.send({ type: "PATH_RENAMED", ...event })}
						onPathDeleted={(event) => editor.send({ type: "PATH_DELETED", ...event })}
					/>
				);
			case "editor":
				return (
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
				);
			case "design":
				return design ? (
					<DesignPanel
						design={design}
						onRevealPath={onRevealPath}
					/>
				) : null;
			case "widgets":
				return widgets ? (
					<Suspense fallback={null}>
						<WidgetsPanel
							widgets={widgets}
							onWidgetFeedback={onWidgetFeedback}
						/>
					</Suspense>
				) : null;
			case "browser":
				return (
					<BrowserPanel
						browserFocus={browserDetached ? undefined : browserFocus}
						visible={browserDetached || (dockedVisible && browserSelected)}
						sliding={!browserDetached && ((dockedVisible && browserSliding) || (browserSelected && shellSliding))}
						slideViewport={browserDetached ? null : bodyEl}
						shellViewport={browserDetached || overlay ? undefined : shellViewport}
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
				);
		}
	};

	const shouldMountTab = (tab: InspectorTab): boolean => {
		if (detachedPopups[tab]) return true;
		if (tab === "browser") return browserMounted;
		if (hasDockedTabs && activeTab === tab) return true;
		return exitingTabs.includes(tab);
	};

	return (
		<>
			<InspectorShell visible={dockedVisible} overlay={overlay} onClose={onClose} label="Session inspector" instant={instantShell} onMotionStart={startShellMotion} onMotionComplete={completeShellMotion} viewportRef={setShellViewport}>
				{resizeHandle}
				<div
					className={`inspector__tabs ${stylex.props(inspectorStyles.inspectorTabs, [responsiveStyles.inspectorTabs, responsiveLayoutStyles.inspectorTabs], browserFocus?.active && focusStyles.hidden).className ?? ""}`}
				>
					<InspectorTabStrip
						openTabs={openTabs}
						detachedTabs={detachedTabs}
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
						onDetach={onDetachTab}
					/>
					{onDetachTab && hasDockedTabs && activeTabMeta ? (
						<IconButton
							xstyle={inspectorStyles.inspectorHeaderButton}
							label={`Detach ${activeTabMeta.label} tab`}
							onClick={() => onDetachTab(activeTab)}
						>
							<ArrowSquareOut size={16} />
						</IconButton>
					) : null}
					{onToggleExpanded ? <IconButton xstyle={inspectorStyles.inspectorHeaderButton} label={expanded ? "Restore inspector width" : "Expand inspector"} onClick={onToggleExpanded}>{expanded ? <ArrowsInSimple size={16} /> : <ArrowsOutSimple size={16} />}</IconButton> : null}
					{overlay ? <IconButton xstyle={inspectorStyles.inspectorHeaderButton} label="Close inspector" onClick={onClose}>
						<SidebarRight size={16} />
					</IconButton> : null}
				</div>
				<SlideContext value={slideNav}>
					<div
						ref={setBodyEl}
						id={hasDockedTabs ? `inspector-panel-${activeTab}` : undefined}
						className={`inspector__body ${stylex.props(inspectorStyles.inspectorBody, slideStyles.viewport).className ?? ""}`}
						role="tabpanel"
						aria-labelledby={hasDockedTabs ? `inspector-tab-${activeTab}` : undefined}
						tabIndex={0}
					>
						<AnimatePresence initial={false} mode="popLayout" onExitComplete={clearExitingTabs}>
							{hasDockedTabs && activeTab !== "browser" ? (
								<SlidePane
									key={activeTab}
									tab={activeTab}
									onSlotMount={handleSlotMount}
									onSlotUnmount={handleSlotUnmount}
								/>
							) : null}
						</AnimatePresence>
						{browserMounted ? (
							<div
								ref={browserPaneRef}
								className={`inspector__browser-panel ${stylex.props(inspectorStyles.inspectorBrowserPanel, !browserSelected && browserSliding && slideStyles.browserLeaving).className ?? ""}`}
								hidden={!browserSelected && !browserSliding}
								inert={!browserSelected}
								aria-hidden={browserSelected ? undefined : true}
							/>
						) : null}
					</div>
				</SlideContext>
			</InspectorShell>
			{inspectorTabs.map(({ id, label, Icon }) => {
				if (!shouldMountTab(id)) return null;
				const popup = detachedPopups[id] ?? null;
				return (
					<InspectorTabWindow
						key={id}
						tab={id}
						label={label}
						icon={<Icon size={16} aria-hidden="true" />}
						count={counts[id]}
						browserActive={id === "browser" ? browserActive : undefined}
						popup={popup}
						getDockTarget={() => id === "browser" ? browserPaneRef.current : dockSlotRefs.current.get(id) ?? null}
						dockKey={dockKey}
						onDock={onDockTab ? () => onDockTab(id) : undefined}
					>
						{renderTabPanel(id)}
					</InspectorTabWindow>
				);
			})}
		</>
	);
});
