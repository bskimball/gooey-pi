import { previousDesktopProfile } from "./desktop-profile";
import { clearEphemeralSecrets, redactAgentPayload } from "./secrets";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import {
	extname,
	isAbsolute,
	join,
	relative,
	resolve,
	win32 as win32Path,
} from "node:path";
import { pathToFileURL } from "node:url";
import type {
	BrowserWindowConstructorOptions,
	Input,
	WebContents,
} from "electron";
import {
	app,
	BrowserWindow,
	dialog,
	Menu,
	nativeImage,
	nativeTheme,
	Notification,
	protocol,
	safeStorage,
	session,
	webContents,
} from "electron";
import { assertNoMcpAuthenticationCommand } from "../../src/lib/mcp-policy";
import {
	type ApplicationMenuName,
	type AppMeta,
	type AppUpdateState,
	BROWSER_PARTITION,
	type HarnessId,
	type ApexEventEnvelope,
	type RuntimeInfo,
	type ThemeMode,
} from "../../src/types/api";
import { AgentEventCoalescer } from "./agent-event-coalescer";
import { AgentRpcManager, PI_RPC_ADAPTER } from "./agent-rpc";
import { CustomAcpStore } from "./native-harnesses/custom-acp-store";
import { NativeHarnessManager } from "./native-harnesses/manager";
import { createCompositeAgentManager, createCompositeSessionService, createNativeCollaborationAdapter, createNativeModelCatalog, createNativeSessionService } from "./collaboration/composite-harness";
import { installApplicationMenu } from "./application-menu";
import { enableInspectorWindow } from "./inspector-window";
import { BackgroundController, shouldStartInBackground } from "./background";
import { AgentBrowserBridge } from "./browser/agent-bridge";
import { AgentBrowserService } from "./browser/agent-service";
import { ExtensionBrowserBridge } from "apex-core/browser/extension-bridge";
import { BrowserDownloadGuard } from "./browser-downloads";
import { CheckoutService } from "./checkouts";
import { RunReceipts } from "./run-receipts";
import { RewindService } from "./rewind";
import { SideConversations } from "./side-conversations";
import { FinishTaskService } from "./finish-task";
import { WorktreeProvenance } from "./worktree-provenance";
import { AgentCollaborationBridge } from "./collaboration/agent-bridge";
import { SessionWatchService } from "./collaboration/session-watch";
import { HandoffService } from "./collaboration/handoffs";
import { ActivityCoordinatorService, buildCoordinatorInstructions, linkSpaceSession } from "./collaboration/coordinator";
import { BackgroundJobBridge } from "./background-jobs";
import { DesktopUiBridge } from "./desktop-ui-bridge";
import { isNativeSessionFile } from "./native-harnesses/session-store";
import { listNativeBundledSkillRecords, resolveEnabledNativeBundledSkills } from "./native-harnesses/bundled-skills";
import {
	configureApexAgentMessageSigning,
	loadOrCreateApexAgentMessageKey,
} from "apex-core/collaboration/message-envelope";
import { installCrashGuards } from "./crash-guard";
import { CuaDriverService } from "./cua-driver";
import {
	type ExtensionCapability,
	extensionInjection,
	resolveDesktopAppRoot,
	resolveExtensionPath,
} from "./extension-manifest";
import { GitService } from "./git";
import {
	HarnessDiscoveryService,
	reconcileActiveHarness,
} from "./harness-discovery";
import { type IpcRegistration, isTrustedRendererUrl, registerIpc } from "./ipc";
import {
	PACKAGED_RENDERER_URL,
	PACKAGED_SMOKE_READY_EVENT,
	packagedSmokeMarker,
	packagedSmokeMarkerPath,
	serializePackagedSmokeMarker,
} from "./packaged-smoke";
import { PetService } from "./pets";
import { beginPluginDiscoveryShutdown, PluginService } from "./plugins";
import { createAppShutdown, isShutdownApproved, isShutdownConfirming, isShutdownStarted } from "./appShutdownMachine";
import {
	beginProcessShutdown,
	runProcess,
	stopChildProcesses,
} from "./process-utils";
import { ProjectService } from "./projects";
import { PiModelCatalogService } from "./providers-pi";
import { QuotaMonitorService } from "./quota";
import { RepositoryUseGate } from "./repository-use-gate";
import { AgentScheduleBridge } from "./schedules/agent-bridge";
import { ScheduledRunExecutor } from "./schedules/executor";
import { AutomationService } from "./schedules/service";
import { describeDesktopSession, SessionHandoff } from "./session-handoff";
import { EditorBridgeServer } from "./editor-bridge";
import { SessionService } from "./sessions";
import { piSessionServiceOptions } from "apex-core/sessions/pi";
import { SettingsService } from "./settings-schedules";
import {
	type JsonStateStore,
	openDesktopStateStore,
	StateCompatibilityError,
	StateMigrationError,
} from "./store";
import { TerminalService } from "./terminal";
import {
	createManualUpdateCheck,
	getAutoUpdater,
	UpdateService,
} from "./updates";
import { LiveHarnessService } from "./live-harness/service";
import { VoiceService, voiceSecretStorageStatus } from "./voice";
import { isAllowedRendererAudioPermission } from "./voice-permissions";
import { installInteractivePreviews, isAllowedRendererFrameUrl, prepareProjectPreviewSession, projectPreviewOrigin } from "./interactive-previews";
import { DESIGN_FRAME_SCHEME } from "apex-core/design";
import { INTERACTIVE_PREVIEW_SCHEME, isProjectPreviewPartition, projectPreviewUrl } from "apex-core/interactive-preview";
import { WIDGET_SCHEME } from "apex-core/widgets";
import { DesignBridge } from "./design/agent-bridge";
import { installDesignFrameProtocol } from "./design/frame-protocol";
import { DesignStoreService } from "./design/store";
import { WidgetsBridge } from "./widgets/agent-bridge";
import { installWidgetProtocol, WidgetProtocolRegistry } from "./widgets/protocol";
import { WidgetsStoreService } from "./widgets/store";
import {
	installWorkspaceMediaProtocol,
	WORKSPACE_MEDIA_SCHEME,
	WorkspaceMediaRegistry,
} from "./workspace-media";
import { McpHubAgentBridge } from "./mcp-hub/agent-bridge";
import { McpHubClientPool } from "./mcp-hub/client-pool";
import { githubSignIn } from "./mcp-hub/github-auth";
import { McpHubService } from "./mcp-hub/service";
import { McpHubStore } from "./mcp-hub/store";
import { SkillPreferencesStore } from "./plugins/skill-preferences";

protocol.registerSchemesAsPrivileged([
	{ scheme: INTERACTIVE_PREVIEW_SCHEME, privileges: { standard: true, secure: true } },
	{ scheme: DESIGN_FRAME_SCHEME, privileges: { standard: true, secure: true } },
	{ scheme: WIDGET_SCHEME, privileges: { standard: true, secure: true } },
	{
		scheme: WORKSPACE_MEDIA_SCHEME,
		privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
	},
	{
		scheme: "prime-work",
		privileges: { standard: true, secure: true, supportFetchAPI: true },
	},
]);

let mainWindow: BrowserWindow | null = null;
let ipc: IpcRegistration | null = null;
let piAgents: AgentRpcManager | null = null;
let nativeHarnesses: NativeHarnessManager | null = null;
let worktreePruneTimer: NodeJS.Timeout | undefined;
let agentEvents: AgentEventCoalescer | undefined;
let activityCoordinator: ActivityCoordinatorService | null = null;
let sessionWatches: SessionWatchService | null = null;
let terminals: TerminalService | null = null;
let downloads: BrowserDownloadGuard | null = null;
let updateService: UpdateService | null = null;
let liveHarnessService: LiveHarnessService | null = null;
let plannedExitCode: number | null = null;
let quotaService: QuotaMonitorService | null = null;
let store: JsonStateStore | null = null;
let automation: AutomationService | null = null;
let agentScheduleBridges: AgentScheduleBridge[] = [];
let stopExtensionBrowserBridge: (() => Promise<void>) | undefined;
let agentBrowser: AgentBrowserService | null = null;
let agentBrowserBridge: AgentBrowserBridge | null = null;
let editorBridge: EditorBridgeServer | null = null;
let agentCollaborationBridge: AgentCollaborationBridge | null = null;
let backgroundJobBridge: BackgroundJobBridge | null = null;
let desktopUiBridge: DesktopUiBridge | null = null;
let designStore: DesignStoreService | null = null;
let designBridge: DesignBridge | null = null;
const widgetProtocolRegistry = new WidgetProtocolRegistry();
const workspaceMediaRegistry = new WorkspaceMediaRegistry();
let widgetsStore: WidgetsStoreService | null = null;
let widgetsBridge: WidgetsBridge | null = null;
let mcpHubService: McpHubService | null = null;
let mcpHubBridge: McpHubAgentBridge | null = null;
let backgroundMode: BackgroundController | null = null;
const shutdown = createAppShutdown();
let trustedRendererUrl = "";
let packagedSmokeMarkerFile: string | null = null;
let windowCreation: Promise<BrowserWindow | null> | null = null;
let startInBackground = false;
const keepTestWindowsHidden = process.env.APEX_E2E_HIDE_WINDOWS === "1";

installCrashGuards({
	logPath: () => {
		try {
			return join(app.getPath("userData"), "crash.log");
		} catch {
			return null;
		}
	},
	cleanup: async () => {
		agentEvents?.dispose();
		piAgents?.beginShutdown();
		beginProcessShutdown();
		await Promise.allSettled([
			piAgents?.stopAll() ?? Promise.resolve(),
			nativeHarnesses?.dispose() ?? Promise.resolve(),
			stopChildProcesses(),
		]);
	},
});

function appIconPath(): string {
	return app.isPackaged
		? join(process.resourcesPath, "icon.png")
		: join(resolveDesktopAppRoot(app.getAppPath()), "assets", "icon.png");
}

// One policy for every surface that serves renderer content: the app protocol
// response headers and the packaged browser-session header rewrite.
const RENDERER_CONTENT_SECURITY_POLICY =
	"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' apex-media: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' apex-preview: apex-design: apex-widget:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

