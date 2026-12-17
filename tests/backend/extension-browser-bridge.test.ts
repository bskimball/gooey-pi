import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	AgentBrowserService,
	isLocalPreviewUrl,
} from "../../apps/desktop/electron/main/browser/agent-service";
import {
	ExtensionBrowserBridge,
	type ExtensionCommand,
} from "apex-core/browser/extension-bridge";
import { readPageScript } from "apex-core/browser/page-scripts";

const sessionA = resolve("/sessions/a.jsonl");

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
	const bridge = new ExtensionBrowserBridge({
		port: 0,
		commandTimeoutMs: 1000,
	});
	const service = new AgentBrowserService({
		getGuest: () => undefined,
		extensionBridge: bridge,
		extensionPath: "/extension",
	});
	await bridge.start();
	cleanups.push(async () => {
		service.beginShutdown();
		await bridge.stop();
	});
	const base = `http://127.0.0.1:${bridge.port}/v1/extension`;
	const origin = `chrome-extension://${"a".repeat(32)}`;
	const hello = await fetch(`${base}/hello`, { headers: { Origin: origin } });
	const { token } = (await hello.json()) as { token: string };
	const headers = {
		Authorization: `Bearer ${token}`,
		Origin: origin,
		"Content-Type": "application/json",
	};
	const post = async (endpoint: string, body: unknown) =>
		fetch(`${base}/${endpoint}`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
	const controller = new AbortController();
	const stream = await fetch(`${base}/events`, {
		headers,
		signal: controller.signal,
	});
	const reader = stream.body!.getReader();
	const commands: ExtensionCommand[] = [];
	let nextId = 10;
	let respond: (command: ExtensionCommand) => unknown = (command) => {
		if (command.method === "create_tab") return nextId++;
		if (command.method === "evaluate")
			return JSON.stringify({
				url: "https://example.com/",
				title: "Example",
				innerWidth: 640,
				innerHeight: 480,
			});
		return true;
	};
	const pump = (async () => {
		const decoder = new TextDecoder();
		let buffer = "";
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let boundary = buffer.indexOf("\n\n");
				while (boundary >= 0) {
					const block = buffer.slice(0, boundary);
					buffer = buffer.slice(boundary + 2);
					boundary = buffer.indexOf("\n\n");
					if (!block.startsWith("data: ")) continue;
					const command = JSON.parse(block.slice(6)) as ExtensionCommand;
					commands.push(command);
					try {
						await post("result", {
							id: command.id,
							result: await respond(command),
						});
					} catch (error) {
						await post("result", { id: command.id, error: String(error) });
					}
				}
			}
		} catch {
			/* Aborted by fixture cleanup. */
		}
	})();
	cleanups.push(async () => {
		controller.abort();
		await pump;
	});
	return {
		bridge,
		service,
		base,
		headers,
		post,
		commands,
		hello,
		controller,
		setResponder: (fn: typeof respond) => {
			respond = fn;
		},
	};
}

