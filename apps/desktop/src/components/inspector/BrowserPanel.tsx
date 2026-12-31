import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { fadeMotionProps, FloatingPanel, paneMotionProps, useInstantMotion } from "../ContentMotion";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useActorRef, useMachine, useSelector } from "@xstate/react";
import type {
	ExtensionTabControls,
	StampedPointerEvent,
} from "@/hooks/useAgentBrowserTabs";
import type { BrowserAnnotationsApi } from "@/hooks/useBrowserAnnotations";
import { captureBrowserSelection } from "@/lib/capture-browser-selection";
import { annotationMarkersScript, annotationPickerScript, annotationTakeScript } from "@/lib/annotation-picker";
import { MAX_BROWSER_ANNOTATIONS, sanitizeCapturedElement } from "@/lib/browser-annotations";
import { detectRendererPlatform } from "@/lib/platform-shortcuts";
import { type AgentBrowserTabRecord, BROWSER_PARTITION, type BrowserSourceResult } from "@/types/api";
import { AgentCursorOverlay, type AgentSlotRect } from "../AgentBrowserLayer";
import { BrowserFocusToggle, focusStyles, useBrowserFocusKeys, type BrowserFocusControls } from "../BrowserFocus";
import { InspectorWindowContext } from "../InspectorWindow";
import { BrowserHistory } from "./BrowserHistory";
import { BrowserTabStrip } from "./BrowserTabStrip";
import { ExtensionTabCard } from "../ExtensionTabControls";
import {
	ArrowLeft, ArrowRight, ArrowSquareOut, ArrowsClockwise, ChatCircleText,
	ClockCounterClockwise, Crosshair, Robot, ShieldCheck, X,
} from "../icons";
import { Banner } from "@astryxdesign/core/Banner";
import { TextInput } from "@astryxdesign/core/TextInput";
import { ApexButton, IconButton } from "../ui";
import { BrowserAnnotationPopover } from "./BrowserAnnotationPopover";
import { browserAnnotationMachine } from "./browserAnnotationMachine";
import { browserPreviewMachine, normalizeUrl, runInPage, type WebviewElement } from "./browserPreviewMachine";

const addressStyles = stylex.create({
	panel: { containerType: 'inline-size', containerName: 'inspector' },
	popOutLabel: { display: { default: 'inline', '@container inspector (width < 560px)': 'none' } },
	previewGuest: { display: 'contents' },
	stage: { position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 },
	layer: { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 },
	field: { flex: 1, minWidth: 0 },
	control: { paddingInline: 0, backgroundColor: 'transparent', borderWidth: 0, boxShadow: 'none' },
});

function AgentSurface({ instant, children }: { instant: boolean; children: React.ReactNode }) {
	const present = useIsPresent()
	return (
		<motion.div {...stylex.props(addressStyles.layer)} inert={!present} aria-hidden={!present || undefined} {...fadeMotionProps(instant)}>
			{children}
		</motion.div>
	)
}