const rendererContentTypes: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".map": "application/json; charset=utf-8",
};

function registerRendererProtocol(): void {
	if (!app.isPackaged) return;
	const rendererRoot = resolve(import.meta.dirname, "../renderer");
	protocol.handle("prime-work", async (request) => {
		try {
			const url = new URL(request.url);
			if (
				url.hostname !== "app" ||
				url.username ||
				url.password ||
				url.search ||
				url.hash
			)
				return new Response("Not found", { status: 404 });
			const decoded = decodeURIComponent(url.pathname);
			const candidate = resolveRendererAssetPath(rendererRoot, decoded);
			if (!candidate) return new Response("Not found", { status: 404 });
			const body = await readFile(candidate);
			return new Response(body, {
				headers: {
					"Content-Type":
						rendererContentTypes[extname(candidate).toLowerCase()] ??
						"application/octet-stream",
					"Content-Security-Policy": RENDERER_CONTENT_SECURITY_POLICY,
					"X-Content-Type-Options": "nosniff",
				},
			});
		} catch {
			return new Response("Not found", { status: 404 });
		}
	});
}

/** Resolves a renderer URL path without relying on a platform-specific separator. */
export function resolveRendererAssetPath(
	rendererRoot: string,
	decodedPath: string,
): string | null {
	if (
		!decodedPath.startsWith("/") ||
		decodedPath.includes("\0") ||
		decodedPath.includes("\\")
	)
		return null;
	const pathApi = /^[A-Za-z]:[\\/]/.test(rendererRoot)
		? win32Path
		: { resolve, relative, isAbsolute };
	const candidate = pathApi.resolve(
		rendererRoot,
		`.${decodedPath === "/" ? "/index.html" : decodedPath}`,
	);
	const relativePath = pathApi.relative(rendererRoot, candidate);
	if (
		!relativePath ||
		relativePath.startsWith("..") ||
		pathApi.isAbsolute(relativePath)
	)
		return null;
	return candidate;
}

function resolveRendererUrl(): string {
	const developmentUrl = !app.isPackaged
		? process.env.ELECTRON_RENDERER_URL
		: undefined;
	if (!developmentUrl)
		return app.isPackaged
			? PACKAGED_RENDERER_URL
			: pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href;
	const parsed = new URL(developmentUrl);
	if (
		!["http:", "https:"].includes(parsed.protocol) ||
		parsed.username ||
		parsed.password ||
		!["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
	) {
		throw new Error(
			"ELECTRON_RENDERER_URL must use an uncredentialed loopback HTTP(S) origin",
		);
	}
	return parsed.href;
}

function isAllowedBrowserUrl(raw: string): boolean {
	if (raw === "about:blank") return true;
	try {
		const url = new URL(raw);
		return (
			["http:", "https:"].includes(url.protocol) &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
}

export function hardenRenderer(
	window: BrowserWindow,
	trustedUrl: () => string = () => trustedRendererUrl,
): void {
	window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
	window.webContents.on("context-menu", (_event, params) => {
		if (params.mediaType !== "image" || !params.hasImageContents) return;
		const contents = window.webContents;
		Menu.buildFromTemplate([
			{
				label: "Copy Image",
				click: () => {
					if (!window.isDestroyed() && !contents.isDestroyed())
						contents.copyImageAt(params.x, params.y);
				},
			},
		]).popup({ window });
	});
	window.webContents.on("will-attach-webview", (event, preferences, params) => {
		delete preferences.preload;
		preferences.nodeIntegration = false;
		preferences.nodeIntegrationInSubFrames = false;
		preferences.contextIsolation = true;
		preferences.sandbox = true;
		preferences.webSecurity = true;
		preferences.allowRunningInsecureContent = false;
		// A guest page must never be able to attach a nested guest of its own.
		preferences.webviewTag = false;
		const partition =
			typeof params.partition === "string" ? params.partition : "";
		if (isProjectPreviewPartition(partition)) {
			const url = projectPreviewUrl(params.src);
			if (!url) { event.preventDefault(); return; }
			const previewSession = session.fromPartition(partition);
			const existingOrigin = projectPreviewOrigin(previewSession);
			if (existingOrigin && existingOrigin !== url.origin) { event.preventDefault(); return; }
			prepareProjectPreviewSession(previewSession, url.origin);
		} else if (partition !== BROWSER_PARTITION || !isAllowedBrowserUrl(params.src)) {
			event.preventDefault();
		}
	});
	window.webContents.on("did-attach-webview", (_event, contents) => {
		contents.setWindowOpenHandler(() => ({ action: "deny" }));
		const previewOrigin = projectPreviewOrigin(contents.session);
		if (previewOrigin) {
			const allowed = (url: string) => projectPreviewUrl(url)?.origin === previewOrigin;
			contents.on("will-navigate", (event, url) => { if (!allowed(url)) event.preventDefault(); });
			contents.on("will-redirect", (event) => { if (!allowed(event.url)) event.preventDefault(); });
			contents.on("will-frame-navigate", (event) => { if (!allowed(event.url)) event.preventDefault(); });
			return;
		}
		contents.on("will-navigate", (event, target) => {
			if (!isAllowedBrowserUrl(target)) event.preventDefault();
		});
		contents.on("will-redirect", (event) => {
			if (!isAllowedBrowserUrl(event.url)) event.preventDefault();
		});
		contents.on("will-frame-navigate", (event) => {
			if (!isAllowedBrowserUrl(event.url)) event.preventDefault();
		});
		contents.on("before-input-event", (_event, input) => {
			if (input.type !== "keyDown" || input.key !== "Escape" || input.isAutoRepeat || input.isComposing ||
				input.control || input.meta || input.alt || input.shift) return;
			if (!window.isDestroyed()) window.webContents.send("app:browser-escape", { webContentsId: contents.id });
		});
		contents.once("destroyed", () => downloads?.cancelOwner(contents.id));
		// Guests reaching this point passed the will-attach-webview partition and
		// URL gates above, which makes them eligible for agent control.
		agentBrowser?.approveGuest(contents);
	});
	window.webContents.on("will-navigate", (event, target) => {
		const current = window.webContents.getURL();
		if (target !== current) event.preventDefault();
	});
	// Server redirects and sub-frame navigations bypass will-navigate; hold them
	// to the same trusted-renderer predicate the IPC gate uses.
	window.webContents.on("will-redirect", (event) => {
		if (event.isMainFrame === false ? !isAllowedRendererFrameUrl(event.url) : !isTrustedRendererUrl(event.url, trustedUrl())) event.preventDefault();
	});
	window.webContents.on("will-frame-navigate", (event) => {
		if (event.isMainFrame === false ? !isAllowedRendererFrameUrl(event.url) : !isTrustedRendererUrl(event.url, trustedUrl())) event.preventDefault();
	});
}

interface InitialRendererWindow {
	loadURL(url: string): Promise<unknown>;
	isDestroyed(): boolean;
	destroy(): void;
}

export async function loadInitialRenderer(
	window: InitialRendererWindow,
	rendererUrl: string,
): Promise<void> {
	try {
		await window.loadURL(rendererUrl);
	} catch (error) {
		if (!window.isDestroyed()) window.destroy();
		throw error;
	}
}

/** Work that would be lost by quitting: in-flight agent turns and armed schedules. */
export interface ActiveShutdownWork {
	runningAgents: number;
	activeSchedules: boolean;
}

export interface ShutdownPrompt {
	message: string;
	detail: string;
}

export function activeShutdownWork(
	runtimes: readonly RuntimeInfo[],
	hasActiveSchedules: boolean,
): ActiveShutdownWork {
	const running = runtimes.filter(
		(runtime) =>
			runtime.isStreaming ||
			runtime.isCompacting === true ||
			runtime.sessionActions?.active !== undefined ||
			(runtime.sessionActions?.queuedCount ?? 0) > 0,
	);
	return { runningAgents: running.length, activeSchedules: hasActiveSchedules };
}

/** Null when nothing is active, which is the signal to close without a prompt. */
export function shutdownPrompt(
	work: ActiveShutdownWork,
): ShutdownPrompt | null {
	const details: string[] = [];
	if (work.runningAgents > 0) {
		details.push(
			work.runningAgents === 1
				? "An agent run is still in progress and will be stopped."
				: `${work.runningAgents} agent runs are still in progress and will be stopped.`,
		);
	}
	if (work.activeSchedules)
		details.push("Scheduled automations will not run while Apex is closed.");
	if (details.length === 0) return null;
	return {
		message:
			work.runningAgents > 0
				? "Close Apex while an agent is running?"
				: "Close Apex?",
		detail: details.join(" "),
	};
}

export async function confirmAppClose(
	window: BrowserWindow | null,
	prompt: ShutdownPrompt,
): Promise<boolean> {
	const options = {
		type: "warning" as const,
		buttons: ["Cancel", "Close Apex"],
		defaultId: 0,
		cancelId: 0,
		noLink: true,
		title: "Apex",
		...prompt,
	};
	const { response } =
		window && !window.isDestroyed()
			? await dialog.showMessageBox(window, options)
			: await dialog.showMessageBox(options);
	return response === 1;
}

function pendingShutdownPrompt(): ShutdownPrompt | null {
	const runtimes = [
		...(piAgents?.list() ?? []),
		...(nativeHarnesses?.list() ?? []),
	];
	return shutdownPrompt(
		activeShutdownWork(runtimes, automation?.hasActiveSchedules() ?? false),
	);
}

/**
 * The one confirmation path for both ✕ and Quit: the dialog is async so agent
 * RPC, IPC, and schedule ticks keep running while it is open, and the approved
 * flag lets the programmatic quit through without re-asking.
 */
function requestShutdown(
	window: BrowserWindow | null,
	prompt: ShutdownPrompt,
): void {
	if (isShutdownConfirming(shutdown)) return;
	shutdown.send({ type: "CONFIRM" });
	void confirmAppClose(window, prompt)
		.then((approved) => {
			if (!approved) {
				plannedExitCode = null;
				liveHarnessService?.clearPendingResumeSession();
				return;
			}
			shutdown.send({ type: "APPROVE" });
			app.quit();
		})
		.catch((error: unknown) => {
			plannedExitCode = null;
			liveHarnessService?.clearPendingResumeSession();
			console.error(
				`Apex close confirmation failed: ${boundedErrorMessage(error)}`,
			);
		})
		.finally(() => {
			shutdown.send({ type: "DISMISS" });
		});
}

export function interfaceZoomFactor(): number {
	return (store?.getSettings().interfaceFontScale ?? 110) / 100;
}

/**
 * App windows only: embedded browser guests and their views keep their own
 * zoom, so the app scale is applied through the window list rather than to
 * every webContents in the process.
 */
function applyInterfaceZoom(scale: number): void {
	for (const window of BrowserWindow.getAllWindows()) {
		if (window.isDestroyed()) continue;
		const contents = window.webContents;
		if (!contents.isDestroyed()) contents.setZoomFactor(scale / 100);
	}
}

type ResolvedTheme = Exclude<ThemeMode, "system">;

function windowsTitleBarOverlay(theme: ResolvedTheme): {
	color: string;
	symbolColor: string;
	height: number;
} {
	return theme === "dark"
		? { color: "#00000000", symbolColor: "#b4c3d4", height: 52 }
		: { color: "#00000000", symbolColor: "#3b4a5e", height: 52 };
}

function resolvedWindowTheme(theme: ThemeMode | undefined): ResolvedTheme {
	if (theme === "dark") return "dark";
	if (theme === "system" && nativeTheme.shouldUseDarkColors) return "dark";
	return "light";
}

export function mainWindowChromeOptions(
	platform: NodeJS.Platform = process.platform,
	theme: ResolvedTheme = "light",
): BrowserWindowConstructorOptions {
	if (platform === "darwin")
		return {
			titleBarStyle: "hiddenInset",
			trafficLightPosition: { x: 18, y: 18 },
			vibrancy: "sidebar",
			visualEffectState: "active",
		};
	if (platform === "win32")
		return {
			// Native caption controls overlay the 52px toolbar without obscuring its background.
			// The application menu lives behind a toolbar button.
			titleBarStyle: "hidden",
			titleBarOverlay: windowsTitleBarOverlay(theme),
			autoHideMenuBar: true,
		};
	if (platform === "linux")
		return {
			titleBarStyle: "hidden",
			titleBarOverlay: { height: 52 },
			autoHideMenuBar: true,
		};
	return { titleBarStyle: "default" };
}

export function isMacWindowCloseShortcut(
	input: Pick<Input, "type" | "key" | "shift" | "control" | "alt" | "meta">,
	platform: NodeJS.Platform = process.platform,
): boolean {
	return (
		platform === "darwin" &&
		input.type === "keyDown" &&
		input.key.toLowerCase() === "q" &&
		input.meta &&
		!input.shift &&
		!input.control &&
		!input.alt
	);
}

export function popupApplicationMenu(
	sender: WebContents,
	menuName: ApplicationMenuName,
	x: number,
	y: number,
): boolean {
	const window = BrowserWindow.fromWebContents(sender);
	const applicationMenu = Menu.getApplicationMenu();
	const menuItem = applicationMenu?.items.find(
		(item) => item.label.replaceAll("&", "").toLowerCase() === menuName,
	);
	if (!window || window.isDestroyed() || !menuItem?.submenu) return false;
	const zoom = sender.getZoomFactor();
	menuItem.submenu.popup({
		window,
		x: Math.round(x * zoom),
		y: Math.round(y * zoom),
	});
	return true;
}

export function setTitleBarTheme(
	sender: WebContents,
	theme: ResolvedTheme,
): boolean {
	const window = BrowserWindow.fromWebContents(sender);
	if (process.platform !== "win32" || !window || window.isDestroyed())
		return false;
	window.setTitleBarOverlay(windowsTitleBarOverlay(theme));
	return true;
}

/** The one gate that reveals the main window after its first load; test runs, background mode, and shutdown all keep it hidden. */
function showWhenReady(window: BrowserWindow): void {
	if (
		keepTestWindowsHidden ||
		backgroundMode?.isBackgrounded() ||
		isShutdownStarted(shutdown) ||
		window.isDestroyed() ||
		mainWindow !== window
	)
		return;
	window.show();
}

async function createWindow(): Promise<BrowserWindow | null> {
	if (isShutdownStarted(shutdown)) return null;
	const window = new BrowserWindow({
		width: 1440,
		height: 920,
		minWidth: 420,
		minHeight: 480,
		show: false,
		backgroundColor: "#f5f5f4",
		icon: appIconPath(),
		...mainWindowChromeOptions(
			process.platform,
			resolvedWindowTheme(store?.getSettings().theme),
		),
		webPreferences: {
			preload: join(import.meta.dirname, "../preload/index.js"),
			zoomFactor: interfaceZoomFactor(),
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
			webviewTag: true,
			webSecurity: true,
			allowRunningInsecureContent: false,
			spellcheck: true,
		},
	});
	mainWindow = window;
	const renderer = window.webContents;
	const rendererId = renderer.id;
	const syncWindowMode = () => {
		if (window.isDestroyed() || renderer.isDestroyed() || !isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl)) return;
		renderer.send(window.isMaximized() || window.isFullScreen() ? "app:window-maximized" : "app:window-restored");
	};
	window.on("maximize", syncWindowMode);
	window.on("unmaximize", syncWindowMode);
	window.on("enter-full-screen", syncWindowMode);
	window.on("leave-full-screen", syncWindowMode);
	renderer.on("did-finish-load", syncWindowMode);
	hardenRenderer(window);
	enableInspectorWindow(window, (child) => hardenRenderer(child, () => "about:blank"), keepTestWindowsHidden);
	renderer.on("before-input-event", (event, input) => {
		if (!isMacWindowCloseShortcut(input)) return;
		event.preventDefault();
		if (!window.isDestroyed()) window.close();
	});
	renderer.on("did-finish-load", () => {
		if (renderer.isDestroyed()) return;
		// A reload resets the zoom factor, so the persisted scale is re-applied
		// on every load rather than only at window creation.
		renderer.setZoomFactor(interfaceZoomFactor());
		if (isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl))
			ipc?.authorize(renderer);
	});
	renderer.on(
		"did-start-navigation",
		(_event, url, _isInPlace, isMainFrame) => {
			if (isMainFrame && !isTrustedRendererUrl(url, trustedRendererUrl))
				ipc?.revoke(rendererId);
		},
	);
	renderer.on("render-process-gone", () => ipc?.revoke(rendererId));
	let rendererLoaded = false;
	let readyToShow = false;
	window.once("ready-to-show", () => {
		readyToShow = true;
		if (rendererLoaded) showWhenReady(window);
	});
	window.on("close", (event) => {
		if (isShutdownStarted(shutdown) || isShutdownApproved(shutdown)) return;
		if (backgroundMode?.handleWindowClose(window)) {
			event.preventDefault();
			return;
		}
		const prompt = pendingShutdownPrompt();
		if (!prompt) return;
		event.preventDefault();
		requestShutdown(window, prompt);
	});
	window.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
		if (isMainFrame && !isInPlace) activityCoordinator?.releaseOwner(rendererId);
	});
	window.webContents.on("render-process-gone", () => activityCoordinator?.releaseOwner(rendererId));
	window.on("closed", () => {
		ipc?.revoke(rendererId);
		if (mainWindow === window) mainWindow = null;
	});
	try {
		await loadInitialRenderer(window, trustedRendererUrl);
	} catch (error) {
		ipc?.revoke(rendererId);
		if (mainWindow === window) mainWindow = null;
		throw error;
	}
	if (isShutdownStarted(shutdown) || window.isDestroyed() || mainWindow !== window) {
		ipc?.revoke(rendererId);
		if (!window.isDestroyed()) window.destroy();
		if (mainWindow === window) mainWindow = null;
		return null;
	}
	rendererLoaded = true;
	if (readyToShow) showWhenReady(window);
	return window;
}

