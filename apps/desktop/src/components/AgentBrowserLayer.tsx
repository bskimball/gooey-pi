import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { createElement, memo, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { paneMotionProps, useInstantMotion } from "./ContentMotion";
import { InspectorWindowContext } from "./InspectorWindow";
import type { StampedPointerEvent } from "@/hooks/useAgentBrowserTabs";
import { type AgentBrowserTabRecord, BROWSER_PARTITION } from "@/types/api";

export interface AgentSlotRect {
	left: number;
	top: number;
	width: number;
	height: number;
	/**
	 * Presentation-only viewport (same coordinate space) the layer must not paint
	 * outside. Set only while the inspector slides the Browser pane in or out.
	 */
	clip?: { left: number; top: number; width: number; height: number };
}

/** CSS clip-path that limits `rect` to its `clip` viewport, or undefined when unclipped. */
export function agentSlotClipPath(rect: AgentSlotRect): string | undefined {
	const { clip } = rect;
	if (!clip) return undefined;
	const top = Math.max(0, clip.top - rect.top);
	const left = Math.max(0, clip.left - rect.left);
	const right = Math.max(0, rect.left + rect.width - (clip.left + clip.width));
	const bottom = Math.max(0, rect.top + rect.height - (clip.top + clip.height));
	return `inset(${top}px ${right}px ${bottom}px ${left}px)`;
}

type AgentWebviewElement = HTMLElement & {
	getWebContentsId(): number;
	addEventListener(type: string, listener: EventListener): void;
	removeEventListener(type: string, listener: EventListener): void;
};

interface AgentBrowserLayerProps {
	instant?: boolean;
	tabs: AgentBrowserTabRecord[];
	visibleTabId: string | null;
	interactive?: boolean;
	rect: AgentSlotRect | null;
	pointerEvent: StampedPointerEvent | null;
	onAttach(tabId: string, webContentsId: number): void;
}

const CURSOR_EASING = "cubic-bezier(.32,.72,.35,1)";
const CURSOR_IDLE_MS = 3_500;
const TRAIL_EXIT_MS = 144;
const CLICK_RING_MS = 252;

const cursorStyles = stylex.create({
	active: { opacity: 1 },
	instant: { transition: "none" },
	trail: {
		stroke: "var(--annotation)",
		strokeWidth: "2.5px",
		strokeLinecap: "round",
		strokeDasharray: "16 110",
		opacity: 0,
	},
});

/**
 * Hosts one webview guest per agent browser tab, for every session. This
 * layer stays mounted at the app shell so guests survive inspector and view
 * switches while the agent drives them; unmounting a webview destroys its
 * page. It is positioned over the Browser panel's slot when that panel shows
 * an agent tab, and kept laid out but invisible otherwise (display:none would
 * tear down the guest). Tabs driven through the browser extension have no
 * guest here.
 */
export const AgentBrowserLayer = memo(function AgentBrowserLayer(props: AgentBrowserLayerProps) {
	const { popup } = useContext(InspectorWindowContext);
	const [moved, setMoved] = useState<ReadonlySet<string>>(() => new Set());
	const activeId = props.visibleTabId;
	useEffect(() => {
		if (!popup) {
			if (moved.size) setMoved(new Set());
		} else if (activeId && !moved.has(activeId)) {
			// Keep background guests in their original window while other sessions are running.
			setMoved(new Set([...moved, activeId]));
		}
	}, [popup, activeId, moved]);
	const floating = popup && !popup.closed;
	const inPopup = floating && activeId !== null && moved.has(activeId);
	return <>
		<GuestLayer {...props} tabs={floating ? props.tabs.filter((tab) => !moved.has(tab.tabId)) : props.tabs} rect={floating ? null : props.rect} />
		{floating && createPortal(
			<GuestLayer {...props} tabs={props.tabs.filter((tab) => moved.has(tab.tabId))} rect={inPopup ? props.rect : null} />,
			popup.document.body,
		)}
	</>;
});

function GuestLayer({
	instant: instantProp,
	tabs,
	visibleTabId,
	interactive = true,
	rect,
	pointerEvent,
	onAttach,
}: AgentBrowserLayerProps) {
	const instant = useInstantMotion() || Boolean(instantProp);
	// When hidden (rect === null), leave style undefined so CSS parks the layer
	// off-screen at 1024x700 with visibility:visible — Chromium still paints the
	// webview in the background so hidden screenshots and DOM reads succeed.
	const style = rect
		? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, clipPath: agentSlotClipPath(rect), pointerEvents: interactive ? undefined : 'none' as const }
		: undefined;
	return (
		<div
			className={[`agent-browser-layer ${rect ? "is-visible" : ""}`, stylex.props(inspectorStyles.agentBrowserLayer, (rect) && inspectorStyles.agentBrowserLayerIsVisible).className].filter(Boolean).join(' ')}
			style={style}
			inert={!rect || !interactive}
			aria-hidden={!rect || !interactive || undefined}
		>
			{/* Extension-backed tabs live in the user's Chrome; only in-app tabs need a guest. */}
			{tabs
				.filter((tab) => tab.backend !== "extension")
				.map((tab) => (
					<AgentTabView
						instant={instant}
						key={tab.tabId}
						tabId={tab.tabId}
						visible={rect !== null && tab.tabId === visibleTabId}
						pointerEvent={
							pointerEvent?.tabId === tab.tabId ? pointerEvent : null
						}
						onAttach={onAttach}
					/>
				))}
		</div>
	);
}

