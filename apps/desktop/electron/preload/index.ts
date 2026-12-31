import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
	AgentBrowserActivityEvent,
	AgentBrowserExtensionStatus,
	AgentBrowserPointerEvent,
	AgentBrowserState,
	AppUpdateState,
	ApexEventEnvelope,
	BackgroundJobEvent,
	DesignBridgeEvent,
	DesktopUiCommand,
	ApexApi,
	CoordinatorAttachment,
	CoordinatorHistory,
	HandoffOpenAlertPayload,
	LiveHarnessStatus,
	QuotaOverview,
	ScheduleChangeEvent,
	SessionChangeEvent,
	SpecialistRosterChange,
	SpecialistWorkerChange,
	TerminalDataEvent,
	TerminalExitEvent,
	WidgetBridgeEvent,
} from "../../src/types/api";

function subscribe<T>(
	channel: string,
	callback: (payload: T) => void,
): () => void {
	if (typeof callback !== "function")
		throw new TypeError("callback must be a function");
	const listener = (
		_event: Electron.IpcRendererEvent,
		payload: unknown,
	): void => {
		if (typeof payload === "object" && payload !== null) callback(payload as T);
	};
	ipcRenderer.on(channel, listener);
	return () => {
		ipcRenderer.removeListener(channel, listener);
	};
}

function subscribeSignal(channel: string, callback: () => void): () => void {
	if (typeof callback !== "function")
		throw new TypeError("callback must be a function");
	const listener = (): void => callback();
	ipcRenderer.on(channel, listener);
	return () => {
		ipcRenderer.removeListener(channel, listener);
	};
}

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
	return ipcRenderer.invoke(channel, ...args).catch((error: unknown) => {
		if (!(error instanceof Error)) throw error;
		const match =
			/^Error invoking remote method '[^']+': ([A-Za-z_$][\w$]*): ([\s\S]*)$/.exec(
				error.message,
			);
		if (!match) throw error;
		console.error("Electron IPC invocation failed:", error);
		const unwrapped = new Error(match[2]);
		Object.setPrototypeOf(unwrapped, Object.getPrototypeOf(error));
		unwrapped.name = error.name;
		Object.defineProperty(unwrapped, "cause", {
			value: error,
			configurable: true,
		});
		throw unwrapped;
	});
}

// The window can already be maximized when the renderer subscribes after a reload.
let maximized = false;
const windowModeListeners = new Set<(value: boolean) => void>();
function setWindowMode(value: boolean) {
	maximized = value;
	for (const listener of windowModeListeners) listener(value);
}
subscribeSignal("app:window-maximized", () => setWindowMode(true));
subscribeSignal("app:window-restored", () => setWindowMode(false));

let nextCoordinatorOpen = 0;

