// Status pill host; interactions inside it are pill controls, not a user takeover of the page.
let pillHost = null;
// This listener reports user takeover.
for (const [type, kind] of [
	["mousedown", "pointer"],
	["wheel", "wheel"],
	["keydown", "key"],
]) {
	window.addEventListener(
		type,
		(event) => {
			if (
				!event.isTrusted ||
				(pillHost && event.composedPath?.().includes(pillHost))
			)
				return;
			void chrome.runtime
				.sendMessage({
					type: "USER_INTERACTION_DETECTED",
					kind,
					x: event.clientX,
					y: event.clientY,
				})
				.catch(() => undefined);
		},
		{ capture: true, passive: true },
	);
}

const PILL_STYLE = `
:host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; }
.pill { display: flex; align-items: center; gap: 8px; padding: 5px 5px 5px 12px; border-radius: 999px;
  color: #e9ebf1; background: #1b1d23; box-shadow: 0 0 0 1px rgba(255,255,255,.08), 0 8px 24px rgba(8,10,16,.32), 0 2px 6px rgba(8,10,16,.24);
  font: 500 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased;
  animation: enter 220ms cubic-bezier(.16,1,.3,1); }
.dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: #4fcf8a; box-shadow: 0 0 0 3px rgba(79,207,138,.18); }
.pill.paused .dot { background: #e8b04a; box-shadow: 0 0 0 3px rgba(232,176,74,.18); }
.label { white-space: nowrap; }
.mark { display: inline-block; width: 14px; height: 14px; margin-right: 5px; vertical-align: -3px; }
.label b { font-weight: 650; }
button { all: unset; box-sizing: border-box; height: 26px; padding: 0 10px; border-radius: 999px; color: #e9ebf1;
  font-family: inherit; font-size: 11.5px; font-weight: 550; line-height: 26px;
  background: rgba(255,255,255,.08); cursor: pointer; white-space: nowrap; transition: background 130ms ease-out, transform 100ms ease-out; }
button:hover { background: rgba(255,255,255,.14); }
button:active { transform: scale(.96); }
button:focus-visible { outline: 2px solid #8ab4ff; outline-offset: 1px; }
button.quiet { color: #a9adb9; background: transparent; }
button.quiet:hover { color: #e9ebf1; background: rgba(255,255,255,.08); }
button[aria-pressed="true"] { color: #081018; background: #8ab4ff; }
button:disabled { opacity: .5; cursor: default; }
@keyframes enter { from { opacity: 0; transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) { .pill { animation: none; } button { transition: none; } }
`;

// Mirrored from PiMark in packages/ui/src/ui.tsx.
const MARK_PATHS = [
	[
		"currentColor",
		"M3 114C10 77 35 33 78 7C73 63 91 88 125 114H87C71 96 63 76 59 52C44 68 35 89 31 114Z",
	],
	[
		"#38bdf8",
		"M3 110Q29 70 63 82Q96 93 121 74Q102 107 68 101C43 95 30 94 3 110Z",
	],
];

function createMark() {
	const ns = "http://www.w3.org/2000/svg";
	const svg = document.createElementNS(ns, "svg");
	svg.setAttribute("class", "mark");
	svg.setAttribute("viewBox", "0 0 128 128");
	svg.setAttribute("aria-hidden", "true");
	for (const [fill, d] of MARK_PATHS) {
		const path = document.createElementNS(ns, "path");
		path.setAttribute("fill", fill);
		path.setAttribute("d", d);
		svg.append(path);
	}
	const dot = document.createElementNS(ns, "circle");
	dot.setAttribute("cx", "100");
	dot.setAttribute("cy", "57");
	dot.setAttribute("r", "7.2");
	dot.setAttribute("fill", "#7dd3fc");
	svg.append(dot);
	return svg;
}