export interface BrowserPanelProps {
	instant?: boolean;
	browserFocus?: BrowserFocusControls;
	cwd?: string;
	navigationRequest?: { id: number; url: string };
	onNavigationRequestHandled?(id: number): void;
	platform?: NodeJS.Platform;
	home: string;
	onOpenExternal(url: string): void;
	annotations: BrowserAnnotationsApi;
	/** Agent-controlled tabs for the active session; empty hides the tab strip entirely. */
	agentTabs?: AgentBrowserTabRecord[];
	activeAgentTabId?: string | null;
	previewSelected?: boolean;
	onSelectAgentTab?(tabId: string): void;
	onCloseAgentTab?(tabId: string): void;
	onShowPreview?(): void;
	/** Reports the rectangle the always-mounted AgentBrowserLayer should cover, or null when hidden. */
	onAgentSlotRect?(rect: AgentSlotRect | null): void;
	/** Session key of the active thread, so the agent can adopt the Preview webview as its "preview" tab. */
	agentSessionKey?: string;
	/** Reports the Preview webview identity and owning session to the main process (null on teardown). */
	onPreviewContext?(
		webContentsId: number | null,
		sessionFile: string | null,
	): void;
	/** Latest agent pointer movement targeting the "preview" tab, for the cursor overlay. */
	previewPointerEvent?: StampedPointerEvent | null;
	/** User navigation on an agent tab; routed through the main process to the guest. */
	onNavigateAgentTab?(
		tabId: string,
		action: "back" | "forward" | "reload" | "url",
		url?: string,
	): void;
	/** Browser extension status and controls; extension-backed tabs render a control card instead of a webview. */
	extension?: ExtensionTabControls;
	/** Test hook: how often to poll the page for a clicked element while picking. */
	pollIntervalMs?: number;
	visible?: boolean;
	/** True while the inspector slides this pane in or out; agent slot bounds then track every frame, clipped to `slideViewport`. */
	sliding?: boolean;
	/** Element whose bounds clip the agent guest layer while `sliding`. */
	slideViewport?: HTMLElement | null;
	/** Additional clipping while the docked sidebar frame changes width. */
	shellViewport?: HTMLElement | null;
}