function ensureWindow(): Promise<BrowserWindow | null> {
	if (isShutdownStarted(shutdown)) return Promise.resolve(null);
	if (mainWindow && !mainWindow.isDestroyed())
		return windowCreation ?? Promise.resolve(mainWindow);
	if (windowCreation) return windowCreation;
	const creation = createWindow();
	windowCreation = creation;
	const clearCreation = () => {
		if (windowCreation === creation) windowCreation = null;
	};
	void creation.then(clearCreation, clearCreation);
	return creation;
}

function boundedErrorMessage(error: unknown, maxLength = 512): string {
	const message = error instanceof Error ? error.message : String(error);
	return (
		message.replace(/[\r\n\t]+/g, " ").slice(0, maxLength) || "Unknown error"
	);
}

export interface StartupFailureDialog {
	title: string;
	detail: string;
}

export function startupFailureDialog(
	error: unknown,
): StartupFailureDialog | null {
	if (error instanceof StateMigrationError) {
		return {
			title: "Apex state migration failed",
			detail: boundedErrorMessage(error, 2_048),
		};
	}
	if (error instanceof StateCompatibilityError) {
		return {
			title: "Apex update required",
			detail: boundedErrorMessage(error, 2_048),
		};
	}
	return null;
}

/** Filesystem locations of shared capability extensions and their external runtimes. */
export interface CapabilityExtensionPaths {
	schedule: string;
	browser: string;
	browserAgent?: { extension: string; runtime: string; stateDir: string };
	askUser: string;
}

/**
 * Pi runtime capabilities use scoped broker variables and explicit extensions.
 * Skill-path variables are stripped because the bundled extensions carry their
 * own usage guidance.
 */
