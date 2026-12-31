import { check1Password, deleteEphemeral, dispatchAgentCommand, redactAgentPayload, redactKnownSecrets, resolveOpReference, storeEphemeral } from "./secrets";
import * as S from "effect/Schema";
import { prepareInspectorWindow } from "./inspector-window";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stat } from "node:fs/promises";
import {
	type IpcMainEvent,
	type IpcMainInvokeEvent,
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	shell,
	type WebContents,
} from "electron";
import type {
	ApplicationMenuName,
	AppMeta,
	HarnessId,
	SessionChangeEvent,
	ThemeMode,
} from "../../src/types/api";
import type { AgentRpcManager } from "./agent-rpc";
import type { NativeHarnessManager } from "./native-harnesses/manager";
import { isNativeSessionFile, parseNativeSessionFile, workspaceKey } from "./native-harnesses/session-store";
import type { SessionWatchService } from "./collaboration/session-watch";
import type { ActivityCoordinatorService } from "./collaboration/coordinator";
import type { HandoffService } from "./collaboration/handoffs";
import type { AgentBrowserService } from "./browser/agent-service";
import { resolveBrowserSource } from "./browser/source";
import { WorkspaceFileWatcher } from "./workspace-watch";
import { readWorkspaceImage } from "./workspace-image";
import { resolveWorkspaceMedia, type WorkspaceMediaRegistry } from "./workspace-media";
import type { CheckoutService } from "./checkouts";
import type { RewindService } from "./rewind";
import type { SideConversations } from "./side-conversations";
import type { FinishTaskService } from "./finish-task";
import type { CuaDriverService } from "./cua-driver";
import { createEffectiveConfigIpc } from "./effective-config-ipc";
import type { ExtensionPathContext } from "./extension-manifest";
import type { GitService } from "./git";
import type { ModelCatalogProvider } from "./model-catalog";
import type { PetService } from "./pets";
import type { PluginService } from "./plugins";
import type { ProjectService } from "./projects";
import type { QuotaMonitorService } from "./quota";
import type { AutomationService } from "./schedules/service";
import type { BackgroundJobBridge } from "./background-jobs";
import type { DesktopUiBridge } from "./desktop-ui-bridge";
import type { DesignBridge } from "./design/agent-bridge";
import { registerDesignIpc } from "./design/ipc";
import type { DesignStoreService } from "./design/store";
import type { WidgetsBridge } from "./widgets/agent-bridge";
import { registerWidgetsIpc } from "./widgets/ipc";
import type { WidgetProtocolRegistry } from "./widgets/protocol";
import type { WidgetsStoreService } from "./widgets/store";
import type { SessionHandoff } from "./session-handoff";
import type { EditorBridgeServer } from "./editor-bridge";
import { diagnoseWorkspaceFile, formatWorkspaceText } from "./editor-tools";
import type { SessionService } from "./sessions";
import { SpecialistRegistry, type SpecialistPush } from "./specialists";
import type { SettingsService } from "./settings-schedules";
import type { TerminalService } from "./terminal";
import type { UpdateService } from "./updates";
import type { LiveHarnessService } from "./live-harness/service";
import {
	requireExistingPath,
	requireRecord,
	requireString,
	requireWebUrl,
} from "apex-core/validation";
import { DEFAULT_NATIVE_ENGINE, nativeEngineForModelKey } from "apex-core/native-engines";
import { NativeEngineIdSchema, AgentEngineIdSchema, CustomAcpProviderSchema, CustomAcpIdSchema } from "./native-harnesses/custom-acp-store";
import { engineStatus } from "./native-harnesses/engine-driver";
import type { McpHubService } from "./mcp-hub/service";
import type { VoiceService } from "./voice";

const decodeWatchRoots = S.decodeUnknownSync(
	S.Array(S.NonEmptyString.check(S.isMaxLength(4096), S.makeFilter((root) => !root.includes("\0"))))
		.check(S.isMaxLength(32)),
);
const coordinatorHarness = S.Literals(['pi', 'native']);
const decodeEditorPosition = S.decodeUnknownSync(S.UndefinedOr(S.Int.check(S.isGreaterThan(0), S.isLessThanOrEqualTo(2_147_483_647))));
const decodeCoordinatorHarness = S.decodeUnknownSync(S.UndefinedOr(coordinatorHarness));
const decodeCoordinatorOptions = S.decodeUnknownSync(S.UndefinedOr(S.Struct({
	harness: S.optional(coordinatorHarness),
	model: S.optional(S.NonEmptyString.check(S.isMaxLength(512))),
	thinking: S.optional(S.NonEmptyString.check(S.isMaxLength(64))),
	fast: S.optional(S.Boolean),
	permissionMode: S.optional(S.Literals(['full', 'supervised'])),
})), { onExcessProperty: 'error' });

interface Services {
	meta: AppMeta;
	startup?: { discoveryReady: Promise<void>; ready: Promise<void> };
	refreshHarnesses(): Promise<{
		meta: AppMeta;
		settings: ReturnType<SettingsService["get"]>;
	}>;
	popupApplicationMenu(
		sender: WebContents,
		menu: ApplicationMenuName,
		x: number,
		y: number,
	): boolean;
	setTitleBarTheme(
		sender: WebContents,
		theme: Exclude<ThemeMode, "system">,
	): boolean;
	projects: ProjectService;
	checkouts: { pi: CheckoutService };
	sessions: SessionService;
	sideConversations: SideConversations;
	finishTask: FinishTaskService;
	rewind: RewindService;
	sessionHandoff: SessionHandoff;
	editorBridge: EditorBridgeServer;
	extensionPathContext: ExtensionPathContext;
	agents: AgentRpcManager;
	nativeHarnesses?: NativeHarnessManager;
	coordinator: ActivityCoordinatorService;
	watches?: SessionWatchService;
	isShutdownStarted?: () => boolean;
	handoffs: HandoffService;
	terminals: TerminalService;
	backgroundJobs: Pick<BackgroundJobBridge, "list" | "stopJob" | "dismissJob">;
	desktopUi?: Pick<DesktopUiBridge, "handleResult">;
	design?: {
		store: DesignStoreService;
		bridge?: Pick<DesignBridge, "reportState">;
	};
	widgets?: {
		store: WidgetsStoreService;
		registry: WidgetProtocolRegistry;
		bridge?: Pick<WidgetsBridge, "reportState">;
	};
	workspaceMedia?: WorkspaceMediaRegistry;
	mcpHub?: McpHubService;
	git: GitService;
	plugins: PluginService;
	nativePlugins?: PluginService;
	catalog: ModelCatalogProvider;
	settings: SettingsService;
	updates: UpdateService;
	liveHarness?: LiveHarnessService;
	quota: QuotaMonitorService;
	cuaDriver: CuaDriverService;
	schedules: AutomationService;
	browser: AgentBrowserService;
	voice: VoiceService;
	pets: PetService;
	/** Applies the persisted interface scale to every live app renderer. */
	applyInterfaceZoom?(scale: number): void;
}

const HarnessIdSchema = S.Literals(["pi", "native"]);
const PermissionModeSchema = S.Literals(["full", "supervised"]);
const McpHubScopeSchema = S.Literals(["global", "project"]);
const trimmedNonEmpty = (max: number) =>
	S.String.check(S.isMaxLength(max), S.makeFilter((value) => Boolean(value.trim()) && !value.includes("\0")));

const decodeRebuildRestartOptions = S.decodeUnknownSync(
	S.UndefinedOr(
		S.Struct({
			resumeSessionId: S.optional(trimmedNonEmpty(512)),
		}),
	),
	{ onExcessProperty: "error" },
);

const decodeProjectId = S.decodeUnknownSync(trimmedNonEmpty(256).check(S.isPattern(/^[A-Za-z0-9_.:@-]+$/)));
const decodeFolderPath = S.decodeUnknownSync(trimmedNonEmpty(4096));
const completionRequestId = trimmedNonEmpty(256);
const decodeCompletionId = S.decodeUnknownSync(completionRequestId);
const decodeComposerCompletion = S.decodeUnknownSync(S.Struct({
	requestId: completionRequestId,
	cwd: trimmedNonEmpty(4096),
	draft: trimmedNonEmpty(200_000),
	recentTurns: S.optional(S.mutable(S.Array(S.Struct({
		role: S.Literals(["user", "assistant"]),
		text: S.String.check(S.isMaxLength(400)),
	}))).check(S.isMaxLength(4))),
	engine: NativeEngineIdSchema,
}));
const decodeCompletionWarm = S.decodeUnknownSync(S.Struct({
	cwd: trimmedNonEmpty(4096),
	engine: NativeEngineIdSchema,
}));
const singleLine = S.makeFilter((value: string) => !/[\r\n]/.test(value));
const decodeCompletion = S.decodeUnknownSync(S.Struct({
	requestId: completionRequestId,
	cwd: trimmedNonEmpty(4096),
	path: trimmedNonEmpty(4096).check(singleLine),
	language: trimmedNonEmpty(256).check(singleLine),
	prefix: S.String.check(S.isMaxLength(16_384)),
	suffix: S.String.check(S.isMaxLength(16_384)),
	engine: NativeEngineIdSchema,
}));

const nativeTaskFields = {
	taskId: trimmedNonEmpty(128),
	parentSessionFile: trimmedNonEmpty(4096).check(S.makeFilter(isNativeSessionFile)),
};
const decodeNativeTask = S.decodeUnknownSync(S.Struct(nativeTaskFields));
const decodeNativeRetry = S.decodeUnknownSync(S.Struct({
	...nativeTaskFields,
	modelOverride: S.optional(trimmedNonEmpty(256).check(singleLine)),
	thinkingOverride: S.optional(trimmedNonEmpty(64).check(singleLine)),
}));