interface AgentTabViewProps {
	instant: boolean;
	tabId: string;
	visible: boolean;
	pointerEvent: StampedPointerEvent | null;
	onAttach(tabId: string, webContentsId: number): void;
}

/** Shared by agent tabs and the user's Preview webview. */
export function AgentCursorOverlay({
	pointerEvent,
}: {
	pointerEvent: StampedPointerEvent | null;
}) {
	const cursorRef = useRef<HTMLDivElement | null>(null);
	const trailRef = useRef<SVGLineElement | null>(null);
	const ringRef = useRef<HTMLDivElement | null>(null);
	const travelRef = useRef<Animation[]>([]);
	const instant = useInstantMotion();
	const [idleSeq, setIdleSeq] = useState<number | null>(null);
	const activeSeq = pointerEvent?.seq === idleSeq ? undefined : pointerEvent?.seq;
	const from = pointerEvent?.from;
	const to = pointerEvent?.to;
	const destination = to && `translate(${to.x}px, ${to.y}px)`;

	// Read the current motion preference without replaying an old click when it changes.
	const play = useEffectEvent(() => {
		const cursor = cursorRef.current;
		const trail = trailRef.current;
		const ring = ringRef.current;
		if (!pointerEvent || !cursor || typeof cursor.animate !== "function") return;
		const { durationMs } = pointerEvent;
		if (from && trail) {
			const glide = cursor.animate(
				[
					{ transform: `translate(${from.x}px, ${from.y}px)` },
					{ transform: destination },
				],
				{ duration: durationMs, easing: CURSOR_EASING },
			);
			// On a 100-unit path, keep the leading edge of the 16-unit dash at the tip.
			const duration = durationMs + TRAIL_EXIT_MS;
			const dash = trail.animate(
				[
					{ strokeDashoffset: 16, opacity: 0.5, easing: CURSOR_EASING },
					{ strokeDashoffset: -84, opacity: 0.8, offset: durationMs / duration },
					{ strokeDashoffset: -100, opacity: 0 },
				],
				{ duration },
			);
			travelRef.current = [glide, dash];
		}
		return ring?.animate(
			[
				{ transform: "translate(-50%, -50%) scale(.56)", opacity: 0.9 },
				{ transform: `translate(-50%, -50%) scale(${instant ? ".56" : ".65"})`, opacity: 0 },
			],
			{ duration: CLICK_RING_MS, delay: durationMs },
		);
	});

	useLayoutEffect(() => {
		if (activeSeq === undefined) return;
		const ring = play();
		const timer = window.setTimeout(() => setIdleSeq(activeSeq), CURSOR_IDLE_MS);
		return () => {
			window.clearTimeout(timer);
			ring?.cancel();
		};
	}, [activeSeq]);

	// Enabling reduced motion mid-glide stops both moving elements but preserves click timing.
	useLayoutEffect(() => () => {
		for (const animation of travelRef.current) animation.cancel();
		travelRef.current = [];
	}, [activeSeq, instant]);

	if (!pointerEvent || !to) return null;
	const active = activeSeq !== undefined;
	return (
		<div className={`agent-cursor-layer ${stylex.props(inspectorStyles.agentCursorLayer).className ?? ""}`} aria-hidden>
			{active && !instant && from && pointerEvent.durationMs > 0 && (
				<svg className={`agent-cursor-trail ${stylex.props(inspectorStyles.agentCursorTrail).className ?? ""}`} aria-hidden="true">
					<line ref={trailRef} pathLength={100} x1={from.x} y1={from.y} x2={to.x} y2={to.y}
						className={`agent-cursor-trail__line ${stylex.props(cursorStyles.trail).className ?? ""}`} />
				</svg>
			)}
			{active && pointerEvent.action === "click" && (
				<div ref={ringRef} className="agent-cursor-ripple" style={{ left: to.x, top: to.y }} />
			)}
			<div ref={cursorRef} style={{ transform: destination }}
				className={`agent-cursor ${stylex.props(inspectorStyles.agentCursor, active && cursorStyles.active, (active || instant) && cursorStyles.instant).className ?? ""}`}>
				<svg
					className={`agent-cursor__arrow ${stylex.props(inspectorStyles.agentCursorArrow).className ?? ""}`}
					viewBox="0 0 20 22"
					width="20"
					height="22"
					aria-hidden="true"
				>
					<path d="M4 1.4 L4 17.2 L8.1 13.6 L10.7 19.6 L13.5 18.4 L10.9 12.5 L16.3 12.5 Z" />
				</svg>
			</div>
		</div>
	);
}