describe("ExtensionBrowserBridge", () => {
	it.each(["GET", "POST"])(
		"accepts the %s /connect handshake without a token",
		async (method) => {
			const { base, headers } = await fixture();
			const response = await fetch(`${base}/connect`, {
				method,
				headers: { Origin: headers.Origin },
			});
			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				token: expect.any(String),
				activeSessionKey: null,
				tabs: [],
			});
		},
	);
	it("permits extension CORS, rejects web origins and requires a connection token", async () => {
		const { base, hello, bridge } = await fixture();
		expect(hello.headers.get("access-control-allow-origin")).toBe(
			`chrome-extension://${"a".repeat(32)}`,
		);
		expect(bridge.isConnected()).toBe(true);
		expect(
			(
				await fetch(`${base}/hello`, {
					headers: { Origin: "https://evil.example" },
				})
			).status,
		).toBe(403);
		expect(
			(await fetch(`${base}/event`, { method: "POST", body: "{}" })).status,
		).toBe(401);
		const preflight = await fetch(`${base}/event`, {
			method: "OPTIONS",
			headers: { Origin: `chrome-extension://${"b".repeat(32)}` },
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-headers")).toContain(
			"Authorization",
		);
	});

	it("falls back to an ephemeral loopback port when the preferred port is occupied", async () => {
		const { bridge } = await fixture();
		const second = new ExtensionBrowserBridge({ port: bridge.port! });
		await second.start();
		cleanups.push(() => second.stop());
		expect(second.port).not.toBe(bridge.port);
	});

	it("creates a pending tab at the first URL and describes the redirect without navigating twice", async () => {
		const { service, commands } = await fixture();
		const { tabId } = await service.openTab(sessionA, {});
		const url = "https://start.example/";
		const page = await service.navigate(sessionA, { tabId, url });
		expect(commands).toMatchObject([
			{ method: "create_tab", params: { url } },
			{ method: "evaluate", params: { chromeTabId: 10 } },
		]);
		expect(page).toMatchObject({ url: "https://example.com/", title: "Example" });

		await service.navigate(sessionA, { tabId, url: page.url });
		expect(commands.slice(2)).toMatchObject([
			{ method: "navigate", params: { chromeTabId: 10, url: page.url } },
			{ method: "evaluate" },
		]);
	});

	it("preserves redirect metadata and user takeover received while create_tab is loading", async () => {
		const { service, post, setResponder, base, headers } = await fixture();
		setResponder(async (command) => {
			if (command.method === "create_tab") {
				await post("event", {
					type: "tab_updated",
					chromeTabId: 77,
					url: "https://redirected.example/home",
					title: "Redirected",
					loading: false,
				});
				await post("event", {
					type: "tab_pause_changed",
					chromeTabId: 77,
					paused: true,
					reason: "user_input",
				});
				return 77;
			}
			return { url: "https://redirected.example/home", title: "Redirected", width: 1280, height: 720 };
		});
		const pending = await service.openTab(sessionA, {});
		await expect(
			service.navigate(sessionA, {
				tabId: pending.tabId,
				url: "https://initial.example/",
			}),
		).rejects.toThrow("Tab is paused by the user.");
		const tabState = (await (await fetch(`${base}/tab-state`, { headers })).json()) as {
			tabs: Array<Record<string, unknown>>;
		};
		expect(tabState.tabs).toContainEqual(
			expect.objectContaining({
				chromeTabId: 77,
				sessionKey: sessionA,
				url: "https://redirected.example/home",
				title: "Redirected",
				paused: true,
			}),
		);
	});

	it("preserves a desktop pause issued while create_tab is pending and blocks subsequent actions until resume", async () => {
		const { service, setResponder, commands } = await fixture();
		let releaseCreate!: (id: number) => void;
		setResponder(async (command) => {
			if (command.method === "create_tab") {
				return new Promise<number>((resolve) => {
					releaseCreate = resolve;
				});
			}
			return true;
		});
		const pending = await service.openTab(sessionA, {});
		const firstNav = service.navigate(sessionA, {
			tabId: pending.tabId,
			url: "https://pending-pause.example/",
		});
		await vi.waitFor(() => expect(releaseCreate).toBeTypeOf("function"));
		const pause = service.setTabPaused(sessionA, String(pending.tabId), true);
		releaseCreate(88);
		await pause;
		await expect(firstNav).rejects.toThrow("Tab is paused by the user.");
		expect(
			commands.some(
				(command) =>
					command.method === "sync_tab_state" &&
					command.params.chromeTabId === 88 &&
					command.params.paused === true,
			),
		).toBe(true);
		await expect(
			service.navigate(sessionA, {
				tabId: pending.tabId,
				url: "https://blocked.example/",
			}),
		).rejects.toThrow("Tab is paused by the user.");
	});

	it("rejects navigation when create_tab returns before pause event delivery and evaluate rejects as paused", async () => {
		const { service, setResponder, commands } = await fixture();
		setResponder((command) => {
			if (command.method === "create_tab") return 89;
			if (command.method === "evaluate")
				throw new Error("Tab is paused by the user. Ask the user to resume agent control or wait until they finish.");
			return true;
		});
		const pending = await service.openTab(sessionA, {});
		await expect(
			service.navigate(sessionA, {
				tabId: pending.tabId,
				url: "https://late-pause.example/",
			}),
		).rejects.toThrow("Tab is paused by the user.");
		expect(commands.filter((command) => command.method === "navigate")).toHaveLength(0);
	});

	it("rejects create_tab and does not restore a tab unpaired while loading", async () => {
		const { service, post, setResponder, base, headers } = await fixture();
		setResponder(async (command) => {
			if (command.method === "create_tab") {
				await post("event", { type: "tab_unpaired", chromeTabId: 91 });
				return 91;
			}
			return true;
		});
		const pending = await service.openTab(sessionA, {});
		await expect(
			service.navigate(sessionA, {
				tabId: pending.tabId,
				url: "https://unpaired-during-create.example/",
			}),
		).rejects.toThrow("not shared with Apex");
		const handshake = (await (await fetch(`${base}/hello`, { headers })).json()) as {
			tabs: Array<Record<string, unknown>>;
		};
		expect(handshake.tabs.some((tab) => tab.chromeTabId === 91)).toBe(false);
	});

	it("rejects session A create_tab if the tab is unpaired and re-paired to session B while loading", async () => {
		const { service, post, setResponder } = await fixture();
		const sessionB = resolve("/sessions/b.jsonl");
		setResponder(async (command) => {
			if (command.method === "create_tab") {
				await post("event", { type: "tab_unpaired", chromeTabId: 92 });
				await post("event", {
					type: "tab_paired",
					chromeTabId: 92,
					sessionKey: sessionB,
					url: "https://session-b.example/",
					title: "Session B",
				});
				return 92;
			}
			return true;
		});
		const pendingA = await service.openTab(sessionA, {});
		await expect(
			service.navigate(sessionA, {
				tabId: pendingA.tabId,
				url: "https://session-a.example/",
			}),
		).rejects.toThrow("not shared with Apex");
		expect(service.state().tabs.filter((tab) => tab.chromeTabId === 92)).toEqual([
			expect.objectContaining({
				chromeTabId: 92,
				sessionFile: sessionB,
				url: "https://session-b.example/",
			}),
		]);
	});

	it("keeps session A ownership when active session switches to B before early tab_updated during create_tab", async () => {
		const { service, post, setResponder, base, headers } = await fixture();
		const sessionB = resolve("/sessions/b-early-update.jsonl");
		setResponder(async (command) => {
			if (command.method === "create_tab") {
				await post("event", {
					type: "tab_updated",
					chromeTabId: 93,
					url: "https://session-a.example/redirected",
					title: "Session A",
					loading: false,
				});
				return 93;
			}
			if (command.method === "evaluate")
				return JSON.stringify({
					url: "https://session-a.example/redirected",
					title: "Session A",
					innerWidth: 1280,
					innerHeight: 720,
				});
			return true;
		});
		const pendingA = await service.openTab(sessionA, {});
		// Switch active session to B before session A's create_tab runs.
		await service.setActiveSession(sessionB);
		const nav = await service.navigate(sessionA, {
			tabId: pendingA.tabId,
			url: "https://session-a.example/",
		});
		expect(nav.url).toBe("https://session-a.example/redirected");
		const tabState = (await (await fetch(`${base}/tab-state`, { headers })).json()) as {
			tabs: Array<Record<string, unknown>>;
		};
		expect(tabState.tabs).toContainEqual(
			expect.objectContaining({
				chromeTabId: 93,
				sessionKey: sessionA,
				url: "https://session-a.example/redirected",
			}),
		);
	});

	it("preserves user takeover during direct openTab and blocks localhost close_tab", async () => {
		const { service, post, setResponder, commands } = await fixture();
		setResponder(async (command) => {
			if (command.method === "create_tab") {
				await post("event", {
					type: "tab_pause_changed",
					chromeTabId: 94,
					paused: true,
					reason: "user_input",
				});
				return 94;
			}
			return true;
		});
		const opened = await service.openTab(sessionA, {
			url: "https://direct-open.example/",
		});
		expect(opened.paused).toBe(true);
		await expect(
			service.navigate(sessionA, {
				tabId: opened.tabId,
				url: "http://127.0.0.1:3000/",
			}),
		).rejects.toThrow("Tab is paused by the user.");
		expect(commands.some((command) => command.method === "close_tab")).toBe(false);
	});

	it.each([false, true])("routes external URLs and shares tabs with the active thread after reconnecting (switch during handshake: %s)", async (duringHandshake) => {
		const { service, commands, post, bridge, base, headers, controller } = await fixture();
		const pending = await service.openTab(sessionA, {});
		expect(commands).toHaveLength(0);
		expect(pending.backend).toBe("extension");
		await service.navigate(sessionA, {
			tabId: pending.tabId,
			url: "https://example.com/",
		});
		expect(
			commands
				.filter((command) => command.method === "create_tab")
				.map((command) => command.params.url),
		).toEqual(["https://example.com/"]);
		await service.setActiveSession(sessionA);
		expect(
			(
				await post("event", {
					type: "tab_paired",
					chromeTabId: 99,
					url: "https://shared.example/",
					title: "Shared",
				})
			).status,
		).toBe(200);
		const shared = await service.openTab(sessionA, {});
		expect(shared).toMatchObject({ chromeTabId: 99, pairedByUser: true });
		expect(
			commands.filter((command) => command.method === "create_tab"),
		).toHaveLength(1);
		await service.focusExtensionTab(sessionA, String(shared.tabId));
		expect(commands.at(-1)).toMatchObject({
			method: "focus_tab",
			params: { chromeTabId: 99 },
		});

		controller.abort();
		await vi.waitFor(() => expect(bridge.isConnected()).toBe(false));
		const sessionB = resolve("/sessions/b.jsonl");
		if (!duringHandshake) await service.setActiveSession(sessionB);
		const handshake = await (await fetch(`${base}/hello`, { headers })).json();
		expect(handshake).toMatchObject({ activeSessionKey: duringHandshake ? sessionA : sessionB });
		if (duringHandshake) await service.setActiveSession(sessionB);
		const reconnect = new AbortController();
		try {
			const stream = await fetch(`${base}/events`, { headers, signal: reconnect.signal });
			expect(stream.ok).toBe(true);
			const frame = await stream.body?.pipeThrough(new TextDecoderStream()).getReader().read();
			expect(frame?.value).toBe(`: connected ${JSON.stringify({ activeSessionKey: sessionB, activeSessionLabel: null })}\n\n`);
			expect((await post("event", {
				type: "tab_paired",
				chromeTabId: 100,
				url: "https://second.example/",
				title: "Second shared tab",
			})).status).toBe(200);
			expect(service.state().tabs.find((tab) => tab.chromeTabId === 100)).toMatchObject({ sessionFile: sessionB, title: "Second shared tab" });
		} finally {
			reconnect.abort();
		}
	});

	it("records the element selected in a shared tab and drops it when the page changes", async () => {
		const { service, post, base, headers } = await fixture();
		await service.setActiveSession(sessionA);
		await post("event", {
			type: "tab_paired",
			chromeTabId: 7,
			url: "https://docs.example/",
			title: "Docs",
		});
		expect((await post("event", {
			type: "element_selected",
			chromeTabId: 7,
			element: {
				selector: "button#save",
				tagName: "BUTTON",
				id: "save",
				classes: ["primary"],
				text: "Save\nnow",
				component: "SaveButton",
				rect: { x: 1.2, y: 2, width: 10, height: 11 },
			},
		})).status).toBe(200);
		expect(service.state().tabs[0]?.selection).toEqual({
			selector: "button#save",
			tagName: "button",
			id: "save",
			classes: ["primary"],
			text: "Save now",
			component: "SaveButton",
			rect: { x: 1, y: 2, width: 10, height: 11 },
		});
		const listed = await service.listTabs(sessionA);
		expect(listed.tabs).toEqual([
			expect.objectContaining({
				selection: expect.objectContaining({ selector: "button#save", component: "SaveButton" }),
			}),
		]);
		await post("event", { type: "element_selected", chromeTabId: 7, element: { tagName: "div" } });
		expect(service.state().tabs[0]?.selection?.selector).toBe("button#save");
		await post("event", {
			type: "element_selected",
			chromeTabId: 7,
			pageUrl: "https://docs.example/#section",
			element: { selector: "#next", tagName: "a", id: "next", classes: [], text: "Next", rect: { x: 0, y: 0, width: 1, height: 1 } },
		});
		expect(service.state().tabs[0]?.selection?.selector).toBe("#next");
		const snapshot = (await (await fetch(`${base}/tab-state`, { headers })).json()) as { tabs: Array<Record<string, unknown>> };
		expect(snapshot.tabs.find((tab) => tab.chromeTabId === 7)).not.toHaveProperty("element");
		await post("event", { type: "tab_updated", chromeTabId: 7, url: "https://docs.example/next", title: "Next" });
		expect(service.state().tabs[0]?.url).toBe("https://docs.example/next");
		expect(service.state().tabs[0]?.selection).toBeUndefined();
	});

	it("keeps a user-paired tab in Chrome when navigating to a local preview", async () => {
		const { service, post, commands } = await fixture();
		await post("event", {
			type: "tab_paired",
			chromeTabId: 99,
			sessionKey: sessionA,
			url: "https://example.com/",
		});
		const tab = service.state().tabs[0];
		await service.navigate(sessionA, {
			tabId: tab.tabId,
			url: "http://localhost:3000/",
		});
		expect(service.state().tabs[0]).toMatchObject({
			backend: "extension",
			chromeTabId: 99,
			pairedByUser: true,
		});
		expect(commands.some((command) => command.method === "close_tab")).toBe(
			false,
		);
		expect(commands[0]).toMatchObject({
			method: "navigate",
			params: { chromeTabId: 99, url: "http://localhost:3000/" },
		});
	});

	it("revokes queued extension mutations on user pause and permits explicit resume", async () => {
		const { service, post, commands, setResponder, base, headers } = await fixture();
		const tab = await service.openTab(sessionA, {
			url: "https://example.com/",
		});
		await post("event", {
			type: "tab_pause_changed",
			chromeTabId: tab.chromeTabId,
			paused: true,
			reason: "user_input",
		});
		for (const action of [
			service.navigate,
			service.click,
			service.type,
			service.pressKey,
			service.scroll,
			service.evaluate,
		]) {
			await expect(
				action.call(service, sessionA, {
					tabId: tab.tabId,
					url: "https://example.com/",
					code: "1",
					text: "x",
					key: "a",
					direction: "down",
					x: 1,
					y: 1,
				}),
			).rejects.toThrow(
				"Tab is paused by the user. Ask the user to resume agent control or wait until they finish.",
			);
		}
		expect(commands).toHaveLength(1);
		let chromePaused = true;
		setResponder(command => {
			if (command.method === 'sync_tab_state') {
				if (typeof command.params.paused === 'boolean') chromePaused = command.params.paused;
				return true;
			}
			if (chromePaused) throw new Error('Chrome tab is paused');
			return JSON.stringify({ url: 'https://example.com/', title: 'Example' });
		});
		await service.setTabPaused(sessionA, String(tab.tabId), false);
		expect(commands.at(-1)).toMatchObject({ method: 'sync_tab_state', params: { chromeTabId: tab.chromeTabId, paused: false } });
		expect(chromePaused).toBe(false);
		const state = await fetch(`${base}/tab-state`, { headers });
		expect(await state.json()).toMatchObject({ tabs: expect.arrayContaining([expect.objectContaining({ chromeTabId: tab.chromeTabId, paused: false })]) });
		await service.evaluate(sessionA, {
			tabId: tab.tabId,
			code: "1",
		});
		expect(commands.at(-1)?.method).toBe("evaluate");
	});

	it("rejects work queued before a takeover instead of dispatching it after the current action", async () => {
		const { service, post, setResponder, commands } = await fixture();
		const tab = await service.openTab(sessionA, {
			url: "https://example.com/",
		});
		let release!: (value: string) => void;
		let started!: () => void;
		const ready = new Promise<void>((resolve) => {
			started = resolve;
		});
		const held = new Promise<string>((resolve) => {
			release = resolve;
		});
		setResponder(() => {
			started();
			return held;
		});
		const first = service.readPage(sessionA, { tabId: tab.tabId });
		await ready;
		const queued = service.type(sessionA, {
			tabId: tab.tabId,
			text: "must not type",
		});
		const rejected = expect(queued).rejects.toThrow(
			"Tab is paused by the user",
		);
		await post("event", {
			type: "tab_pause_changed",
			chromeTabId: tab.chromeTabId,
			paused: true,
		});
		release("{}");
		await first;
		await rejected;
		expect(commands.filter((command) => command.method === "cdp")).toHaveLength(
			0,
		);
	});

	it("sends the same read_page script as the webview backend", async () => {
		const { service, commands, setResponder } = await fixture();
		const tab = await service.openTab(sessionA, {
			url: "https://example.com/",
		});
		const payload = {
			url: "https://example.com/",
			text: "Example",
			elements: [{ ref: 1, role: "button", name: "Go" }],
		};
		setResponder(() => JSON.stringify(payload));
		expect(
			await service.readPage(sessionA, { tabId: tab.tabId }),
		).toEqual(payload);
		expect(commands.at(-1)?.params.script).toBe(
			readPageScript("interactive", 40_000, 300),
		);
	});

	it("retains a pending tab locally when its first navigation is a preview URL", async () => {
		const { service, commands } = await fixture();
		const tab = await service.openTab(sessionA, {});
		const navigation = service.navigate(sessionA, {
			tabId: tab.tabId,
			url: "http://localhost:3000/",
		});
		await Promise.resolve();
		expect(service.state().tabs[0].backend).toBe("webview");
		expect(commands).toHaveLength(0);
		service.beginShutdown();
		await expect(navigation).rejects.toThrow();
	});

	it.each([
		"http://localhost:3000",
		"http://127.0.0.1",
		"http://[::1]:1234",
		"https://app.localhost",
		"http://0.0.0.0",
	])("recognizes local preview %s", (url) => {
		expect(isLocalPreviewUrl(url)).toBe(true);
		expect(isLocalPreviewUrl("https://localhost.example.com")).toBe(false);
	});
});