export function extensionRuntimeEnvironment(
	scheduleBridgeEnvironment: NodeJS.ProcessEnv,
	browserBridgeEnvironment: () => NodeJS.ProcessEnv,
	extensionPaths: CapabilityExtensionPaths,
	askUserEnabled = true,
	browserEnabled = true,
): NodeJS.ProcessEnv {
	const {
		APEX_SCHEDULE_SKILL_PATH: _scheduleSkill,
		...scheduleEnvironment
	} = scheduleBridgeEnvironment;
	const browserEnvironment = browserEnabled ? browserBridgeEnvironment() : {};
	const {
		APEX_BROWSER_SKILL_PATH: _browserSkill,
		...runtimeBrowserEnvironment
	} = browserEnvironment;
	return {
		...scheduleEnvironment,
		...runtimeBrowserEnvironment,
		APEX_SCHEDULE_EXTENSION_PATH: extensionPaths.schedule,
		APEX_BROWSER_EXTENSION_PATH: browserEnabled
			? extensionPaths.browser
			: undefined,
		APEX_BROWSER_AGENT_EXTENSION_PATH: browserEnabled ? extensionPaths.browserAgent?.extension : undefined,
		APEX_BROWSER_AGENT_RUNTIME_PATH: browserEnabled ? extensionPaths.browserAgent?.runtime : undefined,
		APEX_BROWSER_AGENT_STATE_DIR: browserEnabled ? extensionPaths.browserAgent?.stateDir : undefined,
		APEX_ASK_USER_EXTENSION_PATH: askUserEnabled
			? extensionPaths.askUser
			: undefined,
		APEX_MANAGES_ASK_USER: "1",
	};
}