const AgentTabView = memo(function AgentTabView({
	instant,
	tabId,
	visible,
	pointerEvent,
	onAttach,
}: AgentTabViewProps) {
	const viewRef = useRef<AgentWebviewElement | null>(null);
	const reportedRef = useRef(false);
	const onAttachRef = useRef(onAttach);
	onAttachRef.current = onAttach;

	useEffect(() => {
		const view = viewRef.current;
		if (!view) return;
		// dom-ready is the earliest point where getWebContentsId is valid; it
		// fires again per document, so report only once per mounted guest.
		const report = () => {
			if (reportedRef.current) return;
			try {
				const webContentsId = view.getWebContentsId();
				reportedRef.current = true;
				onAttachRef.current(tabId, webContentsId);
			} catch {
				/* guest not attached yet; a later dom-ready will report */
			}
		};
		view.addEventListener("dom-ready", report);
		return () => view.removeEventListener("dom-ready", report);
	}, [tabId]);

	// src stays about:blank permanently: the main process drives all navigation,
	// and rewriting src on re-render would reload the guest.
	// Keep opacity at 1 when off-screen so Chromium continues painting hidden tabs.
	return (
		<motion.div
			inert={!visible}
			aria-hidden={!visible || undefined}
			{...(visible ? paneMotionProps(true, instant) : { initial: false, animate: { opacity: 1 } })}
			className={[`agent-browser-tab ${visible ? "is-visible" : ""}`, stylex.props(inspectorStyles.agentBrowserTab, visible && inspectorStyles.agentBrowserTabIsVisible).className].filter(Boolean).join(' ')}
		>
			{createElement("webview" as never, {
				ref: (node: AgentWebviewElement | null) => {
					viewRef.current = node;
				},
				src: "about:blank",
				className: "browser-webview",
				partition: BROWSER_PARTITION,
				webpreferences: "contextIsolation=yes,sandbox=yes,nodeIntegration=no",
			})}
			<AgentCursorOverlay pointerEvent={pointerEvent} />
		</motion.div>
	);
});
