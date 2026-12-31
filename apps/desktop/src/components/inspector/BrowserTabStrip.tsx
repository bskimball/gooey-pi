import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { useId, useLayoutEffect, useRef, type RefObject } from "react";
import { AnimatePresence, frame, motion } from "motion/react";
import type { AgentBrowserTabRecord } from "@/types/api";
import { AnimatedTab, Reveal } from "../ContentMotion";
import { scrollTabStrip, useHorizontalTabStrip } from "../useHorizontalTabStrip";
import { ApexButton, IconButton } from "../ui";
import { ExtensionStatusIndicator } from "../ExtensionTabControls";
import { Globe, Robot, X } from "../icons";
import type { BrowserPanelProps } from "./BrowserPanel";

const styles = stylex.create({
	strip: { position: 'relative', scrollbarWidth: 'none', overflowY: 'hidden' },
	tab: { position: 'relative', flexShrink: 0 },
	agent: { paddingLeft: 0, paddingRight: 4, gap: 0 },
	select: {
		flexGrow: 1, minWidth: 0, height: '100%', minHeight: 0, paddingInline: 7,
		paddingBlock: 0, fontSize: 'inherit', color: 'inherit', gap: 5, backgroundColor: 'transparent',
	},
	close: { width: 18, minWidth: 18, height: 18, minHeight: 0, flexShrink: 0, padding: 0, color: 'var(--text-tertiary)' },
	marker: { position: 'absolute', bottom: 0, left: 7, right: 7, height: 2, borderRadius: 2, backgroundColor: 'var(--apex)', pointerEvents: 'none' },
});

function agentTabLabel(tab: AgentBrowserTabRecord): string {
	if (tab.title) return tab.title;
	try {
		const host = new URL(tab.url).hostname;
		if (host) return host;
	} catch {
		/* about:blank and friends */
	}
	return "New tab";
}

type Props = Pick<BrowserPanelProps, "agentTabs" | "activeAgentTabId" | "onShowPreview" | "onSelectAgentTab" | "onCloseAgentTab" | "extension"> & {
	instant: boolean;
	previewAddress: RefObject<HTMLInputElement | null>;
};

export function BrowserTabStrip({ instant, previewAddress, agentTabs = [], activeAgentTabId, onShowPreview, onSelectAgentTab, onCloseAgentTab, extension }: Props) {
	const markerId = useId();
	const strip = useHorizontalTabStrip(activeAgentTabId ?? undefined, JSON.stringify(agentTabs.map(tab => [tab.tabId, agentTabLabel(tab)])));
	// A close can finish asynchronously. Only restore focus if the user hasn't moved on.
	const closing = useRef<{ id: string; button: HTMLButtonElement } | null>(null);
	useLayoutEffect(() => {
		const request = closing.current;
		if (!request || agentTabs.some(tab => tab.tabId === request.id)) return;
		closing.current = null;
		const doc = request.button.ownerDocument;
		if (doc.activeElement !== request.button && doc.activeElement !== doc.body) return;
		const next = agentTabs.length
			? strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]:not([inert] *)')
			: previewAddress.current;
		if (!next) return;
		next.focus({ preventScroll: true });
		// The final close reveals Preview. Motion applies visibility on its next render.
		if (!agentTabs.length && doc.activeElement !== next) {
			frame.postRender(() => {
				if (next.isConnected && (doc.activeElement === request.button || doc.activeElement === doc.body)) next.focus({ preventScroll: true });
			});
		}
	}, [agentTabs, previewAddress, strip]);
	const marker = <motion.i aria-hidden="true" layoutId={instant ? undefined : markerId}
		{...stylex.props(styles.marker)} transition={{ duration: instant ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] }} />;
	return (
		<Reveal instant={instant}>
			{agentTabs.length ? (
				<motion.div
					layoutScroll
					ref={strip}
					className={`browser-tabstrip ${stylex.props(inspectorStyles.browserTabstrip, styles.strip).className ?? ""}`}
					onWheel={scrollTabStrip}
					onKeyDown={(event) => {
						if (event.altKey || event.metaKey || event.ctrlKey) return;
						const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([inert] *)'));
						const index = tabs.findIndex(tab => tab === event.target);
						if (index < 0) return;
						let next: number;
						switch (event.key) {
							case "ArrowRight": next = (index + 1) % tabs.length; break;
							case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
							case "Home": next = 0; break;
							case "End": next = tabs.length - 1; break;
							default: return;
						}
						event.preventDefault();
						tabs[next].focus({ preventScroll: true });
						tabs[next].click();
					}}
					role="tablist"
					aria-label="Browser tabs"
				>
					<button
						type="button"
						role="tab"
						tabIndex={activeAgentTabId ? -1 : 0}
						aria-selected={!activeAgentTabId}
						className={[activeAgentTabId ? "" : "is-active", stylex.props(inspectorStyles.browserTabstripPreview, styles.tab).className].filter(Boolean).join(" ")}
						onClick={() => onShowPreview?.()}
					>
						Preview
						{!activeAgentTabId && marker}
					</button>
					<AnimatePresence initial={false} custom={instant} mode="popLayout">
						{agentTabs.map((tab) => (
							<AnimatedTab
								key={tab.tabId}
								instant={instant}
								className={[`browser-tabstrip__agent ${tab.tabId === activeAgentTabId ? "is-active" : ""}`, stylex.props(inspectorStyles.browserTabstripAgent, styles.tab, styles.agent, (tab.tabId === activeAgentTabId) && inspectorStyles.browserTabstripAgentIsActive).className].filter(Boolean).join(' ')}
							>
								<ApexButton
									compact
									variant="quiet"
									role="tab"
									tabIndex={tab.tabId === activeAgentTabId ? 0 : -1}
									aria-selected={tab.tabId === activeAgentTabId}
									title={tab.url}
									xstyle={styles.select}
									icon={tab.backend === "extension" ? <Globe size={11} aria-label="In your browser" /> : <Robot size={11} aria-hidden />}
									onClick={() => onSelectAgentTab?.(tab.tabId)}
								>
									{agentTabLabel(tab)}
								</ApexButton>
								{tab.tabId === activeAgentTabId && marker}
								<IconButton
									size="small"
									xstyle={styles.close}
									label={`Close agent tab ${agentTabLabel(tab)}`}
									tabIndex={tab.tabId === activeAgentTabId ? 0 : -1}
									onClick={(event) => {
										const button = event.currentTarget;
										if (button === button.ownerDocument.activeElement) closing.current = { id: tab.tabId, button };
										onCloseAgentTab?.(tab.tabId);
									}}
								>
									<X size={11} />
								</IconButton>
							</AnimatedTab>
						))}
					</AnimatePresence>
					{extension?.status ? (
						<ExtensionStatusIndicator status={extension.status} />
					) : null}
				</motion.div>
			) : null}
		</Reveal>
	);
}