export async function settleShutdown(
	steps: ReadonlyArray<PromiseLike<unknown>>,
	options: { watchdogMs?: number; log?: (message: string) => void } = {},
): Promise<void> {
	const log = options.log ?? ((message: string) => console.error(message));
	const watchdogMs = options.watchdogMs ?? 10_000;
	const settled = Promise.allSettled(steps).then((results) => {
		for (const result of results) {
			if (result.status === "rejected")
				log(
					`Apex shutdown step failed: ${boundedErrorMessage(result.reason)}`,
				);
		}
	});
	let timer: NodeJS.Timeout | undefined;
	const watchdog = new Promise<void>((resolve) => {
		timer = setTimeout(() => {
			log(
				`Apex shutdown did not finish within ${watchdogMs} ms; quitting anyway`,
			);
			resolve();
		}, watchdogMs);
		timer.unref?.();
	});
	try {
		await Promise.race([settled, watchdog]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

function requestWindow(
	reason: "activation" | "second instance" | "menu bar" | "settings",
	afterOpen?: (window: BrowserWindow) => void,
): void {
	void ensureWindow()
		.then((window) => {
			if (!window || isShutdownStarted(shutdown) || window.isDestroyed()) return;
			if (!keepTestWindowsHidden) {
				if (window.isMinimized()) window.restore();
				window.show();
				window.focus();
			}
			afterOpen?.(window);
		})
		.catch((error: unknown) => {
			if (!isShutdownStarted(shutdown))
				console.error(
					`Apex failed to open a window after ${reason}: ${boundedErrorMessage(error)}`,
				);
		});
}

function revealApplication(reason: "activation" | "second instance"): void {
	if (backgroundMode) backgroundMode.open();
	else requestWindow(reason);
}

export function routeAllWindowsClosed(
	shutdownInProgress: boolean,
	background: Pick<BackgroundController, "handleAllWindowsClosed"> | null,
	quit: () => void,
): void {
	if (shutdownInProgress) return;
	if (!background?.handleAllWindowsClosed()) quit();
}

async function bootstrap(): Promise<void> {
	const userDataPath = app.getPath("userData");
	configureApexAgentMessageSigning(
		loadOrCreateApexAgentMessageKey(
			join(userDataPath, "agent-message-signing.key"),
		),
	);
	const stateStore = await openDesktopStateStore(userDataPath);
	store = stateStore;
	backgroundMode = new BackgroundController({
		iconPath: appIconPath(),
		getSettings: () => stateStore.getSettings(),
		onOpen: () => requestWindow("menu bar"),
		onSettings: () =>
			requestWindow("settings", (window) => {
				if (!window.webContents.isDestroyed())
					window.webContents.send("app:open-settings");
			}),
		onQuit: () => app.quit(),
		startInBackground,
	});
	const customAcp = new CustomAcpStore(join(userDataPath, "custom-acp-providers.json"));
	const discovery = new HarnessDiscoveryService(
		() => stateStore.getSettings().runtimePaths,
		{ customAcp },
	);
	if (isShutdownStarted(shutdown)) return;
	const piExecutable = () => discovery.executable("pi");
	// Pi likewise has no live-CLI overlay; its catalog is JSONL-only.
	const piSessions = new SessionService(
		stateStore,
		null,
		undefined,
		{ ...piSessionServiceOptions(), metadataCachePath: join(app.getPath("userData"), "pi-session-metadata-cache.json") },
	);
	const piProjects = new ProjectService(stateStore, () => mainWindow, "pi");
	const repositoryUseGate = new RepositoryUseGate();
	const worktreeProvenance = new WorktreeProvenance(join(app.getPath("userData"), "worktree-provenance"));
	const checkouts = {
		pi: new CheckoutService(
			() => stateStore.getSettings().checkoutStrategy,
			piProjects,
			repositoryUseGate,
			worktreeProvenance,
		),
	};
	const authorizeCwd = (cwd: string) => piProjects.authorizeCwd(cwd);
	const git = new GitService(authorizeCwd, (cwd) => piProjects.authorizeReadOnlyCwd(cwd));
	const piDisabledProviders = () =>
		new Set(stateStore.getSettings().piDisabledProviders);
	const piDisabledModels = () =>
		new Set(stateStore.getSettings().piDisabledModels);
	const piCatalog = new PiModelCatalogService(piExecutable, {
		discoveredPi: () => discovery.snapshot().pi,
	});
	const piManager = new AgentRpcManager(
		piExecutable,
		(cwd) => piProjects.authorizeCwd(cwd),
		(path) => piSessions.requireSessionPath(path),
		piCatalog,
		piDisabledProviders,
		PI_RPC_ADAPTER,
	);
	piManager.setRunReceipts(new RunReceipts(join(app.getPath("userData"), "run-receipts"), (path) => piSessions.requireSessionPath(path), (path) => piSessions.notifyReceiptChange(path)));
	piManager.setDisabledModelsProvider(piDisabledModels);
	const sideConversations = new SideConversations(join(app.getPath("userData"), "side-conversations"), piSessions, piManager, authorizeCwd);
	piManager.setReadOnlySessionProvider((path) => sideConversations.isReadOnly(path));
	const sessionHandoff = new SessionHandoff({ agents: piManager, isReadOnlySession: (path) => sideConversations.isReadOnly(path) });
	const rewind = new RewindService(piManager, piManager.runReceipts(), repositoryUseGate, () => piSessions.list(undefined, true, true), () => sessionHandoff.otherOwners());
	const finishTask = new FinishTaskService(join(app.getPath("userData"), "finished-tasks"), piManager, git, repositoryUseGate, (path) => piSessions.requireSessionPath(path), () => piSessions.list(undefined, true, true), () => sessionHandoff.otherOwners(), worktreeProvenance);
	piManager.setPromptAcceptedListener((path) => finishTask.clearForAcceptedPrompt(path));
	const localEditorBridge = new EditorBridgeServer(authorizeCwd);
	editorBridge = localEditorBridge;
	piManager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) =>
		repositoryUseGate.beginWorkspaceUse(cwd, owner, retireIfIdle),
	);
	piAgents = piManager;
	piSessions.bindRuntimeHooks({
		get: (path) => piAgents?.getForSession(path),
		all: () => piAgents?.list() ?? [],
		stop: async (path) => {
			await piAgents?.stopForSession(path);
		},
		rename: async (path, title) =>
			piAgents?.renameForSession(path, title) ?? false,
	});
	terminals = new TerminalService(
		authorizeCwd,
		() => stateStore.getSettings().terminalShell,
		async (path) => {
			if (nativeHarnesses && isNativeSessionFile(path)) {
				const record = await nativeHarnesses.getSessionRecord(path);
				if (record?.projectPath) {
					await authorizeCwd(record.projectPath);
					return path;
				}
				const live = nativeHarnesses.list().find((rt) => rt.sessionFile === path);
				if (live) {
					await authorizeCwd(live.cwd);
					return path;
				}
				throw new Error("Native session was not found or is not authorized.");
			}
			return piSessions.requireSessionPath(path);
		},
		(cwd, owner) => repositoryUseGate.beginWorkspaceUse(cwd, owner),
	);
	piProjects.bindProviders({
		sessions: () => piSessions.list(undefined, true),
		branch: (cwd) => git.branch(cwd),
		stopProjectProcesses: async (roots) => {
			piPlugins.evictProjects(roots);
			nativePlugins.evictProjects(roots);
			const normalizeRoot = (value: string) => {
				const resolved = resolve(value);
				return process.platform === "win32" ? resolved.toLowerCase() : resolved;
			};
			const sep = process.platform === "win32" ? "\\" : "/";
			const nativeStops = (nativeHarnesses?.list() ?? [])
				.filter((rt) => roots.some((root) => {
					const normRoot = normalizeRoot(root);
					const normCwd = normalizeRoot(rt.cwd);
					return normCwd === normRoot || normCwd.startsWith(`${normRoot}${sep}`);
				}))
				.map((rt) => nativeHarnesses?.stop(rt.runtimeId).catch(() => false));
			await Promise.all([
				piManager.stopForProjectRoots(roots),
				terminals!.killForProjectRoots(roots),
				...nativeStops,
			]);
		},
	});
	downloads = new BrowserDownloadGuard(
		isAllowedBrowserUrl,
		app.getPath("downloads"),
	);
	const settings = new SettingsService(
		stateStore,
		(shell) => terminals!.validateShell(shell),
		() => downloads?.cancelAll(true),
		(previous, next) => backgroundMode?.applySettings(previous, next),
	);
	const cuaDriver = new CuaDriverService();
	// The disabled-by-default integration probes PATH and may spawn a version
	// command. Defer that work until it is enabled or its settings UI is opened.
	if (stateStore.getSettings().computerUseEnabled) await cuaDriver.status();
	const voice = new VoiceService({
		secretPath: join(app.getPath("userData"), "voice-secrets.json"),
		secretCodec: {
			status: () =>
				voiceSecretStorageStatus(
					process.platform,
					safeStorage.isEncryptionAvailable(),
					process.platform === "linux"
						? safeStorage.getSelectedStorageBackend()
						: undefined,
				),
			encrypt: (value) => safeStorage.encryptString(value),
			decrypt: (value) => safeStorage.decryptString(value),
		},
		settings: () => stateStore.getSettings(),
		projects: { pi: piProjects },
		agents: { pi: piManager },
		catalogs: { pi: piCatalog },
		runProcess,
	});
	const pets = new PetService({
		builtInRoot: app.isPackaged
			? join(process.resourcesPath, "pets")
			: join(resolveDesktopAppRoot(app.getAppPath()), "assets", "pets"),
		codexRoot: join(homedir(), ".codex", "pets"),
	});
	const browserProfile = session.fromPartition(BROWSER_PARTITION);
	browserProfile.on("will-download", (event, item, owner) =>
		downloads?.handle(
			event,
			item,
			owner,
			settings.get().browserAskForDownloads,
		),
	);
	const bundledSkillsRoot = app.isPackaged
		? join(process.resourcesPath, "skills")
		: join(resolveDesktopAppRoot(app.getAppPath()), "assets", "skills");
	const scheduleSkillPath = join(bundledSkillsRoot, "apex-schedules");
	const browserSkillPath = join(bundledSkillsRoot, "apex-browser");
	const computerUseSkillPath = join(bundledSkillsRoot, "apex-computer-use", "SKILL.md");
	const extensionPathContext = {
		isPackaged: app.isPackaged,
		appPath: app.getAppPath(),
		resourcesPath: process.resourcesPath,
	};
	const extensionPathFor = (
		harness: HarnessId,
		capability: ExtensionCapability,
	): string =>
		resolveExtensionPath(
			extensionInjection(harness, capability).filename,
			extensionPathContext,
		);
	const piBrowserExtensionPath = extensionPathFor("pi", "browser");
	const browserAgentExtensionPath = extensionPathFor("pi", "browserAgent");
	const apexBrowserExtensionPath = extensionPathFor("pi", "browser");
	const apexScheduleExtensionPath = extensionPathFor("pi", "schedule");
	const apexAskUserExtensionPath = extensionPathFor("pi", "askUser");
	const collaborationExtensionPath = extensionPathFor("pi", "collaboration");
	const piFastModeExtensionPath = extensionPathFor("pi", "piFastMode");
	const computerUseSkill = async () => {
		const enabled = stateStore.getSettings().computerUseEnabled;
		return {
			id: "apex-computer-use",
			name: "Computer Use | TryCUA",
			description:
				"Drive native apps through a separately installed TryCUA driver. Install the driver before enabling.",
			kind: "extension" as const,
			location: "system" as const,
			path: computerUseSkillPath,
			enabled,
			availability: await cuaDriver.skillAvailability(enabled),
		};
	};
	// Pi runtimes inject the
	// same apex-* extension files (accepted naming drift; never forked).
	const skillPreferences = new SkillPreferencesStore(join(userDataPath, "skill-preferences.json"));
	const piPlugins = new PluginService(
		piExecutable,
		(path) => piProjects.authorizeProjectRoot(path),
		{
			harness: "pi",
			skillPreferences,
			builtInSkills: async () => [
				{
					id: "apex-schedules",
					name: "Scheduled tasks",
					description:
						"Pi extension for durable project and thread schedules managed by Apex.",
					kind: "extension",
					location: "system",
					path: apexScheduleExtensionPath,
					enabled: true,
				},
				{
					id: "apex-browser",
					name: "Browser",
					description: "Pi extension for driving this thread's in-app browser.",
					kind: "extension",
					location: "system",
					path: apexBrowserExtensionPath,
					enabled: stateStore.getSettings().browserEnabled,
				},
				{
					id: "apex-browser-agent",
					name: "Browser agent",
					description: "Run ordered browser steps with expectations and page diffs.",
					kind: "extension",
					location: "system",
					path: browserAgentExtensionPath,
					enabled: stateStore.getSettings().browserEnabled,
				},
				{
					id: "apex-ask-user",
					name: "Ask user",
					description:
						"Pi extension for asking focused multiple-choice questions in the Apex app.",
					kind: "extension",
					location: "system",
					path: apexAskUserExtensionPath,
					enabled: stateStore.getSettings().askUserEnabled,
				},
				await computerUseSkill(),
			],
		},
	);
	const nativePlugins = new PluginService(
		() => null,
		(path) => piProjects.authorizeProjectRoot(path),
		{
			harness: "native",
			skillPreferences,
			builtInSkills: () => listNativeBundledSkillRecords(bundledSkillsRoot),
		},
	);
	const piScheduledRuns = new ScheduledRunExecutor(
		piProjects,
		piSessions,
		piManager,
		piCatalog,
		() => new Set(stateStore.getSettings().piDisabledProviders),
		() => new Set(stateStore.getSettings().piDisabledModels),
	);
	const scheduledRunsFor = (harness: HarnessId): ScheduledRunExecutor => {
		if (harness !== "pi") throw new Error("Invalid harness");
		return piScheduledRuns;
	};
	const schedules = new AutomationService(stateStore, {
		validateTarget: (target, harness) =>
			scheduledRunsFor(harness).validateTarget(target),
		validateExecution: (execution, harness) =>
			scheduledRunsFor(harness).validateExecution(execution),
		validatePrompt: (prompt, harness) => {
			if (harness !== "pi") throw new TypeError("This schedule belongs to a removed runtime");
			assertNoMcpAuthenticationCommand(prompt, harness);
		},
		run: (task) => scheduledRunsFor(task.harness).run(task),
	});
	automation = schedules;
	const piScheduleBridge = new AgentScheduleBridge({
		service: schedules,
		harness: "pi",
		skillPath: scheduleSkillPath,
		resolveScope: async ({ cwd, sessionPath }) => {
			const catalog = await piProjects.list();
			const canonicalCwd = resolve(cwd);
			const project = catalog.find(
				(candidate) =>
					!candidate.inferred &&
					candidate.folders.some((folder) => {
						const root = resolve(folder);
						return (
							canonicalCwd === root ||
							canonicalCwd.startsWith(
								`${root}${process.platform === "win32" ? "\\" : "/"}`,
							)
						);
					}),
			);
			if (!project)
				throw new Error(
					"The agent is not running in an explicitly granted Pi Work project",
				);
			if (!sessionPath) return { projectId: project.id };
			const scheduledSession = (await piSessions.list(undefined, true)).find(
				(candidate) => resolve(candidate.filePath) === resolve(sessionPath),
			);
			return { projectId: project.id, sessionId: scheduledSession?.id };
		},
	});
	const extensionBridge = new ExtensionBrowserBridge();
	const browserService = new AgentBrowserService({
		extensionBridge,
		describeSession: describeDesktopSession(piSessions),
		extensionPath: app.isPackaged
			? join(process.resourcesPath, "browser-extension")
			: join(app.getAppPath(), "packages", "browser-extension"),
		imageFromDataURL: (url) => nativeImage.createFromDataURL(url),
		getGuest: (webContentsId) => {
			const contents = webContents.fromId(webContentsId);
			return contents && !contents.isDestroyed() ? contents : undefined;
		},
	});
	agentBrowser = browserService;
	const browserBridge = new AgentBrowserBridge({
		service: browserService,
		terminals,
		extensionPath: piBrowserExtensionPath,
		skillPath: browserSkillPath,
	});
	const localDesignStore = new DesignStoreService();
	designStore = localDesignStore;
	const localWidgetsStore = new WidgetsStoreService();
	widgetsStore = localWidgetsStore;
	function requireSecureStorage() {
		if (!safeStorage.isEncryptionAvailable() || (process.platform === "linux" && ["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend()))) {
			throw new Error("Unlock a secure OS credential store before connecting this integration.");
		}
	}
	const hubPool = new McpHubClientPool({
		auth: {
			encrypt(value) {
				requireSecureStorage();
				return safeStorage.encryptString(value);
			},
			decrypt(value) {
				requireSecureStorage();
				return safeStorage.decryptString(value);
			},
			githubSignIn,
			async confirmGithubWrite(tool, args) {
				const { response } = await dialog.showMessageBox({
					type: "warning",
					message: `Allow GitHub action ${tool}?`,
					detail: JSON.stringify(args, null, 2),
					buttons: ["Cancel", "Allow once"],
					defaultId: 0,
					cancelId: 0,
				});
				return response === 1;
			},
		},
	});
	const localMcpHub = new McpHubService(new McpHubStore(join(userDataPath, "mcp-hub.json")), hubPool, {
		computerUseEnabled: () => stateStore.getSettings().computerUseEnabled,
	});
	mcpHubService = localMcpHub;
	const computerUseExecutable = stateStore.getSettings().computerUseEnabled && cuaDriver.executable();
	if (computerUseExecutable) {
		localMcpHub.restoreComputerUseServer(computerUseExecutable);
	}
	const localMcpHubBridge = new McpHubAgentBridge(localMcpHub);
	mcpHubBridge = localMcpHubBridge;
	localMcpHub.onChanged(() => {
		const renderer = mainWindow?.webContents;
		if (
			!isShutdownStarted(shutdown) &&
			renderer &&
			!renderer.isDestroyed() &&
			isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
			isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
		) {
			renderer.send("mcp-hub:changed");
		}
	});
	const uiBridge = new DesktopUiBridge({
		sendCommand: (command) => {
			const renderer = mainWindow?.webContents;
			if (
				!isShutdownStarted(shutdown) &&
				renderer &&
				!renderer.isDestroyed() &&
				isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
				isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
			) {
				renderer.send("desktop-ui:command", command);
				return true;
			}
			return false;
		},
	});
	desktopUiBridge = uiBridge;
	const localDesignBridge = new DesignBridge({
		store: localDesignStore,
		emitEvent: (event) => {
			const renderer = mainWindow?.webContents;
			if (
				!isShutdownStarted(shutdown) &&
				renderer &&
				!renderer.isDestroyed() &&
				isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
				isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
			) {
				renderer.send("design:event", event);
			}
		},
	});
	designBridge = localDesignBridge;
	const localWidgetsBridge = new WidgetsBridge({
		store: localWidgetsStore,
		emitEvent: (event) => {
			const renderer = mainWindow?.webContents;
			if (
				!isShutdownStarted(shutdown) &&
				renderer &&
				!renderer.isDestroyed() &&
				isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
				isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
			) {
				renderer.send("widgets:event", event);
			}
		},
	});
	widgetsBridge = localWidgetsBridge;
	const livePreviewClone = !app.isPackaged && process.env.APEX_DEV_PREVIEW_CLONE === "1";
	const liveCheckoutRoot = !app.isPackaged && !livePreviewClone
		? (process.env.APEX_LIVE_CHECKOUT_ROOT?.trim() || resolve(app.getAppPath()))
		: undefined;
	const liveSupervised = !app.isPackaged && !livePreviewClone && process.env.APEX_LIVE_SUPERVISOR === "1";
	const resumeArg = !app.isPackaged && !livePreviewClone
		? process.argv.find((arg) => arg.startsWith("--resume-session="))?.slice("--resume-session=".length).trim()
		: undefined;
	const resumeSessionId = resumeArg && resumeArg.length <= 512 && !resumeArg.includes("\0") ? resumeArg : undefined;
	const liveHarness = new LiveHarnessService({
		isPackaged: app.isPackaged,
		checkoutRoot: liveCheckoutRoot,
		supervised: liveSupervised,
		isPreviewClone: livePreviewClone,
		buildId: !app.isPackaged && !livePreviewClone ? process.env.APEX_LIVE_BUILD_ID?.trim() || undefined : undefined,
		resumeSessionId,
		stateFilePath: !app.isPackaged && !livePreviewClone ? process.env.APEX_LIVE_STATE_FILE?.trim() || undefined : undefined,
		logPath: !app.isPackaged && !livePreviewClone ? process.env.APEX_LIVE_LOG_FILE?.trim() || undefined : undefined,
		skillsRoots: [bundledSkillsRoot, join(homedir(), ".pi", "agent", "skills")],
		reloadRenderers: async () => {
			for (const win of BrowserWindow.getAllWindows()) {
				if (win.isDestroyed()) continue;
				const contents = win.webContents;
				if (!contents.isDestroyed() && isTrustedRendererUrl(contents.getURL(), trustedRendererUrl)) {
					// Clean up renderer-owned PTYs before reload so replacement windows never leak terminal slots.
					await terminals?.killOwner(contents.id).catch(() => undefined);
					contents.reloadIgnoringCache();
				}
			}
		},
		onSkillsReloaded: () => listNativeBundledSkillRecords(bundledSkillsRoot).length,
		requestSupervisorRestart: () => {
			if (!liveSupervised) return;
			const parsedCode = Number.parseInt(process.env.APEX_LIVE_RESTART_CODE ?? "75", 10);
			plannedExitCode = Number.isInteger(parsedCode) && parsedCode > 0 && parsedCode < 126 ? parsedCode : 75;
			app.quit();
		},
	});
	liveHarnessService = liveHarness;
	const nativeHarnessesInstance = new NativeHarnessManager({
		editorAutocomplete: { getSettings: () => stateStore.getSettings() },
		codexBackgroundCompaction: () => stateStore.getSettings().codexBackgroundCompaction,
		codexPromptPredictions: () => stateStore.getSettings().codexPromptPredictions,
		antigravityPromptPredictions: () => stateStore.getSettings().antigravityPromptPredictions,
		claudePromptPredictions: () => stateStore.getSettings().claudePromptPredictions,
		authorizeCwd,
		git,
		mcpServices: {
			editor: {
				context: (cwd) => localEditorBridge.editorRequest(cwd, "editor.context"),
				read: (cwd, params) => localEditorBridge.editorRequest(cwd, "editor.read", params),
				diagnostics: (cwd, params) => localEditorBridge.editorRequest(cwd, "editor.diagnostics", params),
				open: (cwd, params) => localEditorBridge.editorRequest(cwd, "editor.open", params),
			},
			browser: browserService,
			terminals,
			design: {
				listWorkspaces: (cwd) => localDesignStore.listWorkspaces(cwd),
				call: (scope, params) => localDesignBridge.execute(scope, params),
			},
			widgets: {
				list: (cwd) => localWidgetsStore.listWidgets(cwd),
				call: (scope, params) => localWidgetsBridge.execute(scope, params),
			},
			liveHarness: !app.isPackaged ? liveHarness : undefined,
			desktopUi: {
				get: (sessionFile) => uiBridge.execute({ sessionFile }, "get"),
				set: (sessionFile, params) => uiBridge.execute({ sessionFile }, "set", params),
			},
			mcpHub: localMcpHub,
		},
		customAcp,
		sessionStorePath: join(userDataPath, "native-sessions.json"),
		appVersion: app.getVersion(),
		resolveBundledSkills: (cwd) => resolveEnabledNativeBundledSkills(bundledSkillsRoot, skillPreferences, cwd),
	});
	nativeHarnessesInstance.setWorkspaceUseProvider((cwd, owner, retireIfIdle) =>
		repositoryUseGate.beginWorkspaceUse(cwd, owner, retireIfIdle),
	);
	nativeHarnesses = nativeHarnessesInstance;
	const pruneWorktrees = () => void nativeHarnessesInstance.pruneOrphanedWorktrees().catch(() => undefined);
	pruneWorktrees();
	const sessions = createCompositeSessionService(piSessions, nativeHarnessesInstance);
	const agents = createCompositeAgentManager(piManager, nativeHarnessesInstance);
	const nativeAgents = createNativeCollaborationAdapter(nativeHarnessesInstance);
	const coordinator = new ActivityCoordinatorService(stateStore, piProjects, piSessions, piManager,
		async (spaceId) => sessionWatches?.unwatch({ spaceId, all: true }), sessions, nativeHarnessesInstance);
	const nativeGlobalPath = () => stateStore.snapshot().nativeGlobalCoordinatorSession;
	nativeHarnessesInstance.setCoordinatorContextProvider(() => stateStore.getNativeCoordinatorContexts());
	const watches = new SessionWatchService({ store: stateStore, projects: piProjects, sessions, agents, coordinator });
	sessionWatches = watches;
	activityCoordinator = coordinator;
	const handoffs = new HandoffService({
		filePath: join(userDataPath, "handoffs.json"),
		projects: piProjects,
		sessions,
		agents: { ...agents, start: piManager.start.bind(piManager), pinAttachment: piManager.pinAttachment.bind(piManager), command: piManager.command.bind(piManager) },
		native: nativeAgents,
		coordinator,
		globalPath: () => stateStore.snapshot().globalCoordinatorSession,
		nativeGlobalPath,
		activeHarness: () => stateStore.getSettings().activeHarness,
		grants: () => stateStore.getProjects(),
	});
	const collaborationBridge = new AgentCollaborationBridge({
		watches,
		handoffs,
    onSessionCreated: (sourcePath, session, projectId) => linkSpaceSession(stateStore, sourcePath, session, projectId),
		globalCoordinatorPath: () => stateStore.snapshot().globalCoordinatorSession,
		nativeGlobalCoordinatorPath: nativeGlobalPath,
		authorizedProjects: () => stateStore.getProjects(),
		extensionPath: collaborationExtensionPath,
		projects: piProjects,
		sessions: { pi: piSessions, native: createNativeSessionService(nativeHarnessesInstance) },
		agents: { pi: piManager, native: nativeAgents },
		catalogs: { pi: piCatalog, native: createNativeModelCatalog(nativeHarnessesInstance) },
		disabledProviders: { pi: piDisabledProviders, native: piDisabledProviders },
		disabledModels: { pi: piDisabledModels, native: piDisabledModels },
	});
	const jobsBridge = new BackgroundJobBridge((event) => {
		const renderer = mainWindow?.webContents;
		if (
			!isShutdownStarted(shutdown) &&
			renderer &&
			!renderer.isDestroyed() &&
			isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
			isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
		)
			renderer.send("background-jobs:event", event);
	});
	backgroundJobBridge = jobsBridge;
	await Promise.all([
		piScheduleBridge.start(),
		browserBridge.start(),
		collaborationBridge.start(),
		jobsBridge.start(),
		uiBridge.start(),
		localDesignBridge.start(),
		localWidgetsBridge.start(),
		localMcpHubBridge.start(),
	]);
	agentScheduleBridges = [piScheduleBridge];
	agentBrowserBridge = browserBridge;
	agentCollaborationBridge = collaborationBridge;
	nativeHarnessesInstance.setCollaborationBridge(collaborationBridge);
	const revokeRuntimeCapabilities = (
		environment: NodeJS.ProcessEnv,
		runtimeScheduleBridge: AgentScheduleBridge,
	): void => {
		const claims: Array<
			[
				string,
				{ revoke(token: string | undefined): boolean },
				string | undefined,
			]
		> = [
			[
				"schedule",
				runtimeScheduleBridge,
				environment.APEX_SCHEDULE_TOKEN,
			],
			["browser", browserBridge, environment.APEX_BROWSER_TOKEN],
			["editor", localEditorBridge.editor, environment.APEX_EDITOR_TOKEN],
			[
				"collaboration",
				collaborationBridge,
				environment.APEX_COLLABORATION_TOKEN,
			],
			["background jobs", jobsBridge, environment.APEX_BACKGROUND_JOBS_TOKEN],
			["desktop ui", uiBridge, environment.APEX_DESKTOP_UI_TOKEN],
			["design", localDesignBridge, environment.APEX_DESIGN_TOKEN],
			["widgets", localWidgetsBridge, environment.APEX_WIDGETS_TOKEN],
			["mcp hub", localMcpHubBridge, environment.APEX_MCP_HUB_TOKEN],
		];
		for (const [name, bridge, token] of claims) {
			try {
				bridge.revoke(token);
			} catch (error) {
				console.error(
					`Apex failed to revoke ${name} runtime capability: ${boundedErrorMessage(error)}`,
				);
			}
		}
	};
	const capabilityExtensionPaths: CapabilityExtensionPaths = {
		schedule: apexScheduleExtensionPath,
		browser: apexBrowserExtensionPath,
		browserAgent: {
			extension: browserAgentExtensionPath,
			runtime: app.isPackaged
				? join(process.resourcesPath, "browser-agent", "runtime.mjs")
				: join(app.getAppPath(), "out", "browser-agent", "runtime.mjs"),
			stateDir: join(app.getPath("userData"), "browser-agent"),
		},
		askUser: apexAskUserExtensionPath,
	};
	// Pi runtimes receive the capability extensions shipped in assets/extensions.
	piManager.setRuntimeEnvironmentProvider((scope) => {
		const sessionPath = scope.sessionPath;
		const coordinatorState = stateStore.snapshot();
		const globalCoordinator = coordinatorState.globalCoordinatorSession;
		const space = sessionPath && coordinatorState.spaces?.find((item) => item.coordinatorSession && resolve(item.coordinatorSession) === resolve(sessionPath));
		const isCoordinator = sessionPath && globalCoordinator && resolve(globalCoordinator) === resolve(sessionPath);
		return {
			...localEditorBridge.editor.environmentFor(scope),
			APEX_EDITOR_EXTENSION_PATH: resolveExtensionPath(extensionInjection('pi', 'editor').filename, extensionPathContext),
			APEX_VISUAL_PREVIEW_EXTENSION_PATH: resolveExtensionPath(extensionInjection('pi', 'visualPreview').filename, extensionPathContext),
			...extensionRuntimeEnvironment(
				piScheduleBridge.environmentFor(scope),
				() => browserBridge.environmentFor(scope),
				capabilityExtensionPaths,
				stateStore.getSettings().askUserEnabled && scope.interactive,
				stateStore.getSettings().browserEnabled,
			),
			...collaborationBridge.environmentFor({ ...scope, harness: "pi" }),
			APEX_COORDINATOR_INSTRUCTIONS: space ? buildCoordinatorInstructions(space) : isCoordinator ? buildCoordinatorInstructions() : undefined,
			...jobsBridge.environmentFor(scope),
			...uiBridge.environmentFor(scope),
			APEX_DESKTOP_UI_EXTENSION_PATH: resolveExtensionPath(extensionInjection('pi', 'desktopUi').filename, extensionPathContext),
			...localDesignBridge.environmentFor(scope),
			APEX_DESIGN_EXTENSION_PATH: resolveExtensionPath(extensionInjection('pi', 'design').filename, extensionPathContext),
			...localWidgetsBridge.environmentFor(scope),
			APEX_WIDGETS_EXTENSION_PATH: resolveExtensionPath(extensionInjection('pi', 'widgets').filename, extensionPathContext),
			...localMcpHubBridge.environmentFor(scope),
			APEX_MCP_HUB_EXTENSION_PATH: resolveExtensionPath(extensionInjection('pi', 'mcpHub').filename, extensionPathContext),
			APEX_PI_FAST_MODE_EXTENSION_PATH: piFastModeExtensionPath,
			APEX_CUA_DRIVER_PATH: stateStore.getSettings().computerUseEnabled
				? (cuaDriver.executable() ?? undefined)
				: undefined,
			APEX_COMPUTER_USE_SKILL_PATH:
				stateStore.getSettings().computerUseEnabled && cuaDriver.executable()
					? computerUseSkillPath
					: undefined,
		};
	});
	piManager.setRuntimeStartListener((environment, info) => {
		browserBridge.bindSession(
			environment.APEX_BROWSER_TOKEN,
			info.sessionFile,
		);
		collaborationBridge.bindSession(
			environment.APEX_COLLABORATION_TOKEN,
			info.sessionFile,
			info.runtimeId,
		);
		jobsBridge.bindSession(environment.APEX_BACKGROUND_JOBS_TOKEN, info.sessionFile);
		uiBridge.bindSession(environment.APEX_DESKTOP_UI_TOKEN, info.sessionFile);
		localDesignBridge.bindSession(environment.APEX_DESIGN_TOKEN, info.sessionFile, info.cwd);
		localWidgetsBridge.bindSession(environment.APEX_WIDGETS_TOKEN, info.sessionFile, info.cwd);
	});
	piManager.setRuntimeEndListener((environment) =>
		revokeRuntimeCapabilities(environment, piScheduleBridge),
	);
	if (isShutdownStarted(shutdown)) return;
	worktreePruneTimer = setInterval(pruneWorktrees, 6 * 60 * 60 * 1000);
	worktreePruneTimer.unref();
	const meta: AppMeta = {
		version: app.getVersion(),
		platform: process.platform,
		homeDir: homedir(),
		harnesses: discovery.snapshot(),
	};
	const updates = new UpdateService(getAutoUpdater(), {
		enabled: app.isPackaged,
	});
	updateService = updates;
	const quota = new QuotaMonitorService({ historyPath: join(userDataPath, "quota-history.json") });
	quotaService = quota;
	const refreshHarnesses = async () => {
		const harnesses = await discovery.refresh();
		const currentSettings = await reconcileActiveHarness(stateStore, harnesses);
		meta.harnesses = harnesses;
		return { meta: structuredClone(meta), settings: currentSettings };
	};
	trustedRendererUrl = resolveRendererUrl();
	const discoveryReady = discovery.refresh().then(async (harnesses) => {
		if (isShutdownStarted(shutdown)) return;
		await reconcileActiveHarness(stateStore, harnesses);
		meta.harnesses = harnesses;
	});
	const extensionReady = extensionBridge.startOrConnect("vscode");
	// A broker probe can still open a listener after shutdown has begun.
	const stopExtension = () => extensionBridge.stop();
	stopExtensionBrowserBridge = () => extensionReady.then(stopExtension, stopExtension);
	const startupReady = Promise.all([
		discoveryReady,
		extensionReady,
		localEditorBridge.start(),
		liveHarness.start(),
	]).then(async () => {
		if (isShutdownStarted(shutdown) || livePreviewClone) return;
		// Missed schedules and session watches can start agents without renderer IPC.
		await schedules.start();
		if (!isShutdownStarted(shutdown)) watches.start();
	});
	let startup: { discoveryReady: Promise<void>; ready: Promise<void> } | undefined =
		{ discoveryReady, ready: startupReady };
	ipc = registerIpc(
		{
			meta,
			get startup() { return startup; },
			refreshHarnesses,
			projects: piProjects,
			checkouts,
			sessions: piSessions,
			sideConversations,
			finishTask,
			rewind,
			sessionHandoff,
			editorBridge: localEditorBridge,
			extensionPathContext,
			agents: piManager,
			nativeHarnesses: nativeHarnessesInstance,
			coordinator,
			watches,
			isShutdownStarted: () => isShutdownStarted(shutdown),
			handoffs,
			terminals,
			backgroundJobs: jobsBridge,
			desktopUi: uiBridge,
			design: { store: localDesignStore, bridge: localDesignBridge },
			widgets: { store: localWidgetsStore, registry: widgetProtocolRegistry, bridge: localWidgetsBridge },
			workspaceMedia: workspaceMediaRegistry,
			mcpHub: localMcpHub,
			git,
			plugins: piPlugins,
			nativePlugins,
			catalog: piCatalog,
			settings,
			updates,
			liveHarness,
			quota,
			cuaDriver,
			schedules,
			browser: browserService,
			voice,
			pets,
			popupApplicationMenu,
			setTitleBarTheme,
			applyInterfaceZoom,
		},
		trustedRendererUrl,
	);
	watches.onAlert((alert) => {
		if (isShutdownStarted(shutdown) || (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && !mainWindow.isMinimized()) || !Notification.isSupported()) return;
		const single = alert.items.length === 1 ? alert.items[0] : undefined;
		const labels = { waiting_for_user: "Needs your input", failed: "Session failed", completed: "Completed" };
		const notification = new Notification({
			title: single ? `${labels[single.event]} · ${single.sessionTitle}` : `Chief of Staff · ${alert.spaceName || "Activity"}`,
			body: alert.digest,
			silent: alert.items.every((item) => item.event === "completed"),
		});
		notification.on("click", () => requestWindow("activation", (window) => {
			const renderer = window.webContents;
			if (!renderer.isDestroyed() && isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl)
				&& isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)) {
				renderer.send("coordinator:open-alert", { scopeId: alert.scopeId, sessionId: single?.event === "waiting_for_user" ? single.sessionId : undefined });
			}
		}));
		notification.show();
	});
	handoffs.onAttention((event) => {
		if (isShutdownStarted(shutdown) || (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && !mainWindow.isMinimized()) || !Notification.isSupported()) return;
		const notification = new Notification({ title: event.title, body: event.body, silent: false });
		notification.on("click", () => requestWindow("activation", (window) => {
			const renderer = window.webContents;
			if (!renderer.isDestroyed() && isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl)
				&& isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)) {
				renderer.send("handoffs:open-alert", { handoffId: event.handoffId, kind: event.kind, sessionId: event.sessionId });
			}
		}));
		notification.show();
	});
	// Runtime and native catalog events share one trusted renderer forwarding path.
	const trustedRuntimeRenderer = () => {
		const renderer = mainWindow?.webContents;
		if (
			!isShutdownStarted(shutdown) &&
			renderer &&
			!renderer.isDestroyed() &&
			isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
			isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
		) {
			return renderer;
		}
	};
	localEditorBridge.onAsk((event) => requestWindow("activation", () => {
		trustedRuntimeRenderer()?.send("editor-bridge:ask", event);
	}));
	const forwardAgentEvent = (envelope: ApexEventEnvelope): void => {
		trustedRuntimeRenderer()?.send("agent:event", redactAgentPayload(envelope));
	};
	nativeHarnessesInstance.onSessionsChanged(() => trustedRuntimeRenderer()?.send("sessions:changed", { harness: "native" }));
	agentEvents = new AgentEventCoalescer(forwardAgentEvent);
	piManager.setEventSink((envelope) => agentEvents?.push(envelope));
	nativeHarnessesInstance.setEventSink((envelope) => agentEvents?.push(envelope));
	updates.setEventSink((state: AppUpdateState) => {
		const renderer = mainWindow?.webContents;
		if (
			!isShutdownStarted(shutdown) &&
			renderer &&
			!renderer.isDestroyed() &&
			isTrustedRendererUrl(renderer.getURL(), trustedRendererUrl) &&
			isTrustedRendererUrl(renderer.mainFrame.url, trustedRendererUrl)
		) {
			renderer.send("updates:changed", state);
		}
	});
	installApplicationMenu({
		appName: "Apex",
		updatesEnabled: updates.isEnabled(),
		closeWindow: () => {
			const window = mainWindow;
			if (!window || window.isDestroyed()) app.quit();
			else window.close();
		},
		checkForUpdates: createManualUpdateCheck(
			() => updates.check(),
			async (notification) => {
				await dialog.showMessageBox({
					type: notification.type,
					title: "Apex",
					message: notification.message,
					detail: notification.detail,
				});
			},
		),
	});
	backgroundMode.start();
	const [window] = await Promise.all([ensureWindow(), startupReady]);
	startup = undefined;
	if (isShutdownStarted(shutdown)) return;
	if (packagedSmokeMarkerFile) {
		await runPackagedSmoke(window, packagedSmokeMarkerFile);
		return;
	}
	updates.start();
	quota.start(2_500);
}