const api: ApexApi = {
	secrets: {
		check1Password: () => invoke("secrets:check-1password"),
		storeEphemeral: (label, value) => invoke("secrets:store-ephemeral", label, value),
		resolveOpReference: (...args) => invoke("secrets:resolve-op-reference", ...args),
		deleteEphemeral: (id) => invoke("secrets:delete-ephemeral", id),
	},
	composerAutocomplete: {
		warm: (request) => invoke("composer-autocomplete:warm", request),
		complete: (request) => invoke("composer-autocomplete:complete", request),
		cancel: (requestId) => invoke("composer-autocomplete:cancel", requestId),
	},
	editorAutocomplete: {
		warm: (request) => invoke("editor-autocomplete:warm", request),
		complete: (request) => invoke("editor-autocomplete:complete", request),
		cancel: (requestId) => invoke("editor-autocomplete:cancel", requestId),
	},
	editorTools: {
		format: (...args) => invoke("editor-tools:format", ...args),
		diagnostics: (...args) => invoke("editor-tools:diagnostics", ...args),
	},
	editorBridge: {
		getState: (cwd) => invoke("editor-bridge:state", cwd),
		onStateChanged: (callback) => subscribe("editor-bridge:state", callback),
		onAsk: (callback) => subscribe("editor-bridge:ask", callback),
	},
	app: {
		getMeta: () => invoke("app:get-meta"),
		refreshHarnesses: () => invoke("app:refresh-harnesses"),
		openExternal: (url) => invoke("app:open-external", url),
		revealPath: (path) => invoke("app:reveal-path", path),
		openInVsCode: (...args) => invoke("app:open-in-vscode", ...args),
		resolveBrowserSource: (cwd, hint) => invoke("app:resolve-browser-source", cwd, hint),
		readWorkspaceImage: (cwd, path) => invoke("app:read-workspace-image", cwd, path),
		popupMenu: (menu, x, y) => invoke("app:popup-menu", menu, x, y),
		setTitleBarTheme: (theme) => invoke("app:set-title-bar-theme", theme),
		prepareInspectorWindow: () => invoke("app:prepare-inspector-window"),
		onWindowMaximizedChange: (callback) => {
			if (typeof callback !== "function") throw new TypeError("callback must be a function");
			callback(maximized);
			windowModeListeners.add(callback);
			return () => { windowModeListeners.delete(callback); };
		},
		onBrowserEscape: (callback) => subscribe("app:browser-escape", callback),
		onOpenSettings: (callback) =>
			subscribeSignal("app:open-settings", callback),
		pathForFile: (file) => {
			if (!(file instanceof File)) throw new TypeError("file must be a File");
			return webUtils.getPathForFile(file);
		},
	},
	workspace: {
		resolveMedia: (cwd, path) => invoke("workspace:resolve-media", cwd, path),
	},
	handoffs: {
		destinations: (source) => invoke("handoffs:destinations", source),
		list: () => invoke("handoffs:list"),
		send: (source, draft, proposal) => invoke("handoffs:send", source, draft, proposal),
		close: (id) => invoke("handoffs:close", id),
		returnReply: (id) => invoke("handoffs:return", id),
		onChanged: (listener) => subscribeSignal("handoffs:changed", listener),
		onOpenAlert: (listener) => subscribe<HandoffOpenAlertPayload>("handoffs:open-alert", listener),
	},
	quota: {
		getOverview: () => invoke("quota:get-overview"),
		refresh: () => invoke("quota:refresh"),
		useCodexReset: () => invoke("quota:use-codex-reset"),
		onChanged: (callback) => subscribe<QuotaOverview>("quota:changed", callback),
	},
	updates: {
		getState: () => invoke("updates:get-state"),
		check: () => invoke("updates:check"),
		downloadAndInstall: () => invoke("updates:download-and-install"),
		onChanged: (callback) =>
			subscribe<AppUpdateState>("updates:changed", callback),
	},
	liveHarness: {
		getStatus: () => invoke("live-harness:get-status"),
		checkChanges: () => invoke("live-harness:check-changes"),
		applyUi: () => invoke("live-harness:apply-ui"),
		rebuildAndRestart: (options) =>
			options === undefined
				? invoke("live-harness:rebuild-and-restart")
				: invoke("live-harness:rebuild-and-restart", options),
		reloadSkills: () => invoke("live-harness:reload-skills"),
		dismissRollback: () => invoke("live-harness:dismiss-rollback"),
		onStatusChanged: (callback) =>
			subscribe<LiveHarnessStatus>("live-harness:status", callback),
	},
	projects: {
		list: (harness) => invoke("projects:list", harness),
		watchFiles: (roots, harness) => invoke("projects:watch-files", roots, harness),
		unwatchFiles: () => invoke("projects:unwatch-files"),
		onFilesChanged: (callback) => subscribe("projects:files-changed", callback),
		duplicatePath: (root, path, harness) => invoke("projects:duplicate-path", root, path, harness),
		listFiles: (root, harness) => invoke("projects:list-files", root, harness),
		readTextFile: (root, path, harness, options) =>
			options === undefined
				? invoke("projects:read-text-file", root, path, harness)
				: invoke("projects:read-text-file", root, path, harness, options),
		writeTextFile: (root, path, text, expectedRevision, harness) =>
			invoke("projects:write-text-file", root, path, text, expectedRevision, harness),
		createFile: (root, path, text, harness) =>
			invoke("projects:create-file", root, path, text, harness),
		createDirectory: (root, path, harness) =>
			invoke("projects:create-directory", root, path, harness),
		renamePath: (root, oldPath, newPath, harness) =>
			invoke("projects:rename-path", root, oldPath, newPath, harness),
		deletePath: (root, path, harness) =>
			invoke("projects:delete-path", root, path, harness),
		listCheckouts: (projectId, harness) =>
			invoke("projects:list-checkouts", projectId, harness),
		executeCheckout: (projectId, action, harness) =>
			invoke("projects:execute-checkout", projectId, action, harness),
		addFolder: (id, harness) => invoke("projects:add-folder", id, harness),
		removeFolder: (id, path, harness) => invoke("projects:remove-folder", id, path, harness),
		importCodeWorkspace: (harness) => invoke("projects:import-code-workspace", harness),
		listRepositories: (id, harness) => invoke("projects:list-repositories", id, harness),
		add: (harness) => invoke("projects:add", harness),
		grantInferred: (path, harness) =>
			invoke("projects:grant-inferred", path, harness),
		remove: (id, harness) => invoke("projects:remove", id, harness),
		touch: (id, harness) => invoke("projects:touch", id, harness),
		setPinned: (id, pinned, harness) =>
			invoke("projects:pin", id, pinned, harness),
		updateScripts: (id, scripts, harness) =>
			invoke("projects:update-scripts", id, scripts, harness),
		markSetupStarted: (id, setup, harness) =>
			invoke("projects:mark-setup-started", id, setup, harness),
		finishSetup: (id, setup, exitCode, harness) =>
			invoke("projects:finish-setup", id, setup, exitCode, harness),
	},
	spaces: {
		list: () => invoke("spaces:list"),
		create: (input) => invoke("spaces:create", input),
		update: (id, input) => invoke("spaces:update", id, input),
	},
	coordinator: {
		watches: {
			list: (spaceId) => invoke("coordinator:watches:list", spaceId),
			watch: (input) => invoke("coordinator:watches:watch", input),
			unwatch: (input) => invoke("coordinator:watches:unwatch", input),
			onChanged: (listener) => subscribe("coordinator:watches:changed", listener),
		},
		onAlert: (listener) => subscribe("coordinator:alert", listener),
		onOpenAlert: (listener) => subscribe("coordinator:open-alert", listener),
		open: (spaceId, onHistory, options) => {
			if (!onHistory) return options !== undefined ? invoke("coordinator:open", spaceId, undefined, options) : spaceId === undefined ? invoke("coordinator:open") : invoke("coordinator:open", spaceId);
			if (typeof onHistory !== "function") throw new TypeError("onHistory must be a function");
			const requestId = String(++nextCoordinatorOpen);
			const unsubscribe = subscribe<{ requestId: string; history: CoordinatorHistory }>("coordinator:history", (payload) => {
				if (payload.requestId === requestId) onHistory(payload.history);
			});
			return (options === undefined ? invoke<CoordinatorAttachment>("coordinator:open", spaceId, requestId) : invoke<CoordinatorAttachment>("coordinator:open", spaceId, requestId, options)).finally(unsubscribe);
		},
		close: (attachmentId) => invoke("coordinator:close", attachmentId),
		reset: (spaceId, harness) => harness !== undefined ? invoke("coordinator:reset", spaceId, harness) : spaceId === undefined ? invoke("coordinator:reset") : invoke("coordinator:reset", spaceId),
	},
	sessions: {
		create: (projectPath, harness) => invoke("sessions:create", projectPath, harness),
		list: (projectPath, includeArchived, harness, force) =>
			invoke("sessions:list", projectPath, includeArchived, harness, force),
		read: (filePath) => invoke("sessions:read", filePath),
		reviewFinish: (runtimeId, filePath) => invoke("sessions:finish-review", runtimeId, filePath),
		finishTask: (runtimeId, filePath, token, confirmation) => invoke("sessions:finish-confirm", runtimeId, filePath, token, confirmation),
		listFinishedTasks: () => invoke("sessions:finished-list"),
		createSideConversation: (parentSession, options) => invoke("sessions:side-create", parentSession, options),
		listSideConversations: (parentSession) => invoke("sessions:side-list", parentSession),
		getSideConversation: (sessionFile) => invoke("sessions:side-get", sessionFile),
		prepareSideReturn: (runtimeId, sideSession, text) => invoke("sessions:side-prepare-return", runtimeId, sideSession, text),
		previewRewind: (runtimeId, filePath, userEntryId) => invoke("sessions:preview-rewind", runtimeId, filePath, userEntryId),
		rewind: (runtimeId, filePath, token, options) => invoke("sessions:rewind", runtimeId, filePath, token, options),
		listRunReceipts: (filePath) => invoke("sessions:run-receipts", filePath),
		readRunFile: (filePath, userEntryId, path) => invoke("sessions:run-file", filePath, userEntryId, path),
		followUp: (filePath, message, intent) =>
			invoke("sessions:follow-up", filePath, message, intent),
		rename: (filePath, title) => invoke("sessions:rename", filePath, title),
		archive: (filePath, archived) =>
			invoke("sessions:archive", filePath, archived),
		onChanged: (callback) =>
			subscribe<SessionChangeEvent>("sessions:changed", callback),
		runtimeOwners: () => invoke("sessions:runtime-owners"),
		openInHarness: (filePath, targetHarness, engine) =>
			invoke("sessions:open-in-harness", filePath, targetHarness, engine),
	},
	specialists: {
		list: (sessionFile) => invoke("specialists:list", sessionFile),
		track: (sessionFiles) => invoke("specialists:track", sessionFiles),
		watchWorkers: (workerFiles) => invoke("specialists:watch-workers", workerFiles),
		cancelNativeTask: (request) => invoke("specialists:cancel-native-task", request),
		retryNativeTask: (request) => invoke("specialists:retry-native-task", request),
		refreshNativeTask: (request) => invoke("specialists:refresh-native-task", request),
		messageNativeTask: (taskId, message, parentSessionFile, childThreadFile) =>
			invoke("specialists:message-native-task", taskId, message, parentSessionFile, childThreadFile),
		onChanged: (callback) =>
			subscribe<SpecialistRosterChange>("specialists:changed", callback),
		onWorkerChanged: (callback) =>
			subscribe<SpecialistWorkerChange>("specialists:worker-changed", callback),
	},
	runtime: {
		effectiveConfig: (cwd) => invoke("runtime:effective-config", cwd),
	},
	mcpHub: {
		list: (projectPath) => invoke("mcp-hub:list", projectPath),
		upsert: (input) => invoke("mcp-hub:upsert", input),
		connectIntegration: (input) => invoke("mcp-hub:connect-integration", input),
		remove: (id, target) => invoke("mcp-hub:remove", id, target),
		setEnabled: (id, enabled, target) => invoke("mcp-hub:set-enabled", id, enabled, target),
		test: (id, target) => invoke("mcp-hub:test", id, target),
		search: (query, server, limit, projectPath) => invoke("mcp-hub:search", query, server, limit, projectPath),
		syncComputerUse: () => invoke("mcp-hub:sync-computer-use"),
		onChanged: (callback) => subscribeSignal("mcp-hub:changed", callback),
	},
	agent: {
		start: (options) => invoke("agent:start", options),
		command: (runtimeId, command) =>
			invoke("agent:command", runtimeId, command),
		stop: (runtimeId) => invoke("agent:stop", runtimeId),
		list: () => invoke("agent:list"),
		onEvent: (callback) =>
			subscribe<ApexEventEnvelope>("agent:event", callback),
	},
	customAcp: {
		list: () => invoke("custom-acp:list"),
		save: (input) => invoke("custom-acp:save", input),
		remove: (id) => invoke("custom-acp:remove", id),
		test: (input) => invoke("custom-acp:test", input),
	},
	nativeHarnesses: {
		status: () => invoke("native-harnesses:status"),
		catalog: (engine, cwd) => invoke("native-harnesses:catalog", engine, cwd),
		relay: (request) => invoke("native-harnesses:relay", request),
	},
	providers: {
		catalog: (force, harness) => invoke("providers:catalog", force, harness),
		setEnabled: (providerId, enabled, harness) =>
			invoke("providers:set-enabled", providerId, enabled, harness),
		setDisabled: (providerIds, harness) =>
			invoke("providers:set-disabled", providerIds, harness),
		setModelEnabled: (modelKey, enabled, harness) =>
			invoke("providers:set-model-enabled", modelKey, enabled, harness),
	},
	voice: {
		credentialStatus: () => invoke("voice:credential-status"),
		saveApiKey: (provider, apiKey) =>
			invoke("voice:save-api-key", provider, apiKey),
		deleteApiKey: (provider) => invoke("voice:delete-api-key", provider),
		createRealtimeCall: (request) =>
			invoke("voice:create-realtime-call", request),
		transcribe: (request) => invoke("voice:transcribe", request),
		testSelfHosted: (request) => invoke("voice:test-self-hosted", request),
		executeTool: (request, harness) =>
			invoke("voice:execute-tool", request, harness),
	},
	pets: {
		list: () => invoke("pets:list"),
		sprite: (id) => invoke("pets:sprite", id),
	},
	terminal: {
		create: (options) => invoke("terminal:create", options),
		bindSession: (terminalId, sessionPath) =>
			invoke("terminal:bind-session", terminalId, sessionPath),
		input: (terminalId, data) => {
			ipcRenderer.send("terminal:input", terminalId, data);
		},
		resize: (terminalId, cols, rows) => {
			ipcRenderer.send("terminal:resize", terminalId, cols, rows);
		},
		setActiveContext: (terminalId, context) => {
			ipcRenderer.send("terminal:set-active-context", terminalId, context);
		},
		clearActiveContext: (terminalId) => {
			ipcRenderer.send("terminal:clear-active-context", terminalId);
		},
		kill: (terminalId) => invoke("terminal:kill", terminalId),
		onData: (callback) =>
			subscribe<TerminalDataEvent>("terminal:data", callback),
		onExit: (callback) =>
			subscribe<TerminalExitEvent>("terminal:exit", callback),
	},
	backgroundJobs: {
		list: () => invoke("background-jobs:list"),
		stop: (key) => invoke("background-jobs:stop", key),
		dismiss: (key) => invoke("background-jobs:dismiss", key),
		onEvent: (callback) =>
			subscribe<BackgroundJobEvent>("background-jobs:event", callback),
	},
	desktopUi: {
		onCommand: (callback) =>
			subscribe<DesktopUiCommand>("desktop-ui:command", callback),
		respond: (result) => invoke("desktop-ui:respond", result),
	},
	design: {
		listWorkspaces: (cwd) => invoke("design:list-workspaces", cwd),
		readWorkspace: (cwd, slug) => invoke("design:read-workspace", cwd, slug),
		createWorkspace: (cwd, input) => invoke("design:create-workspace", cwd, input),
		renameWorkspace: (cwd, slug, name) => invoke("design:rename-workspace", cwd, slug, name),
		deleteWorkspace: (cwd, slug) => invoke("design:delete-workspace", cwd, slug),
		captureApp: (cwd, slug) => invoke("design:capture-app", cwd, slug),
		addFrame: (cwd, slug, input) => invoke("design:add-frame", cwd, slug, input),
		updateFrame: (cwd, slug, file, patch) => invoke("design:update-frame", cwd, slug, file, patch),
		renameFrame: (cwd, slug, file, to) => invoke("design:rename-frame", cwd, slug, file, to),
		duplicateFrame: (cwd, slug, file) => invoke("design:duplicate-frame", cwd, slug, file),
		deleteFrame: (cwd, slug, file) => invoke("design:delete-frame", cwd, slug, file),
		readBoard: (cwd, slug, file) => invoke("design:read-board", cwd, slug, file),
		writeBoard: (cwd, slug, file, document, revision) => invoke("design:write-board", cwd, slug, file, document, revision),
		saveBoardSnapshot: (cwd, slug, file, bytes) => invoke("design:save-board-snapshot", cwd, slug, file, bytes),
		readBundle: (cwd, slug, file) => invoke("design:read-bundle", cwd, slug, file),
		readImageAsset: (cwd, slug, file) => invoke("design:read-image-asset", cwd, slug, file),
		writeHtml: (cwd, slug, file, html, expectedRevision) =>
			expectedRevision === undefined
				? invoke("design:write-html", cwd, slug, file, html)
				: invoke("design:write-html", cwd, slug, file, html, expectedRevision),
		importFiles: (cwd, slug) => invoke("design:import-files", cwd, slug),
		importBytes: (cwd, slug, files) => invoke("design:import-bytes", cwd, slug, files),
		importFolder: (cwd, name) => invoke("design:import-folder", cwd, name),
		exportFrame: (cwd, slug, file, format, scale, saveAs) =>
			invoke("design:export-frame", cwd, slug, file, format, scale, saveAs),
		reportState: (sessionFile, state) => invoke("design:report-state", sessionFile, state),
		watchWorkspace: (cwd, slug) => invoke("design:watch-workspace", cwd, slug),
		onEvent: (callback) => subscribe<DesignBridgeEvent>("design:event", callback),
	},
	widgets: {
		list: (cwd) => invoke("widgets:list", cwd),
		read: (cwd, slug) => invoke("widgets:read", cwd, slug),
		save: (cwd, input) => invoke("widgets:save", cwd, input),
		delete: (cwd, slug) => invoke("widgets:delete", cwd, slug),
		readState: (cwd, slug) => invoke("widgets:read-state", cwd, slug),
		writeState: (cwd, slug, state) => invoke("widgets:write-state", cwd, slug, state),
		watch: (cwd, active) => invoke("widgets:watch", cwd, active),
		reportState: (sessionFile, state) => invoke("widgets:report-state", sessionFile, state),
		onEvent: (callback) => subscribe<WidgetBridgeEvent>("widgets:event", callback),
	},
	taskWorkflow: {
		cleanupWorktree: (runtimeId, session, token, confirmation, options) =>
			invoke("taskWorkflow:cleanup-worktree", runtimeId, session, token, confirmation, options),
	},
	git: {
		push: (cwd, options) => invoke("git:push", cwd, options),
		branchDiff: (cwd, path) => invoke("git:branch-diff", cwd, path),
		commits: (cwd, limit) => invoke("git:commits", cwd, limit),
		commitDiff: (cwd, sha, path) => invoke("git:commit-diff", cwd, sha, path),
		prStatus: (cwd) => invoke("git:pr-status", cwd),
		createPr: (cwd, input) => invoke("git:create-pr", cwd, input),
		status: (cwd) => invoke("git:status", cwd),
		diff: (cwd, path, staged) => invoke("git:diff", cwd, path, staged),
		stage: (cwd, paths) => invoke("git:stage", cwd, paths),
		unstage: (cwd, paths) => invoke("git:unstage", cwd, paths),
		restore: (cwd, paths) => invoke("git:restore", cwd, paths),
		commit: (cwd, message) => invoke("git:commit", cwd, message),
	},
	plugins: {
		list: (projectPath, harness) =>
			invoke("plugins:list", projectPath, harness),
		install: (source, harness) => invoke("plugins:install", source, harness),
		installExtension: (input, harness) =>
			invoke("plugins:install-extension", input, harness),
		setMcpSupport: (enabled, harness) =>
			invoke("plugins:set-mcp-support", enabled, harness),
		connectMcp: (input, harness) =>
			invoke("plugins:connect-mcp", input, harness),
		setMcpEnabled: (input, harness) =>
			invoke("plugins:set-mcp-enabled", input, harness),
		setSkillEnabled: (input, harness) =>
			invoke("plugins:set-skill-enabled", input, harness),
		mutateCapability: (input, harness) =>
			invoke("plugins:mutate-capability", input, harness),
	},
	settings: {
		get: () => invoke("settings:get"),
		update: (patch) => invoke("settings:update", patch),
		resetBrowserData: () => invoke("settings:reset-browser-data"),
	},
	browser: {
		getExtensionStatus: () => invoke("browser:extension-status"),
		onExtensionStatusChanged: (callback) =>
			subscribe<AgentBrowserExtensionStatus>(
				"browser:extension-status-changed",
				callback,
			),
		setActiveSession: (sessionKey) =>
			invoke("browser:set-active-session", sessionKey),
		setTabPaused: (sessionKey, tabId, paused) =>
			invoke("browser:set-tab-paused", sessionKey, tabId, paused),
		setTabPicking: (sessionKey, tabId, picking) =>
			invoke("browser:set-tab-picking", sessionKey, tabId, picking),
		popOutTab: (sessionKey, tabId) =>
			invoke("browser:pop-out-tab", sessionKey, tabId),
		focusExtensionTab: (sessionKey, tabId) =>
			invoke("browser:focus-extension-tab", sessionKey, tabId),
		captureSelection: (sessionKey, tabId, pageUrl, selector) =>
			invoke(
				"browser:capture-selection",
				sessionKey,
				tabId,
				pageUrl,
				selector,
			),
		revealSelection: (sessionKey, tabId, pageUrl, selector) =>
			invoke(
				"browser:reveal-selection",
				sessionKey,
				tabId,
				pageUrl,
				selector,
			),
		clearSelection: (sessionKey, tabId, captureId) =>
			captureId === undefined
				? invoke("browser:clear-selection", sessionKey, tabId)
				: invoke("browser:clear-selection", sessionKey, tabId, captureId),
		state: () => invoke("browser:state"),
		attachTab: (tabId, webContentsId) =>
			invoke("browser:attach-tab", tabId, webContentsId),
		selectTab: (tabId) => invoke("browser:select-tab", tabId),
		closeTab: (tabId) => invoke("browser:close-tab", tabId),
		setPreviewContext: (webContentsId, sessionFile) =>
			invoke("browser:set-preview-context", webContentsId, sessionFile),
		navigateTab: (tabId, action, url) =>
			invoke("browser:navigate-tab", tabId, action, url),
		onChanged: (callback) =>
			subscribe<AgentBrowserState>("browser:changed", callback),
		onPointer: (callback) =>
			subscribe<AgentBrowserPointerEvent>("browser:pointer", callback),
		onActivity: (callback) =>
			subscribe<AgentBrowserActivityEvent>("browser:activity", callback),
	},
	schedules: {
		list: (harness) => invoke("schedules:list", harness),
		preview: (timing, count) => invoke("schedules:preview", timing, count),
		create: (input, harness) => invoke("schedules:create", input, harness),
		update: (id, patch) => invoke("schedules:update", id, patch),
		pause: (id) => invoke("schedules:pause", id),
		resume: (id) => invoke("schedules:resume", id),
		delete: (id) => invoke("schedules:delete", id),
		runNow: (id) => invoke("schedules:run-now", id),
		onChanged: (callback) =>
			subscribe<ScheduleChangeEvent>("schedules:changed", callback),
	},
};

for (const domain of Object.values(api)) Object.freeze(domain);
contextBridge.exposeInMainWorld("apex", Object.freeze(api));