type WorkerMessage = (
	message: Record<string, unknown>,
	sender: { tab: { id: number } },
	reply: (value: { result?: unknown; error?: string }) => void,
) => boolean;
function workerFixture() {
	let listener!: WorkerMessage;
	let now = 1000;
	const events: Array<Record<string, unknown>> = [];
	const eventSource = () => ({ addListener: vi.fn() });
	const sendCommand = vi
		.fn<(...args: unknown[]) => Promise<unknown>>()
		.mockResolvedValue({});
	const chrome = {
		runtime: {
			onMessage: {
				addListener: (fn: WorkerMessage) => {
					listener = fn;
				},
			},
		},
		tabs: {
			onUpdated: eventSource(),
			onRemoved: eventSource(),
			create: vi.fn(async ({ url }: { url: string }) => ({ id: 99, url, status: "loading", windowId: 1 })),
			group: vi.fn(async () => 1),
			get: vi.fn(
				async (): Promise<{
					id: number;
					url: string;
					title?: string;
					status?: string;
					windowId?: number;
				}> => ({ id: 42, url: "https://example.test/" }),
			),
			query: vi.fn(async () => [{ id: 42 }]),
			sendMessage: vi.fn(async (_id: number, _message: Record<string, unknown>) => undefined),
		},
		tabGroups: {
			query: vi.fn(async () => []),
			update: vi.fn(async () => undefined),
		},
		scripting: { executeScript: vi.fn<(...args: unknown[]) => Promise<unknown>>().mockResolvedValue([{ result: null }]) },
		debugger: { attach: vi.fn(), sendCommand, onDetach: eventSource() },
		storage: { local: { get: () => new Promise(() => undefined) } },
		alarms: { create: vi.fn(), onAlarm: eventSource() },
	};
	const source = readFileSync(
		new URL("../../packages/browser-extension/background.js", import.meta.url),
		"utf8",
	);
	const worker = runInNewContext(`${source}\n;({ execute, tabs, reconcileTabs })`, {
		chrome,
		URL,
		Date: { now: () => now },
		setTimeout: vi.fn(),
		fetch: async (_url: string, options: { body: string }) => {
			events.push(JSON.parse(options.body));
			return { ok: true, json: async () => ({}) };
		},
	}) as {
		execute(command: {
			method: string;
			params: Record<string, unknown>;
		}): Promise<unknown>;
		tabs: Map<number, { paused: boolean; picking?: boolean }>;
		reconcileTabs(
			handshakeTabs: Array<Record<string, unknown>>,
			previous: Map<number, { paused: boolean }>,
		): Promise<void>;
	};
	worker.tabs.set(42, { paused: false });
	const message = (payload: Record<string, unknown>) =>
		new Promise<{ result?: unknown; error?: string }>((resolve) => {
			listener(
				{ type: "USER_INTERACTION_DETECTED", ...payload },
				{ tab: { id: 42 } },
				resolve,
			);
		});
	return {
		...worker,
		message,
		events,
		sendCommand,
		chrome,
		expire: () => {
			now += 2000;
		},
	};
}