const MessageNativeTaskArgsSchema = S.Struct({
	taskId: trimmedNonEmpty(128),
	message: trimmedNonEmpty(200_000),
	parentSessionFile: nativeTaskFields.parentSessionFile,
	childThreadFile: S.optional(S.String.check(S.isMinLength(1), S.isMaxLength(4096))),
});

const OpenInHarnessArgsSchema = S.Struct({
	filePath: S.String.check(S.isMinLength(1), S.isMaxLength(4096)),
	targetHarness: HarnessIdSchema,
	engine: S.optional(NativeEngineIdSchema),
});

const McpHubTargetSchema = S.Struct({
	scope: S.optional(McpHubScopeSchema),
	projectPath: S.optional(trimmedNonEmpty(1024)),
});

const McpHubIdSchema = trimmedNonEmpty(64);

const McpHubSearchArgsSchema = S.Struct({
	query: S.optional(S.String.check(S.isMaxLength(512))),
	server: S.optional(trimmedNonEmpty(64)),
	limit: S.optional(S.Number.check(S.makeFilter((n) => Number.isInteger(n) && n >= 1 && n <= 100))),
	projectPath: S.optional(trimmedNonEmpty(1024)),
});

const NativeCatalogArgsSchema = S.Struct({
	engine: NativeEngineIdSchema,
	cwd: S.optional(S.String.check(S.isMinLength(1), S.isMaxLength(4096))),
});

const decodeWorkspaceMediaArgs = S.decodeUnknownSync(
	S.Struct({
		cwd: trimmedNonEmpty(4096),
		path: trimmedNonEmpty(4096),
	}),
	{ onExcessProperty: "error" },
);

/** Historical identifiers must never route to Pi services. */
function requireHarness(value: unknown): HarnessId {
	if (value === undefined || value === "pi") return "pi";
	if (value === "native") return value;
	throw new TypeError("Invalid harness");
}

function requireApplicationMenu(value: unknown): ApplicationMenuName {
	if (
		value === "file" ||
		value === "edit" ||
		value === "view" ||
		value === "window" ||
		value === "help"
	)
		return value;
	throw new TypeError("Invalid application menu");
}

function requireMenuCoordinate(value: unknown): number {
	if (
		typeof value !== "number" ||
		!Number.isFinite(value) ||
		value < 0 ||
		value > 10_000
	)
		throw new TypeError("Invalid menu coordinate");
	return Math.round(value);
}

function requireResolvedTheme(value: unknown): Exclude<ThemeMode, "system"> {
	if (value === "light" || value === "dark") return value;
	throw new TypeError("Invalid resolved theme");
}

type IpcEvent = IpcMainInvokeEvent | IpcMainEvent;

export function isTrustedRendererUrl(
	url: string,
	expectedRendererUrl: string,
): boolean {
	try {
		const actual = new URL(url);
		const expected = new URL(expectedRendererUrl);
		// Fragments never cross the document/security boundary; allow in-document anchors only.
		actual.hash = "";
		expected.hash = "";
		return actual.href === expected.href;
	} catch {
		return false;
	}
}

export interface IpcRegistration {
	authorize(webContents: WebContents): void;
	revoke(webContentsId: number): void;
	dispose(): Promise<void>;
	/**
	 * Resolves on the renderer bootstrap's first `app:get-meta` invoke, which
	 * only reaches its handler once `verify` has admitted an authorized sender on
	 * the trusted main frame. Nothing else observes it, so no verification work
	 * is added to the shared invoke path.
	 */
	whenRendererReady: Promise<void>;
}

let activeIpcRegistration: IpcRegistration | null = null;