// Pill state is owned by the background worker; this content script only mirrors it.
window.addEventListener(
	"DOMContentLoaded",
	() => {
		let tabState = null;
		let renderedState = null;
		let pollTimer = null;
		let refreshTimer = null;
		let parts = null;
		let takeoverRefreshInstalled = false;

		const send = async (message) => {
			const response = await chrome.runtime.sendMessage(message);
			if (response?.error) throw new Error(response.error);
			return response?.result;
		};

		const mount = () => {
			pillHost = document.createElement("apex-status");
			const root = pillHost.attachShadow({ mode: "closed" });
			const style = document.createElement("style");
			style.textContent = PILL_STYLE;
			const pill = document.createElement("div");
			pill.className = "pill";
			pill.setAttribute("role", "status");
			const dot = document.createElement("span");
			dot.className = "dot";
			const label = document.createElement("span");
			label.className = "label";
			const brand = document.createElement("b");
			brand.textContent = "Apex";
			const status = document.createTextNode("");
			label.append(createMark(), brand, status);
			const toggle = document.createElement("button");
			toggle.type = "button";
			const pick = document.createElement("button");
			pick.type = "button";
			const stop = document.createElement("button");
			stop.type = "button";
			stop.className = "quiet";
			stop.textContent = "Stop sharing";
			pill.append(dot, label, pick, toggle, stop);
			root.append(style, pill);
			toggle.addEventListener("click", () =>
				act({ type: "SET_TAB_PAUSED", paused: !tabState.paused }),
			);
			pick.addEventListener("click", () =>
				act({ type: "SET_TAB_PICKING", picking: !tabState.picking }),
			);
			stop.addEventListener("click", () => act({ type: "UNPAIR_TAB" }));
			parts = { pill, status, toggle, pick, stop };
			document.documentElement.append(pillHost);
		};

		const render = () => {
			if (!tabState) {
				pillHost?.remove();
				pillHost = null;
				parts = null;
				renderedState = null;
				return;
			}
			if (!pillHost) mount();
			if (
				renderedState &&
				renderedState.paused === tabState.paused &&
				renderedState.picking === tabState.picking &&
				renderedState.selectedLabel === tabState.selectedLabel
			) {
				return;
			}
			renderedState = { ...tabState };
			const { pill, status, toggle, pick } = parts;
			pill.classList.toggle("paused", tabState.paused);
			status.data = tabState.selectedLabel
				? ` · Selected ${tabState.selectedLabel}`
				: tabState.picking
					? " · Select an element"
					: tabState.paused
						? " · Paused"
						: " · Agent working";
			pick.textContent = tabState.picking ? "Selecting" : "Select";
			pick.setAttribute("aria-pressed", tabState.picking ? "true" : "false");
			pick.setAttribute(
				"aria-label",
				tabState.picking
					? "Stop selecting an element"
					: "Select an element for Apex",
			);
			toggle.textContent = tabState.paused ? "Resume" : "Pause / Take over";
			toggle.setAttribute(
				"aria-label",
				tabState.paused
					? "Resume Apex agent"
					: "Pause Apex agent and take over",
			);
		};

		const onTakeoverRefresh = (event) => {
			if (
				event.isTrusted &&
				tabState &&
				!tabState.paused &&
				!event.composedPath().includes(pillHost)
			) {
				scheduleRefresh();
			}
		};

		const syncTakeoverRefreshListeners = (shared) => {
			if (shared === takeoverRefreshInstalled) return;
			takeoverRefreshInstalled = shared;
			for (const type of ["mousedown", "keydown"]) {
				if (shared) {
					window.addEventListener(type, onTakeoverRefresh, {
						capture: true,
						passive: true,
					});
				} else {
					window.removeEventListener(type, onTakeoverRefresh, {
						capture: true,
					});
				}
			}
		};

		const refresh = async () => {
			try {
				const state = await send({ type: "GET_TAB_STATE" });
				const tab =
					state && typeof state === "object" && "tabs" in state
						? state.tabs?.find((item) => item.chromeTabId === state.senderTabId)
						: state;
				tabState = tab
					? {
							paused: tab.paused === true,
							picking: tab.picking === true,
							selectedLabel:
								typeof tab.selectedLabel === "string"
									? tab.selectedLabel
									: undefined,
						}
					: null;
				syncTakeoverRefreshListeners(tabState !== null);
				syncPicking(tabState?.picking === true);
			} catch {
				tabState = null;
				syncTakeoverRefreshListeners(false);
				syncPicking(false);
			}
			render();
			// Worker pushes APEX_TAB_STATE_CHANGED on transitions; keep a low-frequency recovery timer while visible.
			clearTimeout(pollTimer);
			if (tabState && document.visibilityState === "visible")
				pollTimer = setTimeout(refresh, 15000);
		};

		const scheduleRefresh = () => {
			clearTimeout(refreshTimer);
			refreshTimer = setTimeout(refresh, 250);
		};

		let picking = false;
		let hover = null;
		let locked = null;
		let selected = null;
		let pendingHoverTarget = null;
		let hoverFrame = 0;
		let trackFrame = 0;
		let lastHoverGeometry = null;
		let lastLockedGeometry = null;
		let onPick = null;
		let onActivate = null;
		let onMove = null;
		let onTrack = null;
		let onEscape = null;

		function applyBoxRect(box, rect, previous) {
			if (rect.width < 1 && rect.height < 1) {
				if (previous?.visible !== false) box.style.display = "none";
				return { visible: false };
			}
			const left = rect.left - 2;
			const top = rect.top - 2;
			const width = rect.width;
			const height = rect.height;
			if (
				previous &&
				previous.visible &&
				previous.left === left &&
				previous.top === top &&
				previous.width === width &&
				previous.height === height
			) {
				return previous;
			}
			box.style.display = "block";
			box.style.transform = `translate3d(${left}px, ${top}px, 0)`;
			box.style.width = `${width}px`;
			box.style.height = `${height}px`;
			return { visible: true, left, top, width, height };
		}

		function placeLocked(element, rect = element.getBoundingClientRect()) {
			if (!locked) return;
			lastLockedGeometry = applyBoxRect(locked, rect, lastLockedGeometry);
		}

		function lockSelection(element, rect) {
			selected = element;
			if (!locked) {
				locked = document.createElement("div");
				locked.style.cssText =
					"position:fixed;left:0;top:0;z-index:2147483646;pointer-events:none;border:2px solid #c2410c;background:rgba(194,65,12,.18);border-radius:2px;will-change:transform;";
				document.documentElement.append(locked);
				lastLockedGeometry = null;
			}
			placeLocked(element, rect);
		}

		function clearLocked() {
			selected = null;
			lastLockedGeometry = null;
			if (trackFrame) {
				cancelAnimationFrame(trackFrame);
				trackFrame = 0;
			}
			locked?.remove();
			locked = null;
		}

		function bound(value, max) {
			const clean = String(value || "")
				.replace(/\s+/g, " ")
				.trim();
			return clean.length > max ? clean.slice(0, max) : clean;
		}

		function selectorFor(element) {
			const parts = [];
			let node = element;
			while (node && node.nodeType === 1 && parts.length < 8) {
				const tag = node.tagName.toLowerCase();
				if (tag === "html") {
					parts.unshift("html");
					break;
				}
				const id = node.getAttribute("id");
				if (id && document.querySelectorAll(`[id="${CSS.escape(id)}"]`).length === 1) {
					parts.unshift(`#${CSS.escape(id)}`);
					break;
				}
				let index = 1;
				let before = node.previousElementSibling;
				while (before) {
					if (before.tagName === node.tagName) index += 1;
					before = before.previousElementSibling;
				}
				parts.unshift(`${tag}:nth-of-type(${index})`);
				node = node.parentElement;
			}
			return parts.join(" > ").slice(0, 1024);
		}

		function capture(element, rect = element.getBoundingClientRect()) {
			const file = element.getAttribute("data-source-file");
			const line = element.getAttribute("data-source-line");
			const component = element.getAttribute("data-source-component");
			const sourceHint = file
				? {
						kind: "explicit",
						path: file.slice(0, 4096),
						...( /^\d+$/.test(line || "") ? { line: Number(line) } : {}),
					}
				: undefined;
			return {
				selector: selectorFor(element),
				tagName: element.tagName.toLowerCase(),
				id: bound(element.getAttribute("id"), 256),
				classes: [...(element.classList || [])].slice(0, 10),
				text: bound(element.innerText || element.textContent, 500),
				href: bound(element.href, 2048),
				src: bound(element.currentSrc || element.src, 2048),
				...(component ? { component: bound(component, 120) } : {}),
				...(sourceHint ? { sourceHint } : {}),
				rect: {
					x: Math.round(rect.left),
					y: Math.round(rect.top),
					width: Math.round(rect.width),
					height: Math.round(rect.height),
				},
			};
		}

		function syncPicking(next) {
			if (next === picking) return;
			picking = next;
			if (!picking) {
				if (onPick) {
					document.removeEventListener("pointerdown", onPick, true);
					onPick = null;
				}
				if (onActivate) {
					document.removeEventListener("click", onActivate, true);
					document.removeEventListener("auxclick", onActivate, true);
					document.removeEventListener("dblclick", onActivate, true);
					onActivate = null;
				}
				if (onMove) {
					document.removeEventListener("mousemove", onMove, true);
					onMove = null;
				}
				if (onEscape) {
					document.removeEventListener("keydown", onEscape, true);
					onEscape = null;
				}
				if (hoverFrame) {
					cancelAnimationFrame(hoverFrame);
					hoverFrame = 0;
				}
				pendingHoverTarget = null;
				lastHoverGeometry = null;
				hover?.remove();
				hover = null;
				clearLocked();
				if (onTrack) {
					window.removeEventListener("scroll", onTrack, true);
					window.removeEventListener("resize", onTrack);
					onTrack = null;
				}
				return;
			}
			hover = document.createElement("div");
			hover.style.cssText =
				"position:fixed;left:0;top:0;z-index:2147483646;pointer-events:none;display:none;border:2px solid #2488ff;background:rgba(36,136,255,.14);border-radius:2px;will-change:transform;";
			document.documentElement.append(hover);
			lastHoverGeometry = null;
			onPick = (event) => {
				// pointerdown, not click: a page that cancels mousedown never emits click.
				if (
					event.button !== 0 ||
					!event.isTrusted ||
					(pillHost && event.composedPath?.().includes(pillHost))
				)
					return;
				const target =
					event.target?.nodeType === 1
						? event.target
						: event.target?.parentElement;
				if (!target || target === hover || target === locked) return;
				event.preventDefault();
				event.stopPropagation();
				const rect = target.getBoundingClientRect();
				lockSelection(target, rect);
				if (hover) {
					hover.style.display = "none";
					lastHoverGeometry = { visible: false };
				}
				const activation = new AbortController();
				document.addEventListener("click", (click) => { click.preventDefault(); click.stopImmediatePropagation(); activation.abort(); }, { capture: true, signal: activation.signal });
				document.addEventListener("pointerup", () => setTimeout(() => activation.abort(), 0), { once: true, capture: true, signal: activation.signal });
				document.addEventListener("pointercancel", () => activation.abort(), { once: true, capture: true, signal: activation.signal });
				void send({
					type: "ELEMENT_SELECTED",
					capturedUrl: location.href,
					element: capture(target, rect),
				}).finally(clearLocked).then(refresh, refresh);
			};
			onMove = (event) => {
				if (!hover) return;
				const target = event.target;
				pendingHoverTarget =
					!target ||
					target.nodeType !== 1 ||
					target === hover ||
					target === locked ||
					(pillHost && event.composedPath?.().includes(pillHost))
						? null
						: target;
				if (hoverFrame) return;
				hoverFrame = requestAnimationFrame(() => {
					hoverFrame = 0;
					if (!hover) return;
					if (!pendingHoverTarget?.isConnected) {
						if (lastHoverGeometry?.visible !== false) hover.style.display = "none";
						lastHoverGeometry = { visible: false };
						return;
					}
					const rect = pendingHoverTarget.getBoundingClientRect();
					lastHoverGeometry = applyBoxRect(hover, rect, lastHoverGeometry);
				});
			};
			onActivate = (event) => {
				if (!event.isTrusted || event.composedPath?.().includes(pillHost)) return;
				event.preventDefault();
				event.stopImmediatePropagation();
			};
			onEscape = (event) => {
				if (!picking || event.key !== "Escape") return;
				event.preventDefault();
				event.stopImmediatePropagation();
				syncPicking(false);
				void send({ type: "SET_TAB_PICKING", picking: false }).then(refresh, refresh);
			};
			document.addEventListener("click", onActivate, true);
			document.addEventListener("auxclick", onActivate, true);
			document.addEventListener("dblclick", onActivate, true);
			document.addEventListener("mousemove", onMove, true);
			document.addEventListener("pointerdown", onPick, true);
			document.addEventListener("keydown", onEscape, true);
			onTrack = () => {
				if (trackFrame || !selected) return;
				trackFrame = requestAnimationFrame(() => {
					trackFrame = 0;
					if (!selected?.isConnected) {
						clearLocked();
						return;
					}
					placeLocked(selected);
				});
			};
			window.addEventListener("scroll", onTrack, true);
			window.addEventListener("resize", onTrack);
		}

		async function act(message) {
			for (const button of [parts.toggle, parts.pick, parts.stop])
				button.disabled = true;
			try {
				await send(message);
			} catch {
				/* Worker or desktop is unavailable; the refresh shows the real state. */
			}
			await refresh();
			if (parts)
				for (const button of [parts.toggle, parts.pick, parts.stop])
					button.disabled = false;
		}

		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "visible") void refresh();
		});
		chrome.runtime.onMessage.addListener((message) => {
			if (message?.type === "APEX_TAB_STATE_CHANGED") {
				if (message.picking === false) syncPicking(false);
				void refresh();
			}
		});
		void refresh();
	},
	{ once: true },
);