describe("extension manifest", () => {
	it("declares toolbar and store icons that exist on disk", () => {
		const extensionDir = new URL(
			"../../packages/browser-extension/",
			import.meta.url,
		);
		const manifest = JSON.parse(
			readFileSync(new URL("manifest.json", extensionDir), "utf8"),
		) as {
			icons?: Record<string, string>;
			action?: { default_icon?: Record<string, string> };
		};
		const expected = {
			16: "icons/icon-16.png",
			32: "icons/icon-32.png",
			48: "icons/icon-48.png",
			128: "icons/icon-128.png",
		};
		expect(manifest.icons).toEqual(expected);
		expect(manifest.action?.default_icon).toEqual(expected);
		for (const file of Object.values(expected))
			expect(existsSync(new URL(file, extensionDir)), file).toBe(true);
	});
});

describe("extension worker input and physical-tab queues", () => {
	it.each([
		[
			"matching pointer",
			"Input.dispatchMouseEvent",
			{ type: "mousePressed", x: 10, y: 20 },
			{ kind: "pointer", x: 12, y: 21 },
			false,
		],
		[
			"different pointer",
			"Input.dispatchMouseEvent",
			{ type: "mousePressed", x: 10, y: 20 },
			{ kind: "pointer", x: 100, y: 200 },
			true,
		],
		[
			"key during click",
			"Input.dispatchMouseEvent",
			{ type: "mousePressed", x: 10, y: 20 },
			{ kind: "key" },
			true,
		],
		[
			"click during move",
			"Input.dispatchMouseEvent",
			{ type: "mouseMoved", x: 10, y: 20 },
			{ kind: "pointer", x: 10, y: 20 },
			true,
		],
		[
			"key during move",
			"Input.dispatchMouseEvent",
			{ type: "mouseMoved", x: 10, y: 20 },
			{ kind: "key" },
			true,
		],
		[
			"matching wheel",
			"Input.dispatchMouseEvent",
			{ type: "mouseWheel", x: 10, y: 20 },
			{ kind: "wheel", x: 12, y: 21 },
			false,
		],
		[
			"mismatched wheel",
			"Input.dispatchMouseEvent",
			{ type: "mouseWheel", x: 10, y: 20 },
			{ kind: "wheel", x: 100, y: 200 },
			true,
		],
		[
			"matching key",
			"Input.dispatchKeyEvent",
			{ type: "keyDown" },
			{ kind: "key" },
			false,
		],
	])(
		"%s triggers takeover only when it does not match synthetic input",
		async (_name, method, input, interaction, paused) => {
			const worker = workerFixture();
			await worker.execute({
				method: "cdp",
				params: { chromeTabId: 42, method, params: input },
			});
			const reply = await worker.message(
				interaction as Record<string, unknown>,
			);
			expect(reply.error).toBeUndefined();
			expect(worker.tabs.get(42)?.paused).toBe(paused);
			expect(
				worker.events.some((event) => event.type === "tab_pause_changed"),
			).toBe(paused);
		},
	);

	it("consumes a matching allowance once and expires unused allowances", async () => {
		const worker = workerFixture();
		const command = {
			method: "cdp",
			params: {
				chromeTabId: 42,
				method: "Input.dispatchMouseEvent",
				params: { type: "mousePressed", x: 10, y: 20 },
			},
		};
		await worker.execute(command);
		expect(
			(await worker.message({ kind: "pointer", x: 10, y: 20 })).result,
		).toBe(false);
		expect(
			(await worker.message({ kind: "pointer", x: 10, y: 20 })).result,
		).toBe(true);
		worker.tabs.set(42, { paused: false });
		await worker.execute(command);
		worker.expire();
		expect(
			(await worker.message({ kind: "pointer", x: 10, y: 20 })).result,
		).toBe(true);
	});

	it("serializes commands for the same Chrome tab until the in-flight command settles", async () => {
		const worker = workerFixture();
		let release!: (value: unknown) => void;
		let started!: () => void;
		const ready = new Promise<void>((resolve) => {
			started = resolve;
		});
		worker.sendCommand.mockImplementationOnce(() => {
			started();
			return new Promise((resolve) => {
				release = resolve;
			});
		});
		const command = {
			method: "cdp",
			params: {
				chromeTabId: 42,
				method: "Input.insertText",
				params: { text: "x" },
			},
		};
		const first = worker.execute(command);
		await ready;
		const second = worker.execute(command);
		await Promise.resolve();
		expect(worker.sendCommand).toHaveBeenCalledTimes(1);
		release({});
		await Promise.all([first, second]);
		expect(worker.sendCommand).toHaveBeenCalledTimes(2);
	});

	it("reports each trusted content interaction with its kind and coordinates without throttling", () => {
		const listeners = new Map<
			string,
			(event: Record<string, unknown>) => void
		>();
		const sendMessage = vi.fn().mockResolvedValue({});
		runInNewContext(
			readFileSync(
				new URL(
					"../../packages/browser-extension/content-overlay.js",
					import.meta.url,
				),
				"utf8",
			),
			{
				window: {
					addEventListener: (
						type: string,
						listener: (event: Record<string, unknown>) => void,
					) => listeners.set(type, listener),
				},
				chrome: { runtime: { sendMessage } },
			},
		);
		for (const [type, kind] of [
			["mousedown", "pointer"],
			["keydown", "key"],
			["wheel", "wheel"],
		]) {
			listeners.get(type)!({ isTrusted: true, clientX: 12, clientY: 34 });
			expect(sendMessage).toHaveBeenLastCalledWith({
				type: "USER_INTERACTION_DETECTED",
				kind,
				x: 12,
				y: 34,
			});
		}
		listeners.get("mousedown")!({ isTrusted: false });
		expect(sendMessage).toHaveBeenCalledTimes(3);
	});

	it("keeps a selection when the page address differs from the Chrome tab URL", async () => {
		const worker = workerFixture();
		worker.tabs.set(42, { paused: false, picking: true });
		worker.chrome.tabs.get.mockResolvedValueOnce({ id: 42, url: "https://a.test/app" }).mockResolvedValueOnce({ id: 42, url: "https://a.test/app#later" });
		worker.chrome.tabs.sendMessage.mockImplementation(async (_id, message) => {
			expect(message).toEqual({ type: 'APEX_TAB_STATE_CHANGED', picking: false });
			expect(worker.events.some((event) => event.type === 'element_selected')).toBe(false);
			return undefined;
		});
		const pending = await worker.message({
			type: "ELEMENT_SELECTED",
			capturedUrl: "https://a.test/app#section",
			element: { selector: "#save", tagName: "button", id: "save" },
		});
		expect(pending.result).toBe(true);
		expect(worker.chrome.tabs.sendMessage).toHaveBeenCalledWith(42, { type: 'APEX_TAB_STATE_CHANGED', picking: false });
		expect(worker.events.at(-1)).toMatchObject({
			type: "element_selected",
			pageUrl: "https://a.test/app",
			element: { selector: "#save" },
		});
	});

	it("drops a selection whose page-world lookup finishes after navigation", async () => {
		const worker = workerFixture();
		worker.tabs.set(42, { paused: false, picking: true });
		let release!: (value: unknown) => void;
		worker.chrome.scripting.executeScript.mockImplementation(
			() => new Promise((resolve) => {
				release = resolve;
			}),
		);
		worker.chrome.tabs.get
			.mockResolvedValueOnce({ id: 42, url: "https://a.test/" })
			.mockResolvedValueOnce({ id: 42, url: "https://b.test/" });
		const pending = worker.message({
			type: "ELEMENT_SELECTED",
			element: { selector: "#save", tagName: "button" },
		});
		await vi.waitFor(() => expect(worker.chrome.scripting.executeScript).toHaveBeenCalled());
		release([{ result: { component: "Late" } }]);
		expect((await pending).result).toBe(false);
		expect(worker.events.some((event) => event.type === "element_selected")).toBe(false);
	});

	it("drops a selection when the tab has navigated before its URL is read", async () => {
		const worker = workerFixture();
		worker.tabs.set(42, { paused: false, picking: true });
		worker.chrome.tabs.get.mockResolvedValue({ id: 42, url: "https://b.test/" });
		const pending = await worker.message({
			type: "ELEMENT_SELECTED",
			capturedUrl: "https://a.test/",
			element: { selector: "#old", tagName: "button" },
		});
		expect(pending.result).toBe(false);
		expect(worker.events.some((event) => event.type === "element_selected")).toBe(false);
	});

	it("deduplicates repeated user takeover pause events until resumed", async () => {
		const worker = workerFixture();
		expect((await worker.message({ kind: "wheel", x: 10, y: 10 })).result).toBe(true);
		expect((await worker.message({ kind: "wheel", x: 12, y: 12 })).result).toBe(true);
		expect((await worker.message({ kind: "key" })).result).toBe(true);
		expect(worker.events.filter((event) => event.type === "tab_pause_changed")).toHaveLength(1);
		expect((await worker.message({ type: "SET_TAB_PAUSED", paused: false })).result).toBe(true);
		expect((await worker.message({ kind: "wheel", x: 20, y: 20 })).result).toBe(true);
		expect(worker.events.filter((event) => event.type === "tab_pause_changed")).toHaveLength(3);
	});

	it("filters irrelevant chrome.tabs.onUpdated events and deduplicates identical snapshots", () => {
		const worker = workerFixture();
		const onUpdated = worker.chrome.tabs.onUpdated.addListener.mock.calls[0]?.[0] as (
			id: number,
			change: Record<string, unknown>,
			tab: Record<string, unknown>,
		) => void;
		onUpdated(42, { audible: true }, { id: 42, url: "https://a.test/", title: "A", status: "complete" });
		onUpdated(42, { favIconUrl: "https://a.test/favicon.ico" }, { id: 42, url: "https://a.test/", title: "A", status: "complete" });
		expect(worker.events.filter((event) => event.type === "tab_updated")).toHaveLength(0);

		onUpdated(42, { title: "A" }, { id: 42, url: "https://a.test/", title: "A", status: "complete" });
		onUpdated(42, { title: "A" }, { id: 42, url: "https://a.test/", title: "A", status: "complete" });
		expect(worker.events.filter((event) => event.type === "tab_updated")).toHaveLength(1);

		onUpdated(42, { url: "https://b.test/" }, { id: 42, url: "https://b.test/", title: "A", status: "loading" });
		expect(worker.events.filter((event) => event.type === "tab_updated")).toHaveLength(2);
	});

	it("serves targeted GET_TAB_STATE and avoids tabs.query when chromeTabId is explicit", async () => {
		const worker = workerFixture();
		worker.tabs.set(42, { paused: true, picking: false });
		const stateReply = await worker.message({ type: "GET_TAB_STATE" });
		expect(stateReply.result).toEqual({
			paused: true,
			picking: false,
			selectedLabel: undefined,
		});
		const pauseReply = await worker.message({ type: "SET_TAB_PAUSED", chromeTabId: 42, paused: false });
		expect(pauseReply.result).toBe(true);
		expect(worker.chrome.tabs.query).not.toHaveBeenCalled();
	});

	it("resolves navigate via tabs.onUpdated complete event without polling tabs.get", async () => {
		const worker = workerFixture();
		const onUpdated = worker.chrome.tabs.onUpdated.addListener.mock.calls[0]?.[0] as (
			id: number,
			change: Record<string, unknown>,
			tab: Record<string, unknown>,
		) => void;
		worker.chrome.tabs.get.mockClear();
		worker.sendCommand.mockImplementationOnce(async () => {
			onUpdated(42, { status: "loading" }, { id: 42, status: "loading" });
			onUpdated(42, { status: "complete" }, { id: 42, status: "complete" });
			return { frameId: "main" };
		});
		const result = await worker.execute({
			method: "navigate",
			params: { chromeTabId: 42, url: "https://fast.test/" },
		});
		expect(result).toEqual({ frameId: "main" });
		expect(worker.chrome.tabs.get).not.toHaveBeenCalled();
	});

	it("rejects create_tab when the loading tab is closed before completion", async () => {
		const worker = workerFixture();
		const onRemoved = worker.chrome.tabs.onRemoved.addListener.mock.calls[0]?.[0] as (
			id: number,
		) => void;
		worker.chrome.tabs.get.mockResolvedValue({ id: 99, url: "https://slow.test/", status: "loading", windowId: 1 });
		const pending = worker.execute({
			method: "create_tab",
			params: { url: "https://slow.test/" },
		});
		await vi.waitFor(() => expect(worker.tabs.has(99)).toBe(true));
		onRemoved(99);
		await expect(pending).rejects.toThrow("Browser tab was closed");
		expect(worker.tabs.has(99)).toBe(false);
	});

	it("ignores a complete event fired during debugger.attach before Page.navigate is dispatched", async () => {
		const worker = workerFixture();
		const onUpdated = worker.chrome.tabs.onUpdated.addListener.mock.calls[0]?.[0] as (
			id: number,
			change: Record<string, unknown>,
			tab: Record<string, unknown>,
		) => void;
		worker.chrome.debugger.attach.mockImplementationOnce(async () => {
			onUpdated(42, { status: "complete" }, { id: 42, status: "complete" });
		});
		let settled = false;
		const nav = worker
			.execute({
				method: "navigate",
				params: { chromeTabId: 42, url: "https://next.test/" },
			})
			.then((value) => {
				settled = true;
				return value;
			});
		await vi.waitFor(() => expect(worker.sendCommand).toHaveBeenCalledWith({ tabId: 42 }, "Page.navigate", { url: "https://next.test/" }));
		await Promise.resolve();
		expect(settled).toBe(false);
		onUpdated(42, { status: "loading" }, { id: 42, status: "loading" });
		onUpdated(42, { status: "complete" }, { id: 42, status: "complete" });
		await nav;
		expect(settled).toBe(true);
	});

	it("reconciles loading completion on reconnect even when URL and title are unchanged", async () => {
		const worker = workerFixture();
		worker.chrome.tabs.get.mockResolvedValueOnce({
			id: 42,
			url: "https://same.test/",
			title: "Same",
			status: "complete",
		});
		await worker.reconcileTabs(
			[{ chromeTabId: 42, url: "https://same.test/", title: "Same", loading: true, paused: false }],
			new Map(),
		);
		expect(worker.events).toContainEqual({
			type: "tab_updated",
			chromeTabId: 42,
			url: "https://same.test/",
			title: "Same",
			loading: false,
		});
	});

	it("preserves pending create_tab across full sync_tab_state but rejects if unpaired and re-paired", async () => {
		const worker = workerFixture();
		const onUpdated = worker.chrome.tabs.onUpdated.addListener.mock.calls[0]?.[0] as (
			id: number,
			change: Record<string, unknown>,
			tab: Record<string, unknown>,
		) => void;
		worker.chrome.tabs.get.mockResolvedValue({ id: 99, url: "https://sync.test/", status: "loading", windowId: 1 });
		const pending = worker.execute({
			method: "create_tab",
			params: { url: "https://sync.test/" },
		});
		await vi.waitFor(() => expect(worker.tabs.has(99)).toBe(true));
		await worker.execute({
			method: "sync_tab_state",
			params: { activeSessionKey: "session-b", tabs: [{ chromeTabId: 42, paused: false }] },
		});
		onUpdated(99, { status: "complete" }, { id: 99, status: "complete" });
		await expect(pending).resolves.toBe(99);

		worker.chrome.tabs.create.mockResolvedValueOnce({ id: 100, url: "https://revoked.test/", status: "loading", windowId: 1 });
		worker.chrome.tabs.get.mockResolvedValue({ id: 100, url: "https://revoked.test/", status: "loading", windowId: 1 });
		const revoked = worker.execute({
			method: "create_tab",
			params: { url: "https://revoked.test/" },
		});
		await vi.waitFor(() => expect(worker.tabs.has(100)).toBe(true));
		await worker.message({ type: "UNPAIR_TAB", chromeTabId: 100 });
		await worker.message({ type: "PAIR_CURRENT_TAB", chromeTabId: 100 });
		onUpdated(100, { status: "complete" }, { id: 100, status: "complete" });
		await expect(revoked).rejects.toThrow("not shared with Apex");
	});

	it("preserves an unacknowledged local takeover pause across full sync_tab_state", async () => {
		const worker = workerFixture();
		worker.tabs.set(42, { paused: true });
		await worker.execute({
			method: "sync_tab_state",
			params: { tabs: [{ chromeTabId: 42, paused: false }] },
		});
		expect(worker.tabs.get(42)?.paused).toBe(true);
		await worker.execute({
			method: "sync_tab_state",
			params: { chromeTabId: 42, paused: false },
		});
		expect(worker.tabs.get(42)?.paused).toBe(false);
	});

	it("rejects close_tab when the tab is paused by the user", async () => {
		const worker = workerFixture();
		worker.tabs.set(42, { paused: true });
		await expect(
			worker.execute({
				method: "close_tab",
				params: { chromeTabId: 42 },
			}),
		).rejects.toThrow("Tab is paused by the user.");
		expect(worker.tabs.has(42)).toBe(true);
	});
});