function sameClip(a: AgentSlotRect["clip"], b: AgentSlotRect["clip"]): boolean {
	if (!a || !b) return a === b;
	return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

export function BrowserPanel({
	browserFocus, home, cwd, navigationRequest, onNavigationRequestHandled, onOpenExternal, annotations,
	agentTabs = [], activeAgentTabId = null, previewSelected = true,
	onSelectAgentTab, onCloseAgentTab, onShowPreview, onAgentSlotRect, agentSessionKey,
	onPreviewContext, previewPointerEvent = null, onNavigateAgentTab, extension,
	pollIntervalMs = 350, visible = true, sliding = false, slideViewport = null, shellViewport = null,
	platform = detectRendererPlatform(), instant: instantProp = false,
}: BrowserPanelProps) {
	const webviewRef = useRef<WebviewElement | null>(null);
	const previewHostRef = useRef<HTMLDivElement>(null);
	const previousHome = useRef(home);
	const { popup } = useContext(InspectorWindowContext);
	const instant = useInstantMotion() || instantProp;
	const previewActorRef = useActorRef(browserPreviewMachine, { input: { home } });
	const previewSnapshot = useSelector(previewActorRef, (snapshot) => snapshot);
	const { address, currentUrl, canBack, canForward, history, previewWebContentsId } = previewSnapshot.context;
	const loading = previewSnapshot.matches({ network: "loading" });
	const domReady = previewSnapshot.matches({ dom: "ready" });
	const previewAddress = useRef<HTMLInputElement>(null);
	const historyTrigger = useRef<HTMLButtonElement>(null);
	const historyId = useId();
	const historyOpen = previewSnapshot.matches({ historyPanel: "open" });
	const isDirectArmed = previewSnapshot.matches({ selectionCapture: "armed" });
	const capturingSelection = previewSnapshot.matches({ selectionCapture: "capturingSelection" });
	const [annotationSnapshot, sendAnnotation] = useMachine(browserAnnotationMachine);
	const picking = annotationSnapshot.matches({ mode: "picking" });
	const { pendingElement, annotationText, notice } = annotationSnapshot.context;
	const annotationsRef = useRef(annotations);
	annotationsRef.current = annotations;
	const lastMarkersRef = useRef("");
	const activeAgentTab = agentTabs.find(tab => tab.tabId === activeAgentTabId) ?? null;
	const showAgentTab = !previewSelected && activeAgentTab !== null;
	const previewVisible = visible && !showAgentTab;
	useLayoutEffect(() => {
		if (previewVisible) return;
		if (historyOpen) previewActorRef.send({ type: "CLOSE_HISTORY" });
		if (picking) {
			previewActorRef.send({ type: "DISARM_SELECTION" });
			sendAnnotation({ type: "CANCEL" });
		}
	}, [previewVisible, historyOpen, picking, previewActorRef, sendAnnotation]);
	const showExtensionTab = showAgentTab && activeAgentTab?.backend === "extension";
	// Keep the guest positioned while the pane slides out after losing visibility.
	const publishAgentSlot = (visible || sliding) && showAgentTab && !showExtensionTab;
	const slideRef = useRef({ sliding, slideViewport, shellViewport });
	slideRef.current = { sliding, slideViewport, shellViewport };
	const reportAgentSlotRef = useRef<(() => void) | null>(null);
	const slotRef = useRef<HTMLDivElement | null>(null);
	const onAgentSlotRectRef = useRef(onAgentSlotRect);
	onAgentSlotRectRef.current = onAgentSlotRect;
	const lastAgentSlotRectRef = useRef<AgentSlotRect | null | undefined>(undefined);
	const onPreviewContextRef = useRef(onPreviewContext);
	onPreviewContextRef.current = onPreviewContext;
	const [addressDraft, setAddressDraft] = useState<{ tabId: string; value: string } | null>(null);
	const agentAddress = addressDraft && addressDraft.tabId === activeAgentTab?.tabId
		? addressDraft.value : activeAgentTab?.url ?? "";

	// Bind the Preview guest to the active thread so its agent can adopt it as
	// the "preview" tab; clear the binding when the panel goes away.
	useEffect(() => {
		if (previewWebContentsId === null || !agentSessionKey) return;
		onPreviewContextRef.current?.(previewWebContentsId, agentSessionKey);
		return () => onPreviewContextRef.current?.(null, null);
	}, [previewWebContentsId, agentSessionKey]);

	// The agent webviews live in the always-mounted AgentBrowserLayer, not in
	// this panel; report where the layer should overlay while an agent tab is
	// shown. Position can shift without a resize (sidebar toggle), so a slow
	// poll backs up the observer.
	useEffect(() => {
		const publish = (next: AgentSlotRect | null) => {
			const previous = lastAgentSlotRectRef.current;
			const unchanged =
				next === null
					? previous === null
					: previous !== null &&
						previous !== undefined &&
						previous.left === next.left &&
						previous.top === next.top &&
						previous.width === next.width &&
						previous.height === next.height &&
						sameClip(previous.clip, next.clip);
			if (unchanged) return;
			lastAgentSlotRectRef.current = next;
			onAgentSlotRectRef.current?.(next);
		};
		if (!publishAgentSlot) {
			publish(null);
			return;
		}
		const report = () => {
			const slot = slotRef.current;
			if (!slot) return;
			const rect = slot.getBoundingClientRect();
			const next: AgentSlotRect = {
				left: Math.round(rect.left),
				top: Math.round(rect.top),
				width: Math.round(rect.width),
				height: Math.round(rect.height),
			};
			const { sliding: isSliding, slideViewport: viewport, shellViewport: shell } = slideRef.current;
			const clip = viewport ?? shell;
			if (isSliding && clip) {
				const bounds = clip.getBoundingClientRect();
				const frame = viewport && shell?.getBoundingClientRect();
				const left = frame ? Math.max(bounds.left, frame.left) : bounds.left;
				const top = frame ? Math.max(bounds.top, frame.top) : bounds.top;
				const right = frame ? Math.min(bounds.left + bounds.width, frame.left + frame.width) : bounds.left + bounds.width;
				const bottom = frame ? Math.min(bounds.top + bounds.height, frame.top + frame.height) : bounds.top + bounds.height;
				next.clip = {
					left: Math.round(left),
					top: Math.round(top),
					width: Math.max(0, Math.round(right - left)),
					height: Math.max(0, Math.round(bottom - top)),
				};
			}
			publish(next);
		};
		reportAgentSlotRef.current = report;
		report();
		const observer =
			typeof ResizeObserver === "undefined" ? null : new ResizeObserver(report);
		if (observer && slotRef.current) observer.observe(slotRef.current);
		const slotWindow = popup ?? window;
		slotWindow.addEventListener("resize", report);
		const interval = window.setInterval(report, 400);
		return () => {
			observer?.disconnect();
			slotWindow.removeEventListener("resize", report);
			window.clearInterval(interval);
			reportAgentSlotRef.current = null;
			publish(null);
		};
	}, [popup, publishAgentSlot]);

	// While the pane slides, follow it every frame (bounded by the transition),
	// then publish the settled, unclipped rect once.
	useEffect(() => {
		if (!sliding || !publishAgentSlot) return;
		let frame = 0;
		const tick = () => {
			reportAgentSlotRef.current?.();
			frame = requestAnimationFrame(tick);
		};
		tick();
		return () => {
			cancelAnimationFrame(frame);
			reportAgentSlotRef.current?.();
		};
	}, [sliding, publishAgentSlot]);

	// Remove the guest before InspectorWindowMount moves its host. Chromium owns
	// each guest in one window and can crash if a live webview changes documents.
	useLayoutEffect(() => () => {
		webviewRef.current?.remove();
		webviewRef.current = null;
	}, [popup]);

	useEffect(() => {
		const host = previewHostRef.current;
		if (!host) return;
		const view = host.ownerDocument.createElement("webview") as WebviewElement;
		view.className = "browser-webview";
		view.setAttribute("partition", BROWSER_PARTITION);
		view.setAttribute("webpreferences", "contextIsolation=yes,sandbox=yes,nodeIntegration=no");
		const startUrl = previousHome.current === home ? previewActorRef.getSnapshot().context.currentUrl : home;
		previousHome.current = home;
		view.setAttribute("src", startUrl);
		previewActorRef.send({ type: "GUEST_MOUNTING" });
		const readNavigation = () => {
			try {
				return {
					url: view.getURL() || home,
					canBack: view.canGoBack(),
					canForward: view.canGoForward(),
				};
			} catch {
				return {};
			}
		};
		const didStart = () => previewActorRef.send({ type: "DID_START_LOADING" });
		const didStop = () =>
			previewActorRef.send({ type: "DID_STOP_LOADING", ...readNavigation() });
		// A full navigation replaces the document: the injected picker and markers
		// are gone, and annotations captured on other pages become stale.
		const didNavigate = () => {
			previewActorRef.send({ type: "DID_NAVIGATE", ...readNavigation() });
			lastMarkersRef.current = "";
			sendAnnotation({ type: "NAVIGATED" });
			try {
				annotationsRef.current.handleNavigation(view.getURL());
			} catch {
				/* webview not ready */
			}
		};
		// dom-ready is the earliest point at which executeJavaScript is legal;
		// it fires again for every subsequent document, so markers re-apply.
		const onDomReady = () => {
			lastMarkersRef.current = "";
			let webContentsId: number | null = null;
			try {
				webContentsId = view.getWebContentsId();
			} catch {
				/* guest not attached yet */
			}
			previewActorRef.send({ type: "DOM_READY", webContentsId });
		};
		view.addEventListener("dom-ready", onDomReady);
		view.addEventListener("did-start-loading", didStart);
		view.addEventListener("did-stop-loading", didStop);
		view.addEventListener("did-navigate", didNavigate);
		view.addEventListener("did-navigate-in-page", didNavigate);
		webviewRef.current = view;
		host.append(view);
		return () => {
			view.removeEventListener("dom-ready", onDomReady);
			view.removeEventListener("did-start-loading", didStart);
			view.removeEventListener("did-stop-loading", didStop);
			view.removeEventListener("did-navigate", didNavigate);
			view.removeEventListener("did-navigate-in-page", didNavigate);
			view.remove();
			webviewRef.current = null;
		};
	}, [home, popup, previewActorRef, sendAnnotation]);

	// While annotation mode is on, the picker runs inside the page; poll it for
	// the element the user clicked. Stopping cleans up the page-side listeners.
	useEffect(() => {
		const view = webviewRef.current;
		if (!previewVisible || !picking || !view || !domReady) return;
		let disposed = false;
		let inFlight = false;
		void runInPage(view, annotationPickerScript("start"));
		const interval = window.setInterval(() => {
			if (inFlight) return;
			inFlight = true;
			runInPage(view, annotationTakeScript())
				.then((payload) => {
					inFlight = false;
					if (disposed || typeof payload !== "string") return;
					let parsed: unknown;
					try {
						parsed = JSON.parse(payload);
					} catch {
						return;
					}
					const first = Array.isArray(parsed) ? parsed[0] : null;
					if (first && typeof first === "object" && "cancelled" in first && first.cancelled === true) {
						previewActorRef.send({ type: "DISARM_SELECTION" });
						sendAnnotation({ type: "CANCEL" });
						return;
					}
					const element = Array.isArray(parsed)
						? sanitizeCapturedElement(parsed[0])
						: null;
					if (!element) return;
					if (
						previewActorRef.getSnapshot().matches({ selectionCapture: "armed" }) &&
						agentSessionKey &&
						window.apex
					) {
						const owner = annotationsRef.current;
						const pageUrl = view.getURL();
						previewActorRef.send({ type: "CAPTURE_SELECTION_START" });
						sendAnnotation({ type: "CANCEL" });
						void captureBrowserSelection({ bridge: window.apex, sessionKey: agentSessionKey, tabId: "preview", pageUrl, pageTitle: view.getTitle(), cwd, element }).then(({ input, warning }) => {
							if (view.getURL() !== pageUrl || annotationsRef.current.add !== owner.add) return;
							if (owner.add(input)) owner.focusComposer?.();
							if (warning) sendAnnotation({ type: "CAPACITY_BLOCKED", notice: warning });
						}).catch(() => sendAnnotation({ type: "CAPACITY_BLOCKED", notice: "The selected page is no longer available. Select the element again." })).finally(() => previewActorRef.send({ type: "CAPTURE_SELECTION_DONE" }));
					} else sendAnnotation({ type: "ELEMENT_CAPTURED", element });
				})
				.catch(() => {
					inFlight = false;
				});
		}, pollIntervalMs);
		return () => {
			disposed = true;
			window.clearInterval(interval);
			void runInPage(view, annotationPickerScript("stop"));
		};
	}, [previewVisible, picking, pollIntervalMs, domReady, previewActorRef, sendAnnotation, agentSessionKey, cwd]);

	// Persistent numbered markers for every live annotation on the current page.
	const markers = annotations.annotations.flatMap((annotation, index) =>
		annotation.stale
			? []
			: [{ selector: annotation.element.selector, index: index + 1 }],
	);
	const markerSignature = `${currentUrl}|${markers.map((marker) => `${marker.index}:${marker.selector}`).join("|")}`;
	useEffect(() => {
		const view = webviewRef.current;
		if (
			!view ||
			!domReady ||
			loading ||
			lastMarkersRef.current === markerSignature
		)
			return;
		lastMarkersRef.current = markerSignature;
		void runInPage(view, annotationMarkersScript(markers));
	}, [markerSignature, loading, domReady]);

	const navigate = useCallback((value: string) => {
		const url = normalizeUrl(value);
		previewActorRef.send({ type: "NAVIGATE", url });
		const view = webviewRef.current;
		if (!view) return;
		if (!previewActorRef.getSnapshot().matches({ dom: "ready" })) {
			view.setAttribute("src", url);
			return;
		}
		void view.loadURL(url).catch((error: unknown) => {
			if (!String(error).includes("ERR_ABORTED"))
				console.error("Browser navigation failed", error);
		});
	}, [previewActorRef]);
	useEffect(() => {
		if (!navigationRequest || !domReady) return;
		navigate(navigationRequest.url);
		onNavigationRequestHandled?.(navigationRequest.id);
	}, [domReady, navigate, navigationRequest, onNavigationRequestHandled]);

	const capacityNotice = `Apex keeps at most ${MAX_BROWSER_ANNOTATIONS} annotations. Remove one from the composer attachment to add more.`;

	const togglePicker = (direct: boolean) => {
		const atCapacity = annotationsRef.current.atCapacity;
		const switching = picking && direct !== isDirectArmed;
		if (switching) sendAnnotation({ type: "CANCEL" });
		const arm = direct && !isDirectArmed && !atCapacity;
		previewActorRef.send({ type: arm ? "ARM_SELECTION" : "DISARM_SELECTION" });
		sendAnnotation({ type: "TOGGLE", atCapacity, capacityNotice });
	};

	const saveAnnotation = (source: BrowserSourceResult): boolean => {
		const view = webviewRef.current;
		if (!pendingElement || !annotationText.trim()) return false;
		let pageTitle = "";
		let pageUrl = currentUrl;
		try {
			pageTitle = view?.getTitle() ?? "";
			pageUrl = view?.getURL() || currentUrl;
		} catch {
			/* webview not ready */
		}
		if (
			!annotationsRef.current.add({
				comment: annotationText,
				element: pendingElement,
				source,
				pageUrl,
				pageTitle,
			})
		) {
			sendAnnotation({ type: "CAPACITY_BLOCKED", notice: capacityNotice });
			return false;
		}
		sendAnnotation({ type: "SAVED" });
		return true;
	};

	const focus = popup ? undefined : browserFocus;
	useBrowserFocusKeys(visible ? focus : undefined, !showAgentTab && (picking || Boolean(pendingElement)), () => {
		if (!showAgentTab && historyOpen) previewActorRef.send({ type: "CLOSE_HISTORY" });
		else if (!showAgentTab && (picking || pendingElement)) {
			previewActorRef.send({ type: "DISARM_SELECTION" });
			sendAnnotation({ type: "CANCEL" });
		} else focus?.send({ type: "ESCAPE" });
	});
	const toggleWidth = focus && <BrowserFocusToggle {...focus} />;
	const count = annotations.annotations.length;
	const staleCount = annotations.annotations.filter(annotation => annotation.stale).length;

	return (
		<div className={`browser-panel ${stylex.props(inspectorStyles.browserPanel, addressStyles.panel).className ?? ""}`}>
			<BrowserTabStrip
				previewAddress={previewAddress}
				instant={instant}
				agentTabs={agentTabs}
				activeAgentTabId={showAgentTab ? activeAgentTabId : null}
				onShowPreview={onShowPreview}
				onSelectAgentTab={onSelectAgentTab}
				onCloseAgentTab={onCloseAgentTab}
				extension={extension}
			/>
			<div {...stylex.props(addressStyles.stage)}>
				<motion.div className="browser-preview"
					onKeyDown={(event) => {
						if (event.key !== "Escape" || !picking || event.defaultPrevented) return;
						event.preventDefault();
						previewActorRef.send({ type: "DISARM_SELECTION" });
						sendAnnotation({ type: "CANCEL" });
					}}
					inert={showAgentTab} aria-hidden={showAgentTab || undefined}
					{...paneMotionProps(!showAgentTab, instant)}
				>
					<div className={`browser-toolbar ${stylex.props(inspectorStyles.browserToolbar, focusStyles.toolbar).className ?? ""}`}>
						<IconButton
							label="Back"
							disabled={!canBack}
							onClick={() => webviewRef.current?.goBack()}
						>
							<ArrowLeft size={14} />
						</IconButton>
						<IconButton
							label="Forward"
							disabled={!canForward}
							onClick={() => webviewRef.current?.goForward()}
						>
							<ArrowRight size={14} />
						</IconButton>
						<IconButton
							label={loading ? "Stop loading" : "Reload"}
							onClick={() =>
								loading
									? webviewRef.current?.stop()
									: webviewRef.current?.reload()
							}
						>
							{loading ? <X size={14} /> : <ArrowsClockwise size={14} />}
						</IconButton>
						<form
							className={`address-field ${stylex.props(inspectorStyles.addressField, focusStyles.address).className ?? ""}`}
							onSubmit={(event) => {
								event.preventDefault();
								navigate(address);
							}}
						>
							<ShieldCheck size={12} />
							<TextInput
								ref={previewAddress} label="Browser address" isLabelHidden aria-label="Browser address" size="sm" hasSpellCheck={false}
								containerXstyle={addressStyles.field} controlXstyle={addressStyles.control} controlClassName="text-input--embedded"
								value={address} onChange={(value) => previewActorRef.send({ type: "SET_ADDRESS", address: value })}
							/>
							<IconButton
								size="small"
								ref={historyTrigger}
								label="Browser history"
								aria-haspopup="dialog"
								aria-expanded={historyOpen}
								aria-controls={historyOpen ? historyId : undefined}
								onClick={() => previewActorRef.send({ type: "TOGGLE_HISTORY" })}
							>
								<ClockCounterClockwise size={13} />
							</IconButton>
						</form>
						<IconButton
							label={picking && isDirectArmed ? "Stop selecting" : "Select element"}
							disabled={capturingSelection || Boolean(pendingElement)}
							aria-pressed={picking && isDirectArmed}
							className={picking && isDirectArmed ? "is-active" : ""}
							onClick={() => togglePicker(true)}
						>
							<Crosshair size={15} />
						</IconButton>
						<IconButton
							className={
								(picking && !isDirectArmed) || pendingElement ? `is-active annotation-active ${stylex.props(inspectorStyles.annotationActive).className}` : ""
							}
							label={picking && !isDirectArmed ? "Stop annotating" : "Annotate page"}
							disabled={capturingSelection}
							aria-pressed={(picking && !isDirectArmed) || Boolean(pendingElement)}
							onClick={() => togglePicker(false)}
						>
							<ChatCircleText size={15} />
						</IconButton>
						<IconButton
							label="Open in default browser"
							onClick={() => onOpenExternal(currentUrl)}
						>
							<ArrowSquareOut size={14} />
						</IconButton>
						{!showAgentTab && toggleWidth}
					</div>
					<div className={[`browser-viewport ${picking ? "is-annotating" : ""}`, stylex.props(inspectorStyles.browserViewport, (picking) && inspectorStyles.browserViewportIsAnnotating).className].filter(Boolean).join(' ')}>
						<div ref={previewHostRef} {...stylex.props(addressStyles.previewGuest)} />
						<AnimatePresence initial={false}>
							{historyOpen && (
								<BrowserHistory
									key="history"
									id={historyId}
									trigger={historyTrigger}
									history={history}
									onNavigate={navigate}
									onClose={() => previewActorRef.send({ type: "CLOSE_HISTORY" })}
									onClear={() => previewActorRef.send({ type: "CLEAR_HISTORY" })}
								/>
							)}
							{picking || capturingSelection ? (
								<FloatingPanel key="hint" className={`annotation-hint ${stylex.props(inspectorStyles.annotationHint).className ?? ""}`} role="status">
									<Crosshair size={12} /> {capturingSelection ? "Preparing element preview…" : isDirectArmed ? "Click an element to attach it to chat. Escape cancels." : "Click an element in the page to comment on it"}
								</FloatingPanel>
							) : null}
							{pendingElement ? (
								<BrowserAnnotationPopover key="comment"
									element={pendingElement} cwd={cwd} index={count + 1} platform={platform}
									text={annotationText} onTextChange={(text) => sendAnnotation({ type: "SET_TEXT", text })} onSave={saveAnnotation}
									onCancel={() => sendAnnotation({ type: "CANCEL" })}
									onRequestSend={() => annotationsRef.current.requestSend()}
								/>
							) : null}
							{count ? (
								<FloatingPanel key="count" className={`annotation-count ${stylex.props(inspectorStyles.annotationCount).className ?? ""}`}>
									<ChatCircleText size={12} /> {count} of {MAX_BROWSER_ANNOTATIONS}{" "}
									annotation{count === 1 ? "" : "s"}
									{staleCount ? ` · ${staleCount} from earlier pages` : ""}
								</FloatingPanel>
							) : null}
							{notice ? (
								<FloatingPanel key="warning" {...stylex.props(inspectorStyles.annotationNoticePosition)}>
									<Banner xstyle={[inspectorStyles.annotationNotice]} status="warning" role="alert" className="annotation-notice" title={notice} />
								</FloatingPanel>
							) : null}
						</AnimatePresence>
						<AgentCursorOverlay pointerEvent={previewPointerEvent} />
					</div>
				</motion.div>
				<AnimatePresence initial={false}>
					{showAgentTab && activeAgentTab && (
						<AgentSurface key={showExtensionTab ? activeAgentTab.tabId : 'embedded'} instant={instant}>
							{showExtensionTab && extension ? (
								<div className={`browser-agent-area browser-agent-area--extension ${stylex.props(inspectorStyles.browserAgentArea, inspectorStyles.browserAgentAreaExtension).className ?? ""}`}>
									{focus?.active && toggleWidth}
									<ExtensionTabCard tab={activeAgentTab} extension={extension} />
								</div>
							) : (
								<div className={`browser-agent-area ${stylex.props(inspectorStyles.browserAgentArea).className ?? ""}`}>
									<div className={`browser-agent-urlbar ${stylex.props(inspectorStyles.browserAgentUrlbar, focusStyles.toolbar).className ?? ""}`}>
										<IconButton
											label="Back"
											disabled={!activeAgentTab.canGoBack}
											onClick={() => onNavigateAgentTab?.(activeAgentTab.tabId, "back")}
										>
											<ArrowLeft size={14} />
										</IconButton>
										<IconButton
											label="Forward"
											disabled={!activeAgentTab.canGoForward}
											onClick={() =>
												onNavigateAgentTab?.(activeAgentTab.tabId, "forward")
											}
										>
											<ArrowRight size={14} />
										</IconButton>
										<IconButton
											label="Reload"
											onClick={() =>
												onNavigateAgentTab?.(activeAgentTab.tabId, "reload")
											}
										>
											<ArrowsClockwise size={14} />
										</IconButton>
										<form
											className={`address-field ${stylex.props(inspectorStyles.addressField, focusStyles.address).className ?? ""}`}
											onSubmit={(event) => {
												event.preventDefault();
												setAddressDraft(null);
												onNavigateAgentTab?.(
													activeAgentTab.tabId,
													"url",
													normalizeUrl(agentAddress),
												);
											}}
										>
											<Robot size={12} aria-hidden />
											<TextInput
												label="Agent tab address" isLabelHidden aria-label="Agent tab address" size="sm" hasSpellCheck={false}
												containerXstyle={addressStyles.field} controlXstyle={addressStyles.control} controlClassName="text-input--embedded"
												value={agentAddress}
												onChange={(value) => setAddressDraft({ tabId: activeAgentTab.tabId, value })}
												onBlur={() => setAddressDraft(null)}
											/>
										</form>
										{!activeAgentTab.attached ? <em>connecting…</em> : null}
										{extension?.status?.connected ? (
											<ApexButton
												compact
												variant="quiet"
												icon={<ArrowSquareOut size={13} />}
												label="Pop out to Browser"
												className="browser-pop-out"
												xstyle={inspectorStyles.browserPopOut}
												data-testid="browser-pop-out-button"
												title="Move this tab into your browser, where the agent keeps driving it"
												onClick={() => extension.popOut(activeAgentTab)}
											>
												<span {...stylex.props(addressStyles.popOutLabel)}>Pop out to Browser</span>
											</ApexButton>
										) : null}
										{toggleWidth}
									</div>
									<div
										className={`browser-agent-slot ${stylex.props(inspectorStyles.browserAgentSlot).className ?? ""}`}
										ref={slotRef}
										aria-label="Agent-controlled browser tab"
									/>
								</div>
							)}
						</AgentSurface>
					)}
				</AnimatePresence>
			</div>
		</div>
	);
}