export function registerIpc(
	services: Services,
	expectedRendererUrl: string,
): IpcRegistration {
	if (activeIpcRegistration) {
		console.warn(
			"registerIpc called while a previous registration was still active; disposing the previous registration",
		);
		activeIpcRegistration.dispose();
	}
	const configRequests = createEffectiveConfigIpc(services);
	const authorized = new Map<number, WebContents>();
	const invokeChannels: string[] = [];
	const eventChannels: string[] = [];
	let closed = false;
	let announceRendererReady: (() => void) | null = null;
	const whenRendererReady = new Promise<void>((resolve) => {
		announceRendererReady = resolve;
	});

	const verify = (event: IpcEvent): void => {
		if (
			closed ||
			!authorized.has(event.sender.id) ||
			event.sender.isDestroyed() ||
			!event.senderFrame
		)
			throw new Error("IPC sender is not authorized");
		const trustedFrame =
			event.senderFrame === event.sender.mainFrame &&
			isTrustedRendererUrl(event.senderFrame.url, expectedRendererUrl) &&
			isTrustedRendererUrl(event.sender.getURL(), expectedRendererUrl);
		if (!trustedFrame)
			throw new Error("IPC sender is not authorized");
	};
	// Local catalog reads and quota don't use discovered executables. Other
	// invokes can start agents indirectly (e.g. via handoffs or schedules).
	const startupBarrier = (channel: string) => {
		if (!services.startup || channel.startsWith("quota:")) return;
		switch (channel) {
			case "projects:list":
			case "sessions:list":
				return;
			case "app:get-meta":
			case "settings:get":
			case "providers:catalog":
			case "plugins:list":
				return services.startup.discoveryReady;
			default:
				return services.startup.ready;
		}
	};
	const handle = (
		channel: string,
		listener: (
			event: IpcMainInvokeEvent,
			...args: unknown[]
		) => unknown | Promise<unknown>,
	): void => {
		ipcMain.removeHandler(channel);
		ipcMain.handle(channel, (event, ...args) => {
			verify(event);
			const barrier = startupBarrier(channel);
			if (barrier) {
				return barrier.then(() => {
					// A navigation or shutdown may have revoked the original frame.
					verify(event);
					return listener(event, ...args);
				});
			}
			return listener(event, ...args);
		});
		invokeChannels.push(channel);
	};
	const on = (
		channel: string,
		listener: (event: IpcMainEvent, ...args: unknown[]) => void,
	): void => {
		const wrapped = (event: IpcMainEvent, ...args: unknown[]) => {
			try {
				verify(event);
				listener(event, ...args);
			} catch (error) {
				console.warn(
					`Rejected ${channel}:`,
					error instanceof Error ? error.message : error,
				);
			}
		};
		// Symmetric with handle(): these are private fixed channels, so any prior listener is stale.
		ipcMain.removeAllListeners(channel);
		ipcMain.on(channel, wrapped);
		eventChannels.push(channel);
	};

	const projectsFor = (_harness: HarnessId) => services.projects;
	const checkoutsFor = (_harness: HarnessId) => services.checkouts.pi;
	const pluginsFor = (harness: HarnessId) => (harness === "native" ? (services.nativePlugins ?? services.plugins) : services.plugins);
	const nativeManager = () => {
		if (!services.nativeHarnesses) throw new Error("Native harness daemons are unavailable");
		return services.nativeHarnesses;
	};
	const agentsForRuntime = (_runtimeId: unknown) => services.agents;
	const sessionsForPath = async (filePath: unknown) => {
		await services.sessions.requireSessionPath(filePath);
		return { service: services.sessions };
	};

	handle("app:get-meta", () => {
		announceRendererReady?.();
		announceRendererReady = null;
		return services.meta;
	});
	handle("app:refresh-harnesses", () => services.refreshHarnesses());
	handle("app:popup-menu", (event, menu, x, y) =>
		services.popupApplicationMenu(
			event.sender,
			requireApplicationMenu(menu),
			requireMenuCoordinate(x),
			requireMenuCoordinate(y),
		),
	);
	handle("app:prepare-inspector-window", (event) => prepareInspectorWindow(event.sender));
	handle("app:set-title-bar-theme", (event, theme) =>
		services.setTitleBarTheme(event.sender, requireResolvedTheme(theme)),
	);
	handle("app:open-external", async (_event, url) => {
		try {
			if (typeof url === "string" && /^file:/i.test(url)) {
				const fileUrl = new URL(url);
				if (fileUrl.hostname) throw new TypeError("File links must refer to this computer");
				const requested = await requireExistingPath(fileURLToPath(fileUrl));
				const authorized = await services.projects.authorizePath(requested);
				const textFile = /\.(?:[cm]?[jt]sx?|jsonc?|mdx?|txt|css|scss|sass|less|xml|ya?ml|toml|ini|cfg|conf|csv|sql|graphql|gql|py|go|rs|java|kt|c|h|cpp|hpp|cs|php|rb|sh|bash|ps1|vue|svelte)$/i.test(authorized);
				if (textFile && (await stat(authorized)).isFile() && app.getApplicationNameForProtocol("vscode://")) {
					const match = /^#L([1-9]\d*)(?:-L[1-9]\d*)?$/.exec(fileUrl.hash);
					const line = match ? Number(match[1]) : undefined;
					const suffix = line !== undefined && Number.isSafeInteger(line) && line <= 2_147_483_647 ? `:${line}` : "";
					await shell.openExternal(`vscode://file${pathToFileURL(authorized).pathname}${suffix}`, { activate: true });
					return true;
				}
				const failure = await shell.openPath(authorized);
				if (failure) throw new Error(failure);
				return true;
			}
			await shell.openExternal(requireWebUrl(url, { mailto: true }), {
				activate: true,
			});
			return true;
		} catch (error) {
			console.warn(
				"Rejected app:open-external:",
				error instanceof Error ? error.message : error,
			);
			return false;
		}
	});
	handle("app:reveal-path", async (_event, path) => {
		let requested: string;
		try {
			requested = await requireExistingPath(path);
		} catch (error) {
			console.warn(
				"Rejected app:reveal-path:",
				error instanceof Error ? error.message : error,
			);
			return false;
		}
		const authorizations: Array<() => Promise<string> | string> = [
			() => services.projects.authorizePath(requested),
			() => services.sessions.requireSessionPath(requested),
			() => services.plugins.authorizeReveal(requested),
			...(services.nativePlugins ? [() => services.nativePlugins!.authorizeReveal(requested)] : []),
			...(services.design ? [() => services.design!.store.authorizeGlobalPath(requested)] : []),
			...(services.widgets ? [() => services.widgets!.store.authorizeGlobalPath(requested)] : []),
		];
		for (const authorize of authorizations) {
			let authorized: string;
			try {
				authorized = await authorize();
			} catch {
				continue; /* denial here defers to the next authorization domain */
			}
			try {
				shell.showItemInFolder(authorized);
				return true;
			} catch (error) {
				console.warn(
					"Rejected app:reveal-path:",
					error instanceof Error ? error.message : error,
				);
				return false;
			}
		}
		console.warn(
			"Rejected app:reveal-path: no authorization domain covers the path",
		);
		return false;
	});
	handle("app:resolve-browser-source", (_event, cwd, hint) => resolveBrowserSource(services.projects, cwd, hint));
	handle("app:read-workspace-image", (_event, cwd, path) => readWorkspaceImage(services.projects, cwd, path));
	handle("workspace:resolve-media", (event, cwd, path) => {
		if (!services.workspaceMedia) throw new Error("Workspace media streaming is unavailable");
		const parsed = decodeWorkspaceMediaArgs({ cwd, path });
		return resolveWorkspaceMedia(services.projects, services.workspaceMedia, event.sender, parsed.cwd, parsed.path, {
			isOwnerAuthorized: () => !closed && canSend(event.sender),
		});
	});
	handle("secrets:check-1password", () => check1Password());
	handle("secrets:store-ephemeral", (_event, label, value) => storeEphemeral(label, value));
	handle("secrets:resolve-op-reference", (_event, reference, label) => resolveOpReference(reference, label));
	handle("secrets:delete-ephemeral", (_event, id) => deleteEphemeral(id));
	handle("composer-autocomplete:warm", (_event, request) => nativeManager().warmComposerCompletion(decodeCompletionWarm(request)));
	handle("composer-autocomplete:complete", (_event, request) => nativeManager().completeComposer(decodeComposerCompletion(request)));
	handle("composer-autocomplete:cancel", (_event, requestId) => nativeManager().cancelComposerCompletion(decodeCompletionId(requestId)));
	handle("editor-autocomplete:warm", (_event, request) => nativeManager().warmEditorCompletion(decodeCompletionWarm(request)));
	handle("editor-autocomplete:complete", (_event, request) => nativeManager().completeEditor(decodeCompletion(request)));
	handle("editor-autocomplete:cancel", (_event, requestId) => nativeManager().cancelEditorCompletion(decodeCompletionId(requestId)));
	handle("editor-tools:format", (_event, root, path, text, harness) =>
		formatWorkspaceText(projectsFor(requireHarness(harness)), root, path, text),
	);
	handle("editor-tools:diagnostics", (_event, root, path, harness) =>
		diagnoseWorkspaceFile(projectsFor(requireHarness(harness)), services.editorBridge, root, path),
	);
	handle("editor-bridge:state", (_event, cwd) =>
		services.editorBridge.getState(typeof cwd === "string" ? cwd : undefined),
	);
	handle("app:open-in-vscode", async (_event, path, lineValue, columnValue) => {
		try {
			const line = decodeEditorPosition(lineValue);
			const column = decodeEditorPosition(columnValue);
			// Native and Pi share the same workspace grants.
			const authorized = await services.projects.authorizePath(await requireExistingPath(path));
			if (await services.editorBridge?.openFile(authorized, { line, column, preserveFocus: false })) return true;
			const suffix = line ? `:${line}${column ? `:${column}` : ""}` : "";
			await shell.openExternal(
				`vscode://file${pathToFileURL(authorized).pathname}${suffix}`,
				{ activate: true },
			);
			return true;
		} catch (error) {
			console.warn(
				"Rejected app:open-in-vscode:",
				error instanceof Error ? error.message : error,
			);
			return false;
		}
	});
	handle("quota:get-overview", () => services.quota.getOverview());
	handle("quota:refresh", () => services.quota.refresh());
	handle("quota:use-codex-reset", (event) =>
		services.quota.useCodexReset(async (detail) => {
			const owner = BrowserWindow.fromWebContents(event.sender);
			if (!owner || owner.isDestroyed()) return false;
			const { response } = await dialog.showMessageBox(owner, {
				type: "question",
				message: "Use one Codex reset?",
				detail,
				buttons: ["Cancel", "Use reset"],
				defaultId: 0,
				cancelId: 0,
			});
			verify(event);
			return response === 1;
		}),
	);
	handle("updates:get-state", () => services.updates.getState());
	handle("updates:check", () => services.updates.check());
	handle("updates:download-and-install", () =>
		services.updates.downloadAndInstall(),
	);
	const disabledLiveHarnessStatus = () => ({
		enabled: false,
		supervised: false,
		isPreviewClone: false,
		changeKind: "clean" as const,
		changedFiles: [] as string[],
		phase: "idle" as const,
	});
	handle("live-harness:get-status", () => {
		if (!services.liveHarness) return disabledLiveHarnessStatus();
		const status = services.liveHarness.getStatus();
		if (status.resumeSessionId) services.liveHarness.consumeResumeSession();
		return status;
	});
	handle("live-harness:check-changes", () =>
		services.liveHarness ? services.liveHarness.checkChanges() : disabledLiveHarnessStatus(),
	);
	handle("live-harness:apply-ui", () =>
		services.liveHarness
			? services.liveHarness.applyUi()
			: { ok: false, action: "none" as const, changedFiles: [], message: "Live harness controls are unavailable." },
	);
	handle("live-harness:rebuild-and-restart", (_event, options) => {
		const decoded = decodeRebuildRestartOptions(options);
		return services.liveHarness
			? services.liveHarness.rebuildAndRestart(decoded)
			: { ok: false, action: "none" as const, changedFiles: [], message: "Live harness controls are unavailable." };
	});
	handle("live-harness:reload-skills", () =>
		services.liveHarness
			? services.liveHarness.reloadSkills()
			: { ok: false, reloadedAt: "", skillCount: 0, message: "Live harness controls are unavailable." },
	);
	handle("live-harness:dismiss-rollback", () =>
		services.liveHarness ? services.liveHarness.dismissRollback() : disabledLiveHarnessStatus(),
	);

	const nativeProjects = async () => {
		const [projects, sessions] = await Promise.all([services.projects.list(), nativeManager().listSessions(undefined, false)]);
		const counts = new Map<string, number>();
		for (const session of sessions) {
			const key = workspaceKey(session.projectPath);
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
		return projects.map((project) => ({
			...project, harness: "native" as const,
			sessionCount: (project.folders ?? [project.path]).reduce((sum, folder) => sum + (counts.get(workspaceKey(folder)) ?? 0), 0),
		}));
	};
	const workspaceFileWatcher = new WorkspaceFileWatcher();
	const canSend = (contents: WebContents) =>
		!contents.isDestroyed() &&
		authorized.get(contents.id) === contents &&
		isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
		isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl);
	const projectFilesSender = (contents: WebContents) => (event: { root: string }): void => {
		if (canSend(contents)) contents.send("projects:files-changed", event);
	};
	handle("projects:watch-files", async (event, roots, harness) => {
		const selectedHarness = requireHarness(harness);
		await workspaceFileWatcher.watch(
			event.sender.id,
			decodeWatchRoots(roots),
			(root) => projectsFor(selectedHarness).authorizeReadOnlyCwd(root),
			projectFilesSender(event.sender),
		);
		return true;
	});
	handle("projects:unwatch-files", (event) => {
		workspaceFileWatcher.release(event.sender.id);
		return true;
	});
	handle("projects:list", (_event, harness) =>
		requireHarness(harness) === "native" ? nativeProjects() : services.projects.list(),
	);
	handle("projects:read-text-file", (_event, root, path, harness, options) =>
		projectsFor(requireHarness(harness)).readTextFile(root, path, options),
	);
	handle("projects:write-text-file", (_event, root, path, text, expectedRevision, harness) =>
		projectsFor(requireHarness(harness)).writeTextFile(root, path, text, expectedRevision),
	);
	handle("projects:create-file", (_event, root, path, text, harness) =>
		projectsFor(requireHarness(harness)).createFile(root, path, text),
	);
	handle("projects:create-directory", (_event, root, path, harness) =>
		projectsFor(requireHarness(harness)).createDirectory(root, path),
	);
	handle("projects:rename-path", (_event, root, oldPath, newPath, harness) =>
		projectsFor(requireHarness(harness)).renamePath(root, oldPath, newPath),
	);
	handle("projects:duplicate-path", (_event, root, path, harness) =>
		projectsFor(requireHarness(harness)).duplicatePath(root, path),
	);
	handle("projects:delete-path", (_event, root, path, harness) =>
		projectsFor(requireHarness(harness)).deletePath(root, path),
	);
	handle("projects:list-files", (_event, root, harness) =>
		projectsFor(requireHarness(harness)).listFiles(root),
	);
	handle("projects:list-checkouts", (_event, projectId, harness) =>
		checkoutsFor(requireHarness(harness)).list(projectId),
	);
	handle("projects:execute-checkout", (_event, projectId, action, harness) =>
		checkoutsFor(requireHarness(harness)).execute(projectId, action),
	);
	handle("projects:add-folder", (_event, id, harness) =>
		projectsFor(requireHarness(harness)).addFolder(decodeProjectId(id)),
	);
	handle("projects:remove-folder", (_event, id, path, harness) =>
		projectsFor(requireHarness(harness)).removeFolder(decodeProjectId(id), decodeFolderPath(path)),
	);
	handle("projects:import-code-workspace", (_event, harness) =>
		projectsFor(requireHarness(harness)).importCodeWorkspace(),
	);
	handle("projects:list-repositories", (_event, id, harness) =>
		projectsFor(requireHarness(harness)).listRepositories(decodeProjectId(id)),
	);
	handle("projects:add", (_event, harness) =>
		projectsFor(requireHarness(harness)).add(),
	);
	handle("projects:grant-inferred", (_event, path, harness) =>
		projectsFor(requireHarness(harness)).grantInferred(path),
	);
	handle("projects:remove", (_event, id, harness) =>
		projectsFor(requireHarness(harness)).remove(id),
	);
	handle("projects:touch", (_event, id, harness) =>
		projectsFor(requireHarness(harness)).touch(id),
	);
	handle("projects:pin", (_event, id, pinned, harness) =>
		projectsFor(requireHarness(harness)).setPinned(id, pinned),
	);
	handle("projects:update-scripts", (_event, id, scripts, harness) =>
		projectsFor(requireHarness(harness)).updateScripts(id, scripts),
	);
	handle("projects:mark-setup-started", (_event, id, setup, harness) =>
		projectsFor(requireHarness(harness)).markSetupStarted(id, setup),
	);
	handle("projects:finish-setup", (_event, id, setup, exitCode, harness) =>
		projectsFor(requireHarness(harness)).finishSetup(id, setup, exitCode),
	);

	handle(
		"sessions:list",
		async (_event, projectPath, includeArchived, harness, force) => {
			if (requireHarness(harness) === "native") {
				const path = projectPath === undefined ? undefined : requireString(projectPath, "projectPath", { min: 1, max: 4096 });
				return redactAgentPayload(await nativeManager().listSessions(path, includeArchived === true));
			}
			return redactAgentPayload(await services.sessions.list(projectPath, includeArchived, force));
		},
	);
	handle("sessions:create", async (_event, projectPath, harness) => {
		const selectedHarness = requireHarness(harness);
		const cwd = await projectsFor(selectedHarness).authorizePath(requireString(projectPath, "projectPath", { min: 1, max: 4096 }));
		if (selectedHarness === "native") throw new Error("Start a native agent to create a session");
		return services.sessions.create(cwd);
	});
	handle("sessions:read", async (_event, filePath) =>
		redactAgentPayload(services.nativeHarnesses && isNativeSessionFile(filePath)
			? await services.nativeHarnesses.readSession(filePath)
			: await (await sessionsForPath(filePath)).service.read(filePath)),
	);
	const specialists = new SpecialistRegistry({
		reconcileNative: (parent, receipts) => nativeManager().reconcileDelegatedTasks(parent, receipts),
		read: (filePath) =>
			services.nativeHarnesses && isNativeSessionFile(filePath)
				? services.nativeHarnesses.readSession(filePath)
				: services.sessions.read(filePath),
		requireSessionPath: async (filePath) => {
			if (services.nativeHarnesses && isNativeSessionFile(filePath)) {
				const record = await services.nativeHarnesses.getSessionRecord(filePath);
				if (record?.projectPath) {
					await services.projects.authorizePath(record.projectPath);
					return filePath;
				}
				const live = services.nativeHarnesses.list().find((rt) => rt.sessionFile === filePath);
				if (live) {
					await services.projects.authorizePath(live.cwd);
					return filePath;
				}
				throw new Error("Native session was not found or is not authorized.");
			}
			return services.sessions.requireSessionPath(filePath);
		},
	});
	const specialistSender = (contents: WebContents) => (push: SpecialistPush): void => {
		if (canSend(contents)) contents.send(push.channel, push.payload);
	};
	handle("specialists:list", (_event, filePath) => specialists.list(filePath));
	handle("specialists:track", (event, sessionFiles) =>
		specialists.track(event.sender.id, specialistSender(event.sender), sessionFiles),
	);
	handle("specialists:watch-workers", (event, workerFiles) =>
		specialists.watchWorkers(event.sender.id, specialistSender(event.sender), workerFiles),
	);
	const authorizeNativeParent = async (parent: string, write = false) => {
		const native = nativeManager();
		const live = native.list().find((runtime) => runtime.sessionFile === parent);
		const cwd = live?.cwd ?? (await native.getSessionRecord(parent))?.projectPath;
		if (!cwd) throw new Error("Parent native session is not authorized.");
		if (write) await services.projects.authorizeCwd(cwd);
		else await services.projects.authorizePath(cwd);
		return native;
	};
	handle("specialists:cancel-native-task", async (_event, request) => {
		const { taskId, parentSessionFile } = decodeNativeTask(request);
		const native = await authorizeNativeParent(parentSessionFile);
		await native.cancelDelegatedTask(taskId.trim(), parentSessionFile);
		await specialists.refreshRoster(parentSessionFile, true);
	});
	handle("specialists:retry-native-task", async (_event, request) => {
		const parsed = decodeNativeRetry(request);
		const native = await authorizeNativeParent(parsed.parentSessionFile, true);
		const result = await native.retryDelegatedTask({ ...parsed, taskId: parsed.taskId.trim() });
		await specialists.refreshRoster(parsed.parentSessionFile, true);
		return result;
	});
	handle("specialists:refresh-native-task", async (_event, request) => {
		const { taskId, parentSessionFile } = decodeNativeTask(request);
		const native = await authorizeNativeParent(parentSessionFile);
		const result = native.refreshDelegatedTask(taskId.trim(), parentSessionFile);
		await specialists.refreshRoster(parentSessionFile, true);
		return result;
	});
	handle("specialists:message-native-task", async (_event, taskId, message, parentSessionFile, childThreadFile) => {
		const parsed = S.decodeUnknownSync(MessageNativeTaskArgsSchema)({
			taskId,
			message,
			parentSessionFile,
			...(childThreadFile !== undefined && childThreadFile !== null ? { childThreadFile } : {}),
		});
		const native = await authorizeNativeParent(parsed.parentSessionFile, true);
		const liveParent = native.list().find((rt) => rt.sessionFile === parsed.parentSessionFile);
		return native.messageDelegatedTask(parsed.taskId.trim(), parsed.message.trim(), {
			parentThreadFile: parsed.parentSessionFile,
			...(parsed.childThreadFile ? { childThreadFile: parsed.childThreadFile } : {}),
			...(liveParent?.permissionMode ? { permissionMode: liveParent.permissionMode } : {}),
		});
	});
	handle("sessions:finish-review", (_event, runtimeId, filePath) => services.finishTask.review(runtimeId, filePath));
	handle("sessions:finish-confirm", (_event, runtimeId, filePath, token, confirmation) => services.finishTask.finish(runtimeId, filePath, token, confirmation));
	handle("sessions:finished-list", () => services.finishTask.list());
	handle("sessions:side-create", (_event, parentSession, options) => {
		if (isNativeSessionFile(parentSession)) throw new Error("Side conversations are only available in Pi mode.");
		return services.sideConversations.create(parentSession, options);
	});
	handle("sessions:side-list", (_event, parentSession) =>
		isNativeSessionFile(parentSession) ? [] : services.sideConversations.list(parentSession),
	);
	handle("sessions:side-get", (_event, sessionFile) =>
		isNativeSessionFile(sessionFile) ? null : services.sideConversations.get(sessionFile),
	);
	handle("sessions:side-prepare-return", (_event, runtimeId, sessionFile, text) => {
		if (isNativeSessionFile(sessionFile)) throw new Error("Side conversations are only available in Pi mode.");
		return services.sideConversations.prepareReturn(runtimeId, sessionFile, text);
	});
	handle("sessions:preview-rewind", (_event, runtimeId, filePath, entryId) => {
		if (isNativeSessionFile(filePath)) throw new Error("Rewind is only available in Pi mode.");
		return services.rewind.preview(runtimeId, filePath, entryId);
	});
	handle("sessions:rewind", (_event, runtimeId, filePath, token, options) => {
		if (isNativeSessionFile(filePath)) throw new Error("Rewind is only available in Pi mode.");
		return services.rewind.execute(runtimeId, filePath, token, options);
	});
	handle("sessions:run-receipts", (_event, filePath) => {
		const validated = requireString(filePath, "filePath", { min: 1, max: 4096 });
		return isNativeSessionFile(validated) ? [] : services.agents.runReceipts().list(validated);
	});
	handle("sessions:run-file", (_event, filePath, userEntryId, path) => {
		const validated = requireString(filePath, "filePath", { min: 1, max: 4096 });
		if (isNativeSessionFile(validated)) return null;
		return services.agents.runReceipts().file(validated, requireString(userEntryId, "user entry id"), requireString(path, "path", { min: 1, max: 4096 }));
	});
	handle("sessions:follow-up", async (_event, filePath, message, intent) => {
		const path = requireString(filePath, "filePath", { min: 1, max: 4096 });
		if (!isNativeSessionFile(path)) await sessionsForPath(path);
		return dispatchAgentCommand({ type: "follow_up", message }, (outgoing) =>
			services.coordinator.followUp(path, outgoing.message, intent),
		);
	});
	handle("handoffs:list", () => services.handoffs.list());
	handle("handoffs:destinations", (_event, source) => services.handoffs.destinations(source));
	handle("handoffs:send", (event, source, draft, proposal) => services.handoffs.send(source, draft, proposal, () => verify(event)));
	handle("handoffs:close", (_event, id) => services.handoffs.close(id));
	handle("handoffs:return", (event, id) => services.handoffs.returnReply(id, () => verify(event)));
	handle("spaces:list", () => services.coordinator.listSpaces());
	handle("spaces:create", (_event, input) => services.coordinator.createSpace(input));
	handle("spaces:update", (_event, id, input) => services.coordinator.updateSpace(id, input));
	handle("coordinator:open", async (event, spaceId, requestIdValue, optionsValue) => {
		const options = decodeCoordinatorOptions(optionsValue);
		const requestId = requestIdValue === undefined ? undefined : requireString(requestIdValue, "requestId", { min: 1, max: 64 });
		const frame = event.senderFrame;
		const attachment = await services.coordinator.open(event.sender.id, spaceId, requestId === undefined ? undefined : (history) => {
			try {
				verify(event);
				if (frame && event.senderFrame === frame) frame.send("coordinator:history", { requestId, history: redactAgentPayload(history) });
			} catch { /* Early history is optional if the renderer is no longer reachable. */ }
		}, options);
		try {
			verify(event);
			return redactAgentPayload(attachment);
		} catch (error) {
			services.coordinator.close(event.sender.id, attachment.attachmentId);
			throw error;
		}
	});
	handle("coordinator:watches:list", (_event, spaceId) => services.watches?.list(spaceId) ?? []);
	handle("coordinator:watches:watch", (_event, input) => {
		if (!services.watches) throw new Error("Session watches unavailable");
		return services.watches.watch(input);
	});
	handle("coordinator:watches:unwatch", (_event, input) => services.watches?.unwatch(input) ?? false);
	handle("coordinator:close", (event, attachmentId) => services.coordinator.close(event.sender.id, attachmentId));
	handle("coordinator:reset", (_event, spaceId, harness) => services.coordinator.reset(spaceId, decodeCoordinatorHarness(harness)));
	handle("sessions:rename", async (_event, filePath, title) =>
		services.nativeHarnesses && isNativeSessionFile(filePath)
			? services.nativeHarnesses.renameSession(filePath, requireString(title, "title", { min: 1, max: 200, trim: true }))
			: (await sessionsForPath(filePath)).service.rename(filePath, title),
	);
	handle("sessions:open-in-harness", async (_event, filePath, targetHarnessValue, engineValue) => {
		const decoded = S.decodeUnknownSync(OpenInHarnessArgsSchema)({
			filePath,
			targetHarness: targetHarnessValue,
			...(engineValue !== undefined && engineValue !== null ? { engine: engineValue } : {}),
		});
		const validatedPath = decoded.filePath;
		const targetHarness = decoded.targetHarness;
		const requestedEngine = decoded.engine;
		const sourceIsNative = isNativeSessionFile(validatedPath);
		if (sourceIsNative && targetHarness === "native") {
			const native = nativeManager();
			const existing = await native.getSessionRecord(validatedPath);
			if (!existing) throw new Error("Native session was not found.");
			await projectsFor("native").authorizePath(existing.projectPath);
			return redactAgentPayload(existing);
		}
		if (!sourceIsNative && targetHarness === "pi") {
			const resolved = await sessionsForPath(validatedPath);
			const canonicalPath = await resolved.service.requireSessionPath(validatedPath);
			const catalog = await resolved.service.list(undefined, true, false);
			const existing = catalog.find((item) => item.filePath === canonicalPath);
			if (!existing) throw new Error("Pi session was not found.");
			if (existing.role === "coordinator") throw new Error("Coordinator sessions cannot be opened as chats.");
			await projectsFor("pi").authorizePath(existing.projectPath);
			return redactAgentPayload(existing);
		}
		if (sourceIsNative && targetHarness === "pi") {
			const native = nativeManager();
			const source = await native.getSessionRecord(validatedPath);
			if (!source) throw new Error("Native session was not found.");
			const cwd = await projectsFor("pi").authorizePath(source.projectPath);
			const messages = redactAgentPayload(await native.readSession(validatedPath)) as Awaited<ReturnType<typeof native.readSession>>;
			return redactAgentPayload(await services.sessions.createFromTranscript(cwd, {
				title: redactKnownSecrets(source.title),
				messages,
				sourceFile: validatedPath,
			}));
		}
		// Pi -> Native
		const native = nativeManager();
		const resolved = await sessionsForPath(validatedPath);
		const canonicalPath = await resolved.service.requireSessionPath(validatedPath);
		const catalog = await resolved.service.list(undefined, true, false);
		const source = catalog.find((item) => item.filePath === canonicalPath);
		if (!source) throw new Error("Pi session was not found.");
		if (source.role === "coordinator") throw new Error("Coordinator sessions cannot be opened as chats.");
		const cwd = await projectsFor("native").authorizePath(source.projectPath);
		const messages = redactAgentPayload(await resolved.service.read(canonicalPath)) as Awaited<ReturnType<typeof resolved.service.read>>;
		const preferredEngine =
			requestedEngine ??
			nativeEngineForModelKey(services.settings.get().lastSelectedModels.native) ??
			"antigravity-acp";
		return redactAgentPayload(await native.importSession({
			cwd,
			title: redactKnownSecrets(source.title),
			firstPrompt: source.preview ? redactKnownSecrets(source.preview) : undefined,
			messages,
			sourceFile: canonicalPath,
			engine: preferredEngine,
		}));
	});
	handle("sessions:runtime-owners", () => services.sessionHandoff.otherOwners());
	handle("runtime:effective-config", (_event, cwd) => configRequests.run(cwd));
	const authorizeMcpTarget = async (raw: unknown): Promise<{ scope?: "global" | "project"; projectPath?: string } | undefined> => {
		if (raw === undefined || raw === null) return undefined;
		const parsed = S.decodeUnknownSync(McpHubTargetSchema)(raw);
		if (parsed.scope === "project" && !parsed.projectPath) {
			throw new TypeError("projectPath is required for project-scoped MCP servers");
		}
		const authorizedProject = parsed.projectPath
			? await services.projects.authorizePath(parsed.projectPath.trim())
			: undefined;
		return {
			...(parsed.scope ? { scope: parsed.scope } : {}),
			...(authorizedProject ? { projectPath: authorizedProject } : {}),
		};
	};
	handle("mcp-hub:list", async (_event, projectPath) => {
		if (!services.mcpHub) return [];
		if (projectPath === undefined || projectPath === null) {
			return services.mcpHub.listServers(undefined);
		}
		const requested = requireString(projectPath, "projectPath", { min: 1, max: 1024, trim: true });
		const authorized = await services.projects.authorizePath(requested);
		return services.mcpHub.listServers(authorized);
	});
	handle("mcp-hub:connect-integration", async (_event, input) => {
		if (!services.mcpHub) throw new Error("MCP Hub is unavailable");
		return services.mcpHub.connectIntegration(input);
	});
	handle("mcp-hub:upsert", async (_event, rawInput) => {
		if (!services.mcpHub) throw new Error("MCP Hub is unavailable");
		const rec = requireRecord(rawInput, "mcp server input");
		const normalized: Record<string, unknown> = { ...rec };
		if (rec.scope === "project") {
			const reqProject = requireString(rec.projectPath, "projectPath", { min: 1, max: 1024, trim: true });
			normalized.projectPath = await services.projects.authorizePath(reqProject);
		} else if (rec.projectPath !== undefined && rec.projectPath !== null && rec.projectPath !== "") {
			const reqProject = requireString(rec.projectPath, "projectPath", { min: 1, max: 1024, trim: true });
			normalized.projectPath = await services.projects.authorizePath(reqProject);
		}
		if (typeof rec.cwd === "string" && rec.cwd.trim()) {
			normalized.cwd = await services.projects.authorizePath(rec.cwd.trim());
		}
		return services.mcpHub.upsertServer(normalized);
	});
	handle("mcp-hub:remove", async (_event, id, target) => {
		if (!services.mcpHub) throw new Error("MCP Hub is unavailable");
		const parsedId = S.decodeUnknownSync(McpHubIdSchema)(id).trim();
		return services.mcpHub.removeServer(parsedId, await authorizeMcpTarget(target));
	});
	handle("mcp-hub:set-enabled", async (_event, id, enabled, target) => {
		if (!services.mcpHub) throw new Error("MCP Hub is unavailable");
		const parsedId = S.decodeUnknownSync(McpHubIdSchema)(id).trim();
		const parsedEnabled = S.decodeUnknownSync(S.Boolean)(enabled);
		return services.mcpHub.setEnabled(parsedId, parsedEnabled, await authorizeMcpTarget(target));
	});
	handle("mcp-hub:test", async (_event, id, target) => {
		if (!services.mcpHub) throw new Error("MCP Hub is unavailable");
		const parsedId = S.decodeUnknownSync(McpHubIdSchema)(id).trim();
		return services.mcpHub.testServer(parsedId, await authorizeMcpTarget(target));
	});
	handle("mcp-hub:search", async (_event, query, server, limit, projectPath) => {
		if (!services.mcpHub) return [];
		const parsed = S.decodeUnknownSync(McpHubSearchArgsSchema)({
			...(query !== undefined && query !== null ? { query } : {}),
			...(server !== undefined && server !== null && server !== "" ? { server } : {}),
			...(limit !== undefined && limit !== null ? { limit } : {}),
			...(projectPath !== undefined && projectPath !== null && projectPath !== "" ? { projectPath } : {}),
		});
		const authorizedProject = parsed.projectPath
			? await services.projects.authorizePath(parsed.projectPath.trim())
			: undefined;
		return services.mcpHub.searchTools({
			...(parsed.query !== undefined ? { query: parsed.query } : {}),
			...(parsed.server !== undefined ? { server: parsed.server.trim() } : {}),
			...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
			...(authorizedProject ? { projectPath: authorizedProject } : {}),
		});
	});
	handle("mcp-hub:sync-computer-use", async () => {
		if (!services.mcpHub) throw new Error("MCP Hub is unavailable");
		await services.cuaDriver.requireAvailable();
		const current = services.settings.get();
		if (!current.computerUseEnabled) {
			await services.settings.update({ computerUseEnabled: true });
			await services.agents.requestRuntimeEnvironmentRefresh();
		}
		return services.mcpHub.syncComputerUseServer(services.cuaDriver.executable(), true);
	});
	handle("sessions:archive", async (_event, filePath, archived) => {
		const result = services.nativeHarnesses && isNativeSessionFile(filePath)
			? services.nativeHarnesses.archiveSession(filePath, archived === true)
			: await (await sessionsForPath(filePath)).service.archive(filePath, archived);
		if (archived === true) {
			services.browser.closeForSession(filePath);
			services.terminals.unbindSession(filePath);
		}
		return result;
	});

	handle("agent:start", async (_event, rawOptions) => {
		const options = requireRecord(rawOptions, "options");
		const harness = requireHarness(options.harness);
		const session = parseNativeSessionFile(options.sessionPath);
		const model = typeof options.model === "string" ? options.model : "";
		const engine = options.engine === undefined ? undefined : S.decodeUnknownSync(AgentEngineIdSchema)(options.engine);
		const permissionMode = options.permissionMode === undefined
			? undefined
			: S.decodeUnknownSync(PermissionModeSchema)(options.permissionMode);
		if (harness === "native" || session || (engine && engine !== "pi")) {
			if (options.sessionPath !== undefined && !session) throw new TypeError("Invalid native session path");
			const explicitEngine = engine === "pi" ? undefined : engine;
			const nativeEngine = explicitEngine ?? nativeEngineForModelKey(model) ?? session?.engine ?? DEFAULT_NATIVE_ENGINE;
			const { harness: _harness, sessionPath: _sessionPath, ...nativeOptions } = options;
			return nativeManager().start({
				...nativeOptions,
				...(permissionMode ? { permissionMode } : {}),
				engine: nativeEngine,
				threadFile: session ? options.sessionPath : undefined,
				sessionId: session?.engine === nativeEngine ? session.nativeSessionId : undefined,
			});
		}
		// The manager start schema rejects unknown keys; the routing fields must
		// not reach it.
		const { harness: _harness, engine: _engine, permissionMode: _permissionMode, ...startOptions } = options;
		return services.agents.start(startOptions);
	});
	handle("agent:command", (_event, runtimeId, command) => {
		return dispatchAgentCommand(requireRecord(command, "command"), (outgoing) =>
			services.nativeHarnesses?.owns(runtimeId)
				? services.nativeHarnesses.command(runtimeId, outgoing)
				: agentsForRuntime(runtimeId).command(runtimeId, outgoing),
		);
	});
	handle("agent:stop", (_event, runtimeId) => {
		if (services.nativeHarnesses?.owns(runtimeId)) {
			return services.nativeHarnesses.stop(runtimeId);
		}
		return agentsForRuntime(runtimeId).stop(runtimeId);
	});
	handle("agent:list", () => {
		const piRuntimes = services.agents.list();
		const nativeRuntimes = services.nativeHarnesses?.list() ?? [];
		if (!nativeRuntimes.length) return piRuntimes;
		return [...piRuntimes, ...nativeRuntimes];
	});

	handle("custom-acp:list", () => nativeManager().customAcp.list());
	handle("custom-acp:save", (_event, input) => nativeManager().customAcp.save(S.decodeUnknownSync(CustomAcpProviderSchema)(input)));
	handle("custom-acp:remove", (_event, id) => nativeManager().customAcp.remove(S.decodeUnknownSync(CustomAcpIdSchema)(id)));
	handle("custom-acp:test", (_event, input) => nativeManager().testCustomAcp(S.decodeUnknownSync(S.Union([CustomAcpIdSchema, CustomAcpProviderSchema]))(input)));

	handle("native-harnesses:status", () => {
		if (!services.nativeHarnesses) {
			return {
				engines: {
					"codex-app-server": engineStatus("codex-app-server"),
					"antigravity-acp": engineStatus("antigravity-acp"),
					"claude-agent-sdk": engineStatus("claude-agent-sdk"),
				},
			};
		}
		return services.nativeHarnesses.status();
	});
	handle("native-harnesses:catalog", (_event, engine, cwd) => {
		const parsed = S.decodeUnknownSync(NativeCatalogArgsSchema)({
			engine,
			...(cwd !== undefined && cwd !== null ? { cwd } : {}),
		});
		return nativeManager().catalog(parsed.engine, parsed.cwd);
	});
	handle("native-harnesses:relay", (_event, request) => {
		if (!services.nativeHarnesses) {
			throw new Error("Native harness daemons are unavailable");
		}
		return services.nativeHarnesses.relay(request);
	});

	const piProviderCatalog = async (force = false) => {
		const settings = services.settings.get();
		const providers = new Set(settings.piDisabledProviders);
		const models = new Set(settings.piDisabledModels);
		return services.catalog.catalog(force, providers, models);
	};
	const providerCatalogs = {
		pi: piProviderCatalog,
		native: (force = false) => {
			const settings = services.settings.get();
			return nativeManager().nativeCatalog(new Set(settings.piDisabledProviders), new Set(settings.piDisabledModels), force);
		},
	};
	/** Desktop-owned provider/model visibility settings keys per harness. */
	const disabledProvidersKeys = {
		pi: "piDisabledProviders", native: "piDisabledProviders",
	} as const;
	const disabledModelsKeys = {
		pi: "piDisabledModels", native: "piDisabledModels",
	} as const;
	handle("providers:catalog", (_event, force, harness) =>
		providerCatalogs[requireHarness(harness)](force === true),
	);
	handle(
		"providers:set-enabled",
		async (_event, providerId, enabled, harness) => {
			const target = requireHarness(harness);
			const id = requireString(providerId, "providerId", {
				min: 1,
				max: 128,
				trim: true,
			});
			if (typeof enabled !== "boolean")
				throw new TypeError("enabled must be a boolean");
			const catalog = await providerCatalogs[target]();
			if (!catalog.providers.some((provider) => provider.id === id))
				throw new Error("Provider was not found");
			const providerSettingsKey = disabledProvidersKeys[target];
			const modelSettingsKey = disabledModelsKeys[target];
			const settings = services.settings.get();
			const disabledProviders = new Set(settings[providerSettingsKey]);
			const disabledModels = new Set(settings[modelSettingsKey]);
			if (enabled) {
				disabledProviders.delete(id);
				for (const model of catalog.models)
					if (model.provider === id) disabledModels.delete(model.key);
			} else disabledProviders.add(id);
			await services.settings.update({
				[providerSettingsKey]: [...disabledProviders].sort(),
				[modelSettingsKey]: [...disabledModels].sort(),
			});
			return providerCatalogs[target]();
		},
	);
	handle("providers:set-disabled", async (_event, providerIds, harness) => {
		const target = requireHarness(harness);
		if (!Array.isArray(providerIds) || providerIds.length > 256)
			throw new TypeError("providerIds must be a bounded array");
		const ids = [
			...new Set(
				providerIds.map((value, index) =>
					requireString(value, `providerIds[${index}]`, {
						min: 1,
						max: 128,
						trim: true,
					}),
				),
			),
		].sort();
		const catalog = await providerCatalogs[target]();
		const known = new Set(catalog.providers.map((provider) => provider.id));
		if (ids.some((id) => !known.has(id)))
			throw new Error("Provider was not found");
		const providerSettingsKey = disabledProvidersKeys[target];
		const modelSettingsKey = disabledModelsKeys[target];
		const settings = services.settings.get();
		const otherProviders = settings[providerSettingsKey].filter((id) => !known.has(id));
		const disabledModels = ids.length ? settings[modelSettingsKey]
			: settings[modelSettingsKey].filter((key) => !known.has(key.split("/")[0]));
		await services.settings.update({
			[providerSettingsKey]: [...otherProviders, ...ids].sort(),
			[modelSettingsKey]: disabledModels,
		});
		return providerCatalogs[target]();
	});
	handle(
		"providers:set-model-enabled",
		async (_event, modelKey, enabled, harness) => {
			const target = requireHarness(harness);
			const key = requireString(modelKey, "modelKey", {
				min: 3,
				max: 385,
				trim: true,
			});
			if (typeof enabled !== "boolean")
				throw new TypeError("enabled must be a boolean");
			const catalog = await providerCatalogs[target]();
			const model = catalog.models.find((candidate) => candidate.key === key);
			if (!model) throw new Error("Model was not found");
			const provider = catalog.providers.find(
				(candidate) => candidate.id === model.provider,
			);
			if (!provider) throw new Error("Provider was not found");
			const providerSettingsKey = disabledProvidersKeys[target];
			const modelSettingsKey = disabledModelsKeys[target];
			const settings = services.settings.get();
			const disabledProviders = new Set(settings[providerSettingsKey]);
			const disabledModels = new Set(settings[modelSettingsKey]);
			const siblingKeys = catalog.models
				.filter((candidate) => candidate.provider === model.provider)
				.map((candidate) => candidate.key);
			if (enabled) {
				if (!provider.enabled) {
					disabledProviders.delete(model.provider);
					for (const siblingKey of siblingKeys)
						if (siblingKey !== key) disabledModels.add(siblingKey);
				}
				disabledModels.delete(key);
			} else {
				disabledModels.add(key);
				if (!siblingKeys.some((siblingKey) => !disabledModels.has(siblingKey)))
					disabledProviders.add(model.provider);
			}
			await services.settings.update({
				[providerSettingsKey]: [...disabledProviders].sort(),
				[modelSettingsKey]: [...disabledModels].sort(),
			});
			return providerCatalogs[target]();
		},
	);

	handle("voice:credential-status", () => services.voice.credentialStatus());
	handle("voice:save-api-key", (_event, provider, apiKey) =>
		services.voice.saveApiKey(provider, apiKey),
	);
	handle("voice:delete-api-key", (_event, provider) =>
		services.voice.deleteApiKey(provider),
	);
	handle("voice:create-realtime-call", (_event, request) =>
		services.voice.createRealtimeCall(request),
	);
	handle("voice:transcribe", (_event, request) =>
		services.voice.transcribe(request),
	);
	handle("voice:test-self-hosted", (_event, request) =>
		services.voice.testSelfHosted(request),
	);
	handle("voice:execute-tool", (_event, request, harness) =>
		services.voice.executeTool(request, requireHarness(harness)),
	);

	handle("pets:list", () => services.pets.list());
	handle("pets:sprite", (_event, id) => services.pets.sprite(id));

	handle("terminal:create", (event, options) =>
		services.terminals.create(event.sender, options),
	);
	handle("terminal:bind-session", (event, terminalId, sessionPath) =>
		services.terminals.bindSession(event.sender, terminalId, sessionPath),
	);
	on("terminal:input", (event, terminalId, data) =>
		services.terminals.input(event.sender, terminalId, data),
	);
	on("terminal:resize", (event, terminalId, cols, rows) =>
		services.terminals.resize(event.sender, terminalId, cols, rows),
	);
	on("terminal:set-active-context", (event, terminalId, context) =>
		services.terminals.setActiveContext(event.sender, terminalId, context),
	);
	on("terminal:clear-active-context", (event, terminalId) =>
		services.terminals.clearActiveContext(event.sender, terminalId),
	);
	handle("terminal:kill", (event, terminalId) =>
		services.terminals.kill(event.sender, terminalId),
	);
	handle("background-jobs:list", () => services.backgroundJobs.list());
	handle("background-jobs:stop", (_event, key) =>
		services.backgroundJobs.stopJob(key),
	);
	handle("background-jobs:dismiss", (_event, key) =>
		services.backgroundJobs.dismissJob(key),
	);

	handle("desktop-ui:respond", (_event, result) => {
		services.desktopUi?.handleResult(result);
	});

	const gitCwd = S.decodeUnknownSync(trimmedNonEmpty(4096));
	const gitPath = S.decodeUnknownSync(S.UndefinedOr(trimmedNonEmpty(4096)));
	const gitSha = S.decodeUnknownSync(S.String.check(S.isPattern(/^[0-9a-f]{7,40}$/i)));
	const commitLimit = S.decodeUnknownSync(S.UndefinedOr(S.Int.check(S.isBetween({ minimum: 1, maximum: 100 }))));
	const pushOptions = S.decodeUnknownSync(S.UndefinedOr(S.Struct({ setUpstream: S.optional(S.Boolean) })));
	const prInput = S.decodeUnknownSync(S.Struct({
		title: trimmedNonEmpty(256), base: S.optional(trimmedNonEmpty(255)), draft: S.optional(S.Boolean),
		body: S.optional(S.String.check(S.isMaxLength(20_000), S.makeFilter(value => !value.includes("\0")))),
	}));
	handle("taskWorkflow:cleanup-worktree", (_event, runtimeId, session, token, confirmation, options) => {
		const id = S.decodeUnknownSync(trimmedNonEmpty(256));
		return services.finishTask.cleanupWorktree(id(runtimeId), gitCwd(session), id(token),
			S.decodeUnknownSync(S.Literal("remove-worktree"))(confirmation),
			S.decodeUnknownSync(S.UndefinedOr(S.Struct({ deleteBranch: S.optional(S.Boolean) })))(options));
	});
	handle("git:push", (_event, cwd, options) => services.git.push(gitCwd(cwd), pushOptions(options)));
	handle("git:branch-diff", (_event, cwd, path) => services.git.branchDiff(gitCwd(cwd), gitPath(path)));
	handle("git:commits", (_event, cwd, limit) => services.git.commits(gitCwd(cwd), commitLimit(limit)));
	handle("git:commit-diff", (_event, cwd, sha, path) => services.git.commitDiff(gitCwd(cwd), gitSha(sha), gitPath(path)));
	handle("git:pr-status", (_event, cwd) => services.git.prStatus(gitCwd(cwd)));
	handle("git:create-pr", (_event, cwd, input) => services.git.createPr(gitCwd(cwd), prInput(input)));
	handle("git:status", (_event, cwd) => services.git.status(cwd));
	handle("git:diff", (_event, cwd, path, staged) =>
		services.git.diff(cwd, path, staged),
	);
	handle("git:stage", (_event, cwd, paths) => services.git.stage(cwd, paths));
	handle("git:unstage", (_event, cwd, paths) =>
		services.git.unstage(cwd, paths),
	);
	handle("git:restore", (_event, cwd, paths) =>
		services.git.restore(cwd, paths),
	);
	handle("git:commit", (_event, cwd, message) =>
		services.git.commit(cwd, message),
	);

	handle("plugins:list", (_event, projectPath, harness) =>
		pluginsFor(requireHarness(harness)).list(projectPath),
	);
	handle("plugins:install", (_event, source, harness) =>
		pluginsFor(requireHarness(harness)).install(source),
	);
	handle("plugins:install-extension", (_event, input, harness) =>
		pluginsFor(requireHarness(harness)).installExtension(input),
	);
	handle("plugins:set-mcp-support", (_event, enabled, harness) =>
		pluginsFor(requireHarness(harness)).setMcpSupport(enabled),
	);
	handle("plugins:connect-mcp", (_event, input, harness) =>
		pluginsFor(requireHarness(harness)).connectMcp(input),
	);
	handle("plugins:set-mcp-enabled", (_event, input, harness) =>
		pluginsFor(requireHarness(harness)).setMcpEnabled(input),
	);
	handle("plugins:set-skill-enabled", (_event, input, harness) =>
		pluginsFor(requireHarness(harness)).setSkillEnabled(input),
	);
	handle("plugins:mutate-capability", (_event, input, harness) =>
		pluginsFor(requireHarness(harness)).mutateCapability(input),
	);

	handle("settings:get", () => services.settings.get());
	handle("settings:update", async (_event, patch) => {
		const previous = services.settings.get();
		const patchRecord = requireRecord(patch, "settings patch");
		if (patchRecord.computerUseEnabled === true && !previous.computerUseEnabled)
			await services.cuaDriver.requireAvailable();
		const settings = await services.settings.update(patch);
		if (settings.interfaceFontScale !== previous.interfaceFontScale)
			services.applyInterfaceZoom?.(settings.interfaceFontScale);
		if (settings.computerUseEnabled !== previous.computerUseEnabled) {
			await services.mcpHub?.syncComputerUseServer(
				services.cuaDriver.executable(),
				settings.computerUseEnabled,
			);
		}
		if (
			settings.askUserEnabled !== previous.askUserEnabled ||
			settings.browserEnabled !== previous.browserEnabled ||
			settings.computerUseEnabled !== previous.computerUseEnabled
		) {
			await Promise.all([
				services.agents.requestRuntimeEnvironmentRefresh(),
			]);
		}
		return settings;
	});
	handle("settings:reset-browser-data", () =>
		services.settings.resetBrowserData(),
	);

	if (services.design) {
		registerDesignIpc({
			store: services.design.store,
			bridge: services.design.bridge,
			authorizeProjectPath: (requested) => services.projects.authorizePath(requested),
			handle,
		});
	}

	const unsubscribeDesignChanges = services.design?.store.onWorkspaceChanged(
		(event) => {
			for (const [id, contents] of authorized) {
				if (contents.isDestroyed()) {
					authorized.delete(id);
					continue;
				}
				if (
					isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
					isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
				) {
					contents.send("design:event", {
						type: "workspace-changed",
						...event,
					});
				}
			}
		},
	);

	if (services.widgets) {
		registerWidgetsIpc({
			store: services.widgets.store,
			registry: services.widgets.registry,
			bridge: services.widgets.bridge,
			authorizeProjectPath: (requested) => services.projects.authorizePath(requested),
			handle,
		});
	}

	const unsubscribeWidgetsChanges = services.widgets?.store.onWidgetsChanged(
		(event) => {
			const payload =
				event.kind === "state"
					? {
							type: "state-changed" as const,
							...(event.cwd ? { cwd: event.cwd } : {}),
							slug: event.slug,
							source: event.source,
							stateRevision: event.stateRevision,
						}
					: {
							type: "widgets-changed" as const,
							...(event.cwd ? { cwd: event.cwd } : {}),
							...(event.slug ? { slug: event.slug } : {}),
							reason: event.reason,
						};
			for (const [id, contents] of authorized) {
				if (contents.isDestroyed()) {
					authorized.delete(id);
					continue;
				}
				if (
					isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
					isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
				) {
					contents.send("widgets:event", payload);
				}
			}
		},
	);

	handle("browser:extension-status", () =>
		services.browser.getExtensionStatus(),
	);
	const browserSession = (value: unknown) =>
		requireString(value, "sessionKey", { min: 1, max: 4096 });
	const browserTab = (value: unknown) =>
		requireString(value, "tabId", { min: 1, max: 64 });
	handle("browser:set-active-session", (_event, sessionKey) =>
		services.browser.setActiveSession(
			sessionKey === null ? null : browserSession(sessionKey),
		),
	);
	handle("browser:set-tab-paused", (_event, sessionKey, tabId, paused) => {
		if (typeof paused !== "boolean")
			throw new TypeError("paused must be a boolean");
		return services.browser.setTabPaused(
			browserSession(sessionKey),
			browserTab(tabId),
			paused,
		);
	});
	handle("browser:set-tab-picking", (_event, sessionKey, tabId, picking) => {
		if (typeof picking !== "boolean")
			throw new TypeError("picking must be a boolean");
		return services.browser.setTabPicking(
			browserSession(sessionKey),
			browserTab(tabId),
			picking,
		);
	});
	handle("browser:pop-out-tab", (_event, sessionKey, tabId) =>
		services.browser.popOutTab(browserSession(sessionKey), browserTab(tabId)),
	);
	handle("browser:focus-extension-tab", (_event, sessionKey, tabId) =>
		services.browser.focusExtensionTab(
			browserSession(sessionKey),
			browserTab(tabId),
		),
	);
	handle(
		"browser:capture-selection",
		(_event, sessionKey, tabId, pageUrl, selector) =>
			services.browser.captureSelection(
				browserSession(sessionKey),
				browserTab(tabId),
				pageUrl,
				selector,
			),
	);
	handle(
		"browser:reveal-selection",
		(_event, sessionKey, tabId, pageUrl, selector) =>
			services.browser.revealSelection(
				browserSession(sessionKey),
				browserTab(tabId),
				pageUrl,
				selector,
			),
	);
	handle("browser:clear-selection", (_event, sessionKey, tabId, captureId) =>
		services.browser.clearSelection(
			browserSession(sessionKey),
			browserTab(tabId),
			captureId,
		),
	);
	handle("browser:state", () => services.browser.state());
	handle("browser:attach-tab", (_event, tabId, webContentsId) =>
		services.browser.attachTab(tabId, webContentsId),
	);
	handle("browser:select-tab", (_event, tabId) =>
		services.browser.selectTab(tabId),
	);
	handle("browser:close-tab", (_event, tabId) =>
		services.browser.closeTab(tabId),
	);
	handle("browser:set-preview-context", (_event, webContentsId, sessionFile) =>
		services.browser.setPreviewContext(webContentsId, sessionFile),
	);
	handle("browser:navigate-tab", (_event, tabId, action, url) =>
		services.browser.navigateTab(tabId, action, url),
	);

	handle("schedules:list", (_event, harness) =>
		services.schedules.list(requireHarness(harness)),
	);
	const requirePiScheduleId = (id: unknown) => {
		const task = services.schedules.get(id);
		requireHarness(task.harness);
		return task.id;
	};
	handle("schedules:preview", (_event, timing, count) =>
		services.schedules.preview(timing, count),
	);
	handle("schedules:create", (_event, input, harness) =>
		services.schedules.create(input, "user", requireHarness(harness)),
	);
	handle("schedules:update", (_event, id, patch) =>
		services.schedules.update(requirePiScheduleId(id), patch),
	);
	handle("schedules:pause", (_event, id) => services.schedules.pause(requirePiScheduleId(id)));
	handle("schedules:resume", (_event, id) => services.schedules.resume(requirePiScheduleId(id)));
	handle("schedules:delete", (_event, id) => services.schedules.delete(requirePiScheduleId(id)));
	handle("schedules:run-now", (_event, id) => services.schedules.runNow(requirePiScheduleId(id)));

	const forwardSessionChange = (change: SessionChangeEvent): void => {
		specialists.notifySessionChange(change);
		for (const [id, contents] of authorized) {
			if (contents.isDestroyed()) {
				authorized.delete(id);
				continue;
			}
			if (
				isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
				isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
			)
				contents.send("sessions:changed", change);
		}
	};
	const unsubscribeNativeRoster = services.nativeHarnesses?.onSessionsChanged?.((change) => specialists.notifySessionChange(change));
	const unsubscribeSessionChanges =
		services.sessions.onDidChange(forwardSessionChange);
	const scheduleSubscription = services.schedules.onDidChange((change) => {
		for (const [id, contents] of authorized) {
			if (contents.isDestroyed()) {
				authorized.delete(id);
				continue;
			}
			if (
				isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
				isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
			)
				contents.send("schedules:changed", change);
		}
	});
	const unsubscribeScheduleChanges =
		typeof scheduleSubscription === "function"
			? scheduleSubscription
			: () => undefined;
	const forwardRendererEvent = (channel: string, payload: unknown) => {
		if (closed || services.isShutdownStarted?.()) return;
		for (const contents of authorized.values()) {
			if (!contents.isDestroyed() && isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
				&& isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send(channel, payload);
		}
	};
	const unsubscribeEditor = services.editorBridge?.onStateChanged((state) => forwardRendererEvent("editor-bridge:state", state));
	services.liveHarness?.setEventSink((status) => forwardRendererEvent("live-harness:status", status));
	const unsubscribeLiveHarness = services.liveHarness ? () => services.liveHarness?.setEventSink(null) : undefined;
	const unsubscribeWatches = services.watches?.onChanged((rows) => forwardRendererEvent("coordinator:watches:changed", rows));
	const unsubscribeAlerts = services.watches?.onAlert((alert) => forwardRendererEvent("coordinator:alert", alert));
	const unsubscribeHandoffs = services.handoffs?.onChanged(() => {
		for (const contents of authorized.values()) {
			if (!contents.isDestroyed() && isTrustedRendererUrl(contents.getURL(), expectedRendererUrl)
				&& isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)) contents.send("handoffs:changed");
		}
	});
	const unsubscribeQuotaChanges = services.quota?.onChanged((overview) => {
		for (const [id, contents] of authorized) {
			if (contents.isDestroyed()) {
				authorized.delete(id);
				continue;
			}
			if (
				isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
				isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
			)
				contents.send("quota:changed", overview);
		}
	});
	const unsubscribeExtensionStatus =
		services.browser.onExtensionStatusChanged?.((status) => {
			for (const [id, contents] of authorized) {
				if (contents.isDestroyed()) {
					authorized.delete(id);
					continue;
				}
				if (
					isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
					isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
				)
					contents.send("browser:extension-status-changed", status);
			}
		});
	const browserSubscription = services.browser.onDidChange((state) => {
		for (const [id, contents] of authorized) {
			if (contents.isDestroyed()) {
				authorized.delete(id);
				continue;
			}
			if (
				isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
				isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
			)
				contents.send("browser:changed", state);
		}
	});
	const unsubscribeBrowserChanges =
		typeof browserSubscription === "function"
			? browserSubscription
			: () => undefined;
	const pointerSubscription = services.browser.onPointer((event) => {
		for (const [id, contents] of authorized) {
			if (contents.isDestroyed()) {
				authorized.delete(id);
				continue;
			}
			if (
				isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
				isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
			)
				contents.send("browser:pointer", event);
		}
	});
	const unsubscribeBrowserPointer =
		typeof pointerSubscription === "function"
			? pointerSubscription
			: () => undefined;
	const activitySubscription = services.browser.onActivity((event) => {
		for (const [id, contents] of authorized) {
			if (contents.isDestroyed()) {
				authorized.delete(id);
				continue;
			}
			if (
				isTrustedRendererUrl(contents.getURL(), expectedRendererUrl) &&
				isTrustedRendererUrl(contents.mainFrame.url, expectedRendererUrl)
			)
				contents.send("browser:activity", event);
		}
	});
	const unsubscribeBrowserActivity =
		typeof activitySubscription === "function"
			? activitySubscription
			: () => undefined;

	const registration: IpcRegistration = {
		whenRendererReady,
		authorize(webContents) {
			if (!closed) authorized.set(webContents.id, webContents);
		},
		revoke(webContentsId) {
			authorized.delete(webContentsId);
			specialists.release(webContentsId);
			workspaceFileWatcher.release(webContentsId);
			services.workspaceMedia?.revokeOwner(webContentsId);
			services.coordinator?.releaseOwner(webContentsId);
			void services.terminals.killOwner(webContentsId).catch((error) => {
				console.warn("Failed to stop revoked renderer terminals:", error);
			});
		},
		dispose() {
			if (closed) return configRequests.dispose();
			closed = true;
			if (activeIpcRegistration === registration) activeIpcRegistration = null;
			authorized.clear();
			services.workspaceMedia?.dispose();
			services.coordinator?.dispose();
			unsubscribeExtensionStatus?.();
			unsubscribeDesignChanges?.();
			unsubscribeWidgetsChanges?.();
			unsubscribeNativeRoster?.();
			unsubscribeSessionChanges();
			unsubscribeEditor?.();
			unsubscribeLiveHarness?.();
			unsubscribeWatches?.();
			unsubscribeAlerts?.();
			unsubscribeHandoffs?.();
			unsubscribeQuotaChanges?.();
			specialists.dispose();
			workspaceFileWatcher.dispose();
			if (typeof unsubscribeScheduleChanges === "function")
				unsubscribeScheduleChanges();
			if (typeof unsubscribeBrowserChanges === "function")
				unsubscribeBrowserChanges();
			if (typeof unsubscribeBrowserPointer === "function")
				unsubscribeBrowserPointer();
			if (typeof unsubscribeBrowserActivity === "function")
				unsubscribeBrowserActivity();
			for (const channel of invokeChannels) ipcMain.removeHandler(channel);
			// Event listeners are removed wholesale only for our private fixed channels.
			for (const channel of eventChannels) ipcMain.removeAllListeners(channel);
			return configRequests.dispose();
		},
	};
	activeIpcRegistration = registration;
	return registration;
}