/**
 * Reports packaged readiness once the trusted renderer has completed an
 * authorized IPC round trip, then quits. The launcher owns the deadline, so
 * nothing here polls or waits on a timer.
 */
async function runPackagedSmoke(
	window: BrowserWindow | null,
	markerPath: string,
): Promise<void> {
	if (!window || window.isDestroyed())
		throw new Error("Packaged smoke mode could not open the renderer window");
	if (!ipc)
		throw new Error(
			"Packaged smoke mode has no registered IPC surface to observe",
		);
	await ipc.whenRendererReady;
	const marker = serializePackagedSmokeMarker(
		packagedSmokeMarker(trustedRendererUrl, app.getVersion()),
	);
	await writeFile(markerPath, marker, {
		encoding: "utf8",
		flag: "wx",
		mode: 0o600,
	});
	console.log(`${PACKAGED_SMOKE_READY_EVENT} ${trustedRendererUrl}`);
	shutdown.send({ type: "APPROVE" });
	app.quit();
}

if (!app.commandLine.hasSwitch("user-data-dir")) {
	const previous = previousDesktopProfile(app.getPath("appData"), app.getPath("userData"));
	if (previous) {
		app.setPath("userData", previous);
		app.setPath("sessionData", previous);
	}
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
else
	void app
		.whenReady()
		.then(async () => {
			installInteractivePreviews(session.defaultSession);
			installDesignFrameProtocol(session.defaultSession);
			installWidgetProtocol(session.defaultSession, widgetProtocolRegistry);
			installWorkspaceMediaProtocol(session.defaultSession, workspaceMediaRegistry, {
				trustedRendererUrl: () => trustedRendererUrl,
			});
			// Parsed from the first instance's own argv only: a second-instance command
			// line must never be able to make a running application write a marker and quit.
			const requestedSmokeMarker = packagedSmokeMarkerPath(process.argv);
			if (requestedSmokeMarker) {
				if (!app.isPackaged)
					throw new Error(
						"Packaged smoke mode is only available in packaged builds",
					);
				packagedSmokeMarkerFile = requestedSmokeMarker;
			}
			registerRendererProtocol();
			let wasOpenedAtLogin = false;
			if ((process.platform === "darwin" || process.platform === "win32") && app.isPackaged) {
				try {
					wasOpenedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin;
				} catch {
					/* The explicit flag remains available if the OS lookup fails. */
				}
			}
			startInBackground = shouldStartInBackground(
				process.argv,
				wasOpenedAtLogin,
			);
			if (process.platform === "darwin") {
				app.setActivationPolicy(startInBackground ? "accessory" : "regular");
				if (!startInBackground) app.dock?.setIcon(appIconPath());
			}
			const browserSession = session.defaultSession;
			browserSession.setPermissionRequestHandler(
				(contents, permission, callback, details) => {
					const mediaTypes =
						permission === "media" && "mediaTypes" in details
							? details.mediaTypes
							: undefined;
					callback(
						permission === "media" &&
							isAllowedRendererAudioPermission(
								contents.getURL(),
								contents.mainFrame.url,
								trustedRendererUrl,
								mediaTypes,
							),
					);
				},
			);
			browserSession.setPermissionCheckHandler(
				(contents, permission, _origin, details) =>
					Boolean(
						contents &&
							permission === "media" &&
							details.isMainFrame &&
							isAllowedRendererAudioPermission(
								contents.getURL(),
								contents.mainFrame.url,
								trustedRendererUrl,
								details.mediaType ? [details.mediaType] : undefined,
							),
					),
			);
			const browserProfile = session.fromPartition(BROWSER_PARTITION);
			browserProfile.setPermissionRequestHandler(
				(_webContents, _permission, callback) => callback(false),
			);
			browserProfile.setPermissionCheckHandler(() => false);
			if (app.isPackaged) {
				browserSession.webRequest.onHeadersReceived((details, callback) => {
					if (
						details.url.startsWith(`${INTERACTIVE_PREVIEW_SCHEME}:`) ||
						details.url.startsWith(`${DESIGN_FRAME_SCHEME}:`) ||
						details.url.startsWith(`${WIDGET_SCHEME}:`)
					) {
						callback({ responseHeaders: details.responseHeaders });
						return;
					}
					callback({
						responseHeaders: {
							...details.responseHeaders,
							"Content-Security-Policy": [RENDERER_CONTENT_SECURITY_POLICY],
						},
					});
				});
			}
			await bootstrap();
			app.on("second-instance", () => {
				if (!isShutdownStarted(shutdown)) revealApplication("second instance");
			});
			app.on("activate", () => {
				if (
					!isShutdownStarted(shutdown) &&
					(!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible())
				)
					revealApplication("activation");
			});
		})
		.catch((error: unknown) => {
			const failureDialog = startupFailureDialog(error);
			if (!isShutdownStarted(shutdown)) {
				const isSupervised = !app.isPackaged && process.env.APEX_DEV_PREVIEW_CLONE !== "1" && process.env.APEX_LIVE_SUPERVISOR === "1";
				if (failureDialog && !isSupervised)
					dialog.showErrorBox(failureDialog.title, failureDialog.detail);
				console.error(`Apex failed to start: ${boundedErrorMessage(error)}`);
				const parsedFailCode = Number.parseInt(process.env.APEX_LIVE_STARTUP_FAILURE_CODE ?? "76", 10);
				const startupFailureCode = isSupervised && Number.isInteger(parsedFailCode) && parsedFailCode > 0 && parsedFailCode < 126 ? parsedFailCode : 1;
				plannedExitCode = startupFailureCode;
				process.exitCode = startupFailureCode;
				shutdown.send({ type: "APPROVE" });
				app.quit();
			}
		});

app.on("window-all-closed", () => {
	routeAllWindowsClosed(isShutdownStarted(shutdown), backgroundMode, () => app.quit());
});

app.on("will-quit", clearEphemeralSecrets);
app.on("before-quit", (event) => {
	if (isShutdownStarted(shutdown)) return;
	event.preventDefault();
	// An open close dialog owns this quit; its answer re-enters through APPROVE or DISMISS.
	if (isShutdownConfirming(shutdown)) return;
	if (!isShutdownApproved(shutdown)) {
		const prompt = pendingShutdownPrompt();
		if (prompt) {
			requestShutdown(
				mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()
					? mainWindow
					: null,
				prompt,
			);
			return;
		}
	}
	shutdown.send({ type: "START" });
	clearInterval(worktreePruneTimer);

	const registration = ipc;
	ipc = null;
	sessionWatches?.dispose();
	sessionWatches = null;
	const ipcShutdown = registration?.dispose();
	backgroundMode?.dispose();
	updateService?.dispose();
	liveHarnessService?.dispose();
	liveHarnessService = null;
	quotaService?.dispose();
	agentEvents?.dispose();
	piAgents?.beginShutdown();
	beginProcessShutdown();
	beginPluginDiscoveryShutdown();
	downloads?.cancelAll();
	agentBrowser?.beginShutdown();
	void settleShutdown([ipcShutdown ?? Promise.resolve(),
		...agentScheduleBridges.map((bridge) => bridge.stop()),
		editorBridge?.stop() ?? Promise.resolve(),
		agentBrowserBridge?.stop() ?? Promise.resolve(),
		stopExtensionBrowserBridge?.() ?? Promise.resolve(),
		agentCollaborationBridge?.stop() ?? Promise.resolve(),
		backgroundJobBridge?.stop() ?? Promise.resolve(),
		desktopUiBridge?.stop() ?? Promise.resolve(),
		designBridge?.stop() ?? Promise.resolve(),
		Promise.resolve(designStore?.dispose()),
		widgetsBridge?.stop() ?? Promise.resolve(),
		Promise.resolve(widgetsStore?.dispose()),
		Promise.resolve(widgetProtocolRegistry.clear()),
		Promise.resolve(workspaceMediaRegistry.dispose()),
		mcpHubBridge?.stop() ?? Promise.resolve(),
		mcpHubService?.close() ?? Promise.resolve(),
		automation?.stop() ?? Promise.resolve(),
		terminals?.killAll() ?? Promise.resolve(),
		piAgents?.stopAll() ?? Promise.resolve(),
		nativeHarnesses?.dispose() ?? Promise.resolve(),
		stopChildProcesses(),
	])
		.then(async () => {
			// Await the drain so the final persist lands before the process exits.
			try {
				await store?.beginShutdown();
			} catch (error) {
				console.error(
					`Apex store shutdown failed: ${boundedErrorMessage(error)}`,
				);
			}
		})
		.finally(() => {
			if (plannedExitCode !== null) {
				const code = plannedExitCode;
				plannedExitCode = null;
				app.exit(code);
				return;
			}
			app.quit();
		});
});
