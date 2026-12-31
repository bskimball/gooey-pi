import { styles as voiceStyles } from 'apex-ui/styles/voice.stylex'
import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as taskWorkflowsStyles } from 'apex-ui/styles/task-workflows.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { appendTaskContext, EXCERPT_LIMIT, useTaskWorkflowContext, type TaskExcerpt } from '@/lib/task-context';
import { cleanRequestErrorDetail } from "@/app/workspace";
import type { ExtensionTabControls } from "@/hooks/useAgentBrowserTabs";
import { MAX_COMPOSER_IMAGE_SOURCE_BYTES, useComposerImages } from "@/hooks/useComposerImages";
import { useSharedBrowserSelection } from "@/hooks/useSharedBrowserSelection";
import { useDictation } from "@/hooks/useDictation";
import { appendAnnotationsToPrompt, type BrowserReference } from "@/lib/browser-annotations";
import { appendDesignPinsToPrompt } from "apex-core/design";
import { BrowserSelectionTray } from "./BrowserSelectionTray";
import { designImages, pinImage } from "./inspector/design/imageAnnotations";
import { DesignPinTray } from "./DesignPinTray";
import { handleTypeaheadKey, useComposerTypeahead, type ComposerTypeaheadConfig } from "@/hooks/useComposerTypeahead";
import { ComposerTypeaheadOverlay } from "./ComposerTypeaheadOverlay";
import { useComposerSecrets, appendSecrets } from "@/lib/composer-secrets";
import { ComposerSecrets } from "./SecretInputModal";
import { isAdoptedDraft, useComposerDraft } from "@/hooks/useComposerDraft";
import { useComposerMenu } from "@/hooks/useComposerMenu";
import {
	appendCapabilityRouting,
	capabilityTrigger,
} from "@/lib/capability-mentions";
import {
	type ComposerCommand,
	type ComposerCommandAction,
	isLocalCommand,
	parseCompactCommand,
	parseSlashCommand,
	resolveLocalCommand,
	selectableModels,
} from "@/lib/composer-commands";
import { parsePiModeCommand } from "@/lib/harness";
import { buildModelMentionNote, findModelMentions, MODEL_ROUTING_BEGIN, MODEL_ROUTING_END } from "@/lib/model-mentions";
import { engineForModelKey, isNativeModelKey } from "@/lib/native-engine";
import { formatFileMention, mentionPathForFile } from "@/lib/file-mentions";
import {
	clearComposerDraft,
	readComposerDraft,
	restoreComposerDraft,
	takeComposerDraft,
} from "@/lib/composer-draft";
import { messageActionForKey } from "@/lib/message-shortcuts";
import { handoffAddress } from '@/lib/handoff-address'
import { useHandoffs } from './handoffs/HandoffHub'
import { DEFAULT_MESSAGE_ENTER_ACTION } from "@/types/api";
import {
	appendSessionRouting,
	findSessionMentions,
} from "@/lib/session-mentions";
import type { SessionProjects } from "@/lib/session-projects";
import { appendEditorContextToPrompt, splitEditorContextBlock, type EditorSelectionContext } from "@/lib/editor-context";
import { appendVsCodeContextToPrompt, splitVsCodeContextBlock } from "@/lib/vscode-context";
import { EditorSelectionPreview, EditorSelectionTray, useEditorSelectionContext } from "./EditorSelectionTray";
import { VsCodeContextPreview, VsCodeContextTray, useVsCodeContext } from "./VsCodeContextTray";
import { appendTerminalContextToPrompt } from "@/lib/terminal-context";
import { APEX_THINKING_LABELS } from "@/types/api";
import type {
	AgentBrowserTabRecord,
	BrowserAnnotation,
	DesignPin,
	CheckoutAction,
	CheckoutCatalog,
	HarnessId,
	MessageEnterAction,
	NativePermissionMode,
	ApexContextUsage,
	ApexModelDescriptor,
	ApexProviderDescriptor,
	ApexThinkingLevel,
	 ApexApi,
	PromptDeliveryIntent,
	PromptShortcut,
	PromptImage,
	QueuedPrompt,
	RuntimeInfo,
	SessionRecord,
	SessionUsage,
	SkillRecord,
	EditorBridgeWindowState,
	TerminalPromptContext,
	VoiceTranscriptionProvider,
} from "@/types/api";
import { ActiveConfigOverview } from "./ActiveConfigOverview";
import { CheckoutPickerFields, useCheckoutPickerController } from "./CheckoutPicker";
import { ComposerQueue } from "./ComposerQueue";
import { DictationButton, DictationLevels } from "./ComposerDictation";
import { arrivalMotionProps, useInstantMotion } from "./ContentMotion";
import { busyShortcutCopy, ComposerShortcutHint, ComposerSubmit } from "./ComposerSubmit";
import { ContextUsageRing } from "./ContextUsageRing";
import { ExecutingModelChip } from "./ExecutingModelChip";
import { NativeEngineDockChip, NativePermissionToggle, SessionHarnessChip } from "./NativeEngineControl";
import { ExtensionTabs } from "./ExtensionTabsPopover";
import {
	ArrowUp,
	Brain,
	GitBranch,
	CaretDown,
	Gauge,
	SlidersHorizontal,
	CaretRight,
	Image as ImageIcon,
	Lightning,
	Waveform,
	Paperclip,
	Plus,
	TerminalWindow,
	X,
} from "./icons";
import { ModelPicker } from "./ModelPicker";
import {
	ChatSettings,
	ChatSettingsField,
	ChatSettingsSection,
	chatSettingsStyles,
	PiModeFields,
	PiModeStatus,
	usePiModeController,
} from "./PiModeControl";
import { Banner } from "@astryxdesign/core/Banner";
import { ApexButton, IconButton, Modal, SelectControl } from "./ui";
import * as stylex from '@stylexjs/stylex';
import { composerMarker, styles } from './composer.stylex';
import { ComposerBusyIndicator } from './ComposerBusyIndicator';

interface ComposerProps {
	typeahead?: ComposerTypeaheadConfig;
	promptPrediction?: string;
	onDismissPrediction?(): void;
	handoffSessionId?: string;
	busy: boolean;
	admitting?: boolean; // agent-turn isSubmissionAdmitting
	loading?: boolean;
	disabled?: boolean;
	model: string;
	effort: ApexThinkingLevel;
	modelsByProvider: ReadonlyMap<string, ApexModelDescriptor[]>;
	providers: ApexProviderDescriptor[];
	reasoningLevels: ApexThinkingLevel[];
	fast: boolean;
	fastSupported: boolean;
	fastAvailable: boolean;
	/** Agent name for tooltips. */
	agentName?: string;
	/** Agent short name for inline copy. */
	shortName?: string;
	harness?: HarnessId;
	activeSession?: SessionRecord;
	onOpenSessionInHarness?(session: SessionRecord, targetHarness: HarnessId): void;
	runtimeId?: string;
	permissionMode?: NativePermissionMode;
	onChangePermissionMode?(mode: NativePermissionMode): Promise<void> | void;
	imageInputSupported: boolean;
	contextUsage?: ApexContextUsage | null;
	sessionUsage?: SessionUsage | null;
	executingModel?: RuntimeInfo["executingModel"] | null;
	/** Primary action for Enter; Ctrl/Cmd+Enter selects the opposite action. */
	messageEnterAction?: MessageEnterAction;
	voiceOpen?: boolean;
	onToggleVoice?(): void;
	voice?: ApexApi["voice"] | null;
	transcriptionProvider?: VoiceTranscriptionProvider;
	skills: SkillRecord[];
	/** Other top-level sidebar sessions across projects, available as @title references. */
	sessions?: readonly SessionRecord[];
	sessionProjects?: SessionProjects;
	/** Sessions `/resume` offers when they differ from the @-referenceable ones; defaults to `sessions`. */
	resumeSessions?: readonly SessionRecord[];
	/** Browser annotations auto-attach as a composer attachment while any exist. */
	annotations?: BrowserAnnotation[];
	/** Design canvas pins auto-attach as a composer attachment while any exist. */
	designPins?: DesignPin[];
	designWorkspacePath?: string;
	designSendSignal?: number;
	onRemoveDesignPin?(id: string): void;
	onClearDesignPins?(): void;
	onFocusDesignPin?(pin: DesignPin): void;
	/** Browser extension tabs shared with the active thread. */
	extensionTabs?: readonly AgentBrowserTabRecord[];
	browserExtension?: ExtensionTabControls;
	focusSignal?: number;
	onRevealBrowserReference?(reference: BrowserReference): void;
	/** The active terminal's selection, updated on selection changes only; the chip shows and submit sends exactly this. */
	terminalSelection?: TerminalPromptContext;
	/** Live selection from Apex's built-in Inspector Editor. */
	editorSelection?: EditorSelectionContext | null;
	vscodeWindow?: EditorBridgeWindowState | null;
	onOpenVsCodeFile?(path: string, line?: number): void;
	taskExcerpts?: TaskExcerpt[];
	onRemoveTaskExcerpts?(ids: string[]): void;
	/** Messages waiting for a turn boundary. */
	queuedMessages?: QueuedPrompt[];
	onSendQueuedMessage?(message: QueuedPrompt): void;
	onDeleteQueuedMessage?(message: QueuedPrompt): void;
	onEditQueuedMessage?(message: QueuedPrompt): void;
	/** Each bump submits the current draft immediately (Ctrl/Cmd+Enter from the annotation popover). */
	sendSignal?: number;
	onModelChange(value: string): void;
	onEffortChange(value: ApexThinkingLevel): void;
	onFastChange(value: boolean): void;
	checkoutCatalog?: CheckoutCatalog;
	/** Branch/worktree name shown before or without the linked-worktree catalog. */
	checkoutLabel?: string;
	checkoutsLoading?: boolean;
	onExecuteCheckout?(action: CheckoutAction): Promise<void> | void;
	onSend(
		prompt: string,
		images: PromptImage[],
		intent: PromptDeliveryIntent,
	): Promise<void> | void;
	onStop(): Promise<void> | void;
	onRemoveAnnotation?(id: string): void;
	/** Called after a send that included the annotations, and by the attachment's remove control. */
	onClearAnnotations?(): void;
	onClearTerminalSelection?(): void;
	/** Stable per-workspace key; without it the composer keeps no draft of its own. */
	draftKey?: string;
	/** Keep this draft independent of the legacy shared crash snapshot. */
	isolatedDraft?: boolean;
	floating?: boolean;
	/** Hide workspace-only mode and checkout controls for non-workspace conversations. */
	conversationOnly?: boolean;
	/** Working directory searched by `@` file completion and used to relativize dropped files. */
	fileRoot?: string;
	projectPath?: string;
	promptShortcuts?: readonly PromptShortcut[];
	/** Commands the runtime reported via `get_commands`; undefined until known. */
	runtimeCommands?: readonly ComposerCommand[];
	/** Runs app-level slash commands such as `/new` or `/name`. */
	onCommand?(action: ComposerCommandAction): void;
	onCreateSide?(question?: string): void;
	onReviewFinish?(): void;
	/** A new `id` inserts text or a session reference without sending the draft. */
	insertDraft?: { id: number; text: string } | { id: number; session: SessionRecord } | { id: string; text: string; prepend: true };
	onDraftInserted?(id: number | string): void;
}

const reasoningLabels = APEX_THINKING_LABELS;

const MAX_IMAGE_PROMPT_BYTES = 2 * 1024 * 1024;
const MAX_RPC_IMAGES = 8;

const EMPTY_ANNOTATIONS: BrowserAnnotation[] = [];
const noop = () => undefined;

function resolveDroppedFilePath(file: File): string {
	return typeof window === "undefined"
		? ""
		: (window.apex?.app.pathForFile?.(file) ?? "");
}

export const Composer = memo(function Composer({
	busy,
	typeahead: typeaheadConfig,
	promptPrediction,
	onDismissPrediction,
	handoffSessionId,
	admitting = false,
	loading = false,
	disabled,
	model,
	effort,
	modelsByProvider,
	providers,
	reasoningLevels,
	fast,
	fastSupported,
	fastAvailable,
	agentName = "Pi",
	shortName = "Pi",
	harness = "pi",
	activeSession,
	onOpenSessionInHarness,
	runtimeId,
	permissionMode,
	onChangePermissionMode,
	imageInputSupported,
	messageEnterAction = DEFAULT_MESSAGE_ENTER_ACTION,
	voiceOpen,
	onToggleVoice,
	voice,
	transcriptionProvider = "openai-live",
	skills,
	sessions = [],
	sessionProjects,
	resumeSessions = sessions,
	annotations = EMPTY_ANNOTATIONS,
	designPins = [],
	designWorkspacePath,
	designSendSignal = 0,
	onRemoveDesignPin = noop,
	onClearDesignPins = noop,
	onFocusDesignPin,
	extensionTabs = [],
	browserExtension,
	focusSignal = 0,
	onRevealBrowserReference,
	terminalSelection,
	editorSelection,
	vscodeWindow,
	onOpenVsCodeFile,
	taskExcerpts,
	onRemoveTaskExcerpts,
	queuedMessages = [],
	onSendQueuedMessage,
	onDeleteQueuedMessage,
	onEditQueuedMessage,
	sendSignal = 0,
	onModelChange,
	onEffortChange,
	onFastChange,
	contextUsage,
	sessionUsage,
	executingModel,
	checkoutCatalog,
	checkoutLabel,
	checkoutsLoading = false,
	onExecuteCheckout,
	onSend,
	onStop,
	onRemoveAnnotation = noop,
	onClearAnnotations = noop,
	onClearTerminalSelection = noop,
	draftKey,
	isolatedDraft = false,
	floating = false,
	conversationOnly = false,
	fileRoot,
	projectPath,
	promptShortcuts,
	runtimeCommands,
	onCommand,
	onCreateSide,
	onReviewFinish,
	insertDraft,
	onDraftInserted,
}: ComposerProps) {
	const instant = useInstantMotion();
	const actionClusterId = useId();
	const slideTransition = instant
		? { duration: 0 }
		: { type: "spring" as const, duration: 0.26, bounce: 0 };
	const taskWorkflow = useTaskWorkflowContext();
	const handoffs = useHandoffs();
	const excerpts = taskExcerpts ?? taskWorkflow?.excerpts ?? [];
	const removeExcerpts = onRemoveTaskExcerpts ?? taskWorkflow?.remove;
	const [settingsOpen, setSettingsOpen] = useState(false);
	const settingsTriggerRef = useRef<HTMLButtonElement>(null);
	const dockRef = useRef<HTMLDivElement>(null);
	const isNative = harness === "native" || isNativeModelKey(model);
	const showNativeControls = isNative;
	const showHarnessConvert = Boolean(
		activeSession && activeSession.role !== "coordinator" && onOpenSessionInHarness,
	);
	const showUtilities = showNativeControls || executingModel?.isFallback || showHarnessConvert;
	const [localPermissionMode, setLocalPermissionMode] =
		useState<NativePermissionMode>(() => permissionMode ?? "full");
	useEffect(() => {
		setLocalPermissionMode(permissionMode ?? "full");
	}, [permissionMode, draftKey]);
	const effectivePermissionMode: NativePermissionMode = onChangePermissionMode
		? (permissionMode ?? "full")
		: localPermissionMode;
	const handlePermissionModeChange = (nextMode: NativePermissionMode) => {
		if (onChangePermissionMode) {
			void Promise.resolve(onChangePermissionMode(nextMode)).catch((error) => {
				if (!mountedRef.current) return;
				const detail = cleanRequestErrorDetail(error);
				setAttachmentError(
					detail
						? `Could not update permission mode (${detail.replace(/[.]+$/, "")}).`
						: "Could not update permission mode.",
				);
			});
			return;
		}
		const previousMode = localPermissionMode;
		setLocalPermissionMode(nextMode);
		if (
			runtimeId &&
			typeof window !== "undefined" &&
			window.apex?.agent?.command
		) {
			void window.apex.agent
				.command(runtimeId, { type: "set_permission_mode", mode: nextMode })
				.catch((error) => {
					if (!mountedRef.current) return;
					setLocalPermissionMode(previousMode);
					const detail = cleanRequestErrorDetail(error);
					setAttachmentError(
						detail
							? `Could not update permission mode (${detail.replace(/[.]+$/, "")}).`
							: "Could not update permission mode.",
					);
				});
		}
	};
	const modeController = usePiModeController(
		(command) => onSend(command, [], "queue"),
		Boolean(disabled || loading || busy || admitting),
	);
	const checkoutController = useCheckoutPickerController();
	const closeSettings = () => {
		setSettingsOpen(false);
		requestAnimationFrame(() => settingsTriggerRef.current?.focus());
	};
	const modelControlsDisabled = Boolean(disabled || loading || (admitting && !busy));
	const modelControls = (
		<>
			<ChatSettingsField label="Model" icon={<Brain size={16} aria-hidden="true" />}>
				<ModelPicker
					value={model}
					modelsByProvider={modelsByProvider}
					providers={providers}
					disabled={modelControlsDisabled}
					onChange={onModelChange}
				/>
			</ChatSettingsField>
			<ChatSettingsField label="Thinking effort" icon={<Gauge size={16} aria-hidden="true" />}>
				<SelectControl
					label="Reasoning effort"
					compact
					fullWidth
					value={effort}
					disabled={modelControlsDisabled}
					onChange={(event) =>
						onEffortChange(event.target.value as ApexThinkingLevel)
					}
				>
					{reasoningLevels.map((level) => (
						<option key={level} value={level}>
							{reasoningLabels[level]}
						</option>
					))}
				</SelectControl>
			</ChatSettingsField>
		</>
	);
	const [value, setValue] = useState(
		() =>
			draftKey ? (readComposerDraft(draftKey, true)?.text ?? "") :
				(isolatedDraft ? "" : takeComposerDraft()),
	);
	const [caret, setStart] = useState(() => value.length);
	const [selectionEnd, setEnd] = useState(() => value.length);
	const setCaret = (start: number, end = start) => { setStart(start); setEnd(end); };
	const [focused, setFocused] = useState(false);
	const [isComposing, setIsComposing] = useState(false);
	const mirrorRef = useRef<HTMLDivElement>(null);
	const [sessionReferenceIds, setSessionReferenceIds] = useState<
		ReadonlyMap<string, string>
	>(() => new Map());
	const [selectedSkillIds, setSelectedSkillIds] = useState<
		ReadonlyMap<string, string>
	>(() => new Map());
	const vscode = useVsCodeContext(vscodeWindow);
	const editorContext = useEditorSelectionContext(editorSelection);
	const [terminalSelectionOpen, setTerminalSelectionOpen] = useState(false);
	const referenceFilesRef = useRef<(paths: string[]) => void>(noop);
	const [forwardFileReferences] = useState(
		() => (paths: string[]) => referenceFilesRef.current(paths),
	);
	const imageAttachments = useComposerImages({
		shortName,
		resolveFilePath: resolveDroppedFilePath,
		onFileReferences: forwardFileReferences,
	});
	const {
		images,
		imagesRef,
		unsupportedFiles,
		unsupportedFilesRef,
		error: attachmentError,
		setError: setAttachmentError,
		processing: processingImages,
	} = imageAttachments;
	const dictation = useDictation(
		voice,
		transcriptionProvider,
		setAttachmentError,
	);
	const menuId = useId();
	const menuRef = useRef<HTMLDivElement>(null);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		setFocused(document.activeElement === textareaRef.current);
	}, [focusSignal]);
	const submittingRef = useRef(false); // single-flight guard until the admitting prop re-renders
	const fileInputRef = useRef<HTMLInputElement>(null);
	const imageStatusId = useId();
	const shared = useSharedBrowserSelection(extensionTabs, fileRoot);
	const processingSelection = shared.processing;
	const [pendingAnnotationIds, setPendingAnnotationIds] = useState(() => new Set<string>());
	const [pendingSharedCaptureKeys, setPendingSharedCaptureKeys] = useState(() => new Set<string>());
	const localAnnotationsRef = useRef(annotations);
	localAnnotationsRef.current = annotations;
	const visibleAnnotations = annotations.filter((a) => !pendingAnnotationIds.has(a.id));
	const visibleSharedSelections = shared.selections.filter(({ captureKey }) => !pendingSharedCaptureKeys.has(captureKey));
	const visibleSelections = [...visibleAnnotations, ...visibleSharedSelections.map(({ annotation }) => annotation)];
	// JSON-encoded capture keys escape newlines, so the separator is unambiguous.
	const readyCaptureKeys = shared.selections.map(({ captureKey }) => captureKey).join("\n");
	const previousCaptureKeys = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (focusSignal) textareaRef.current?.focus();
	}, [focusSignal]);
	useEffect(() => {
		const keys = readyCaptureKeys ? readyCaptureKeys.split("\n") : [];
		if (keys.some((key) => !previousCaptureKeys.current?.has(key))) textareaRef.current?.focus();
		previousCaptureKeys.current = new Set(keys);
	}, [readyCaptureKeys]);
	const selectionSnapshot = { visibleSelections, visibleAnnotations, visibleSharedSelections, consume: shared.consume, processingSelection };
	const annotationsRef = useRef(selectionSnapshot);
	annotationsRef.current = selectionSnapshot;
	const designPinsRef = useRef(designPins);
	designPinsRef.current = designPins;
	const mountedRef = useRef(true);
	const secrets = useComposerSecrets(draftKey);
	const draftKeyRef = useComposerDraft({
		draftKey, textareaRef, value, model, effort, fast, onModelChange, onEffortChange, onFastChange,
		replace: text => { setValue(text); setCaret(text.length); },
	});
	const lastSentRef = useRef<{ text: string; sentAt: number; draftKey: string } | null>(null);
	const recallRevision = useRef(0);
	const [showRecallHint, setShowRecallHint] = useState(false);
	const clearRecall = () => {
		recallRevision.current++;
		lastSentRef.current = null;
		setShowRecallHint(false);
	};
	useEffect(() => { clearRecall(); }, [draftKey, taskWorkflow?.sessionFile]);
	useEffect(() => {
		if (!showRecallHint) return;
		const timer = setTimeout(() => setShowRecallHint(false), 4000);
		return () => clearTimeout(timer);
	}, [showRecallHint]);
	const enabledSkills = useMemo(
		() => skills.filter((skill) => skill.enabled),
		[skills],
	);


	useEffect(() => {
		setSessionReferenceIds((current) => {
			if (!current.size) return current;
			const mentionedTitles = new Set(
				findSessionMentions(value, sessions, current, sessionProjects).map(({ session }) =>
					session.title.trim().toLocaleLowerCase(),
				),
			);
			const next = new Map(
				[...current].filter(([title]) => mentionedTitles.has(title)),
			);
			return next.size === current.size ? current : next;
		});
	}, [sessions, value, sessionProjects]);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);
	useEffect(() => {
		if (!terminalSelection?.text) setTerminalSelectionOpen(false);
	}, [terminalSelection?.text]);

	const replaceRange = (start: number, end: number, text: string) => {
		clearRecall();
		const textarea = textareaRef.current;
		if (textarea) {
			textarea.setRangeText(text, start, end, "end");
			setValue(textarea.value);
			setCaret(textarea.selectionStart);
			textarea.focus();
			return;
		}
		setValue((current) => `${current.slice(0, start)}${text}${current.slice(end)}`);
		setCaret(start + text.length);
	};
	const insert = (text: string) => {
		const textarea = textareaRef.current;
		const start = textarea?.selectionStart ?? value.length;
		replaceRange(start, textarea?.selectionEnd ?? start, text);
	};
	const setDraft = (text: string) => {
		clearRecall();
		setValue(text);
		setCaret(text.length);
		requestAnimationFrame(() => {
			const textarea = textareaRef.current;
			if (textarea?.value !== text) return;
			textarea.focus();
			textarea.setSelectionRange(text.length, text.length);
		});
	};
	referenceFilesRef.current = (paths) => {
		const mentions = paths.map((path) =>
			formatFileMention(mentionPathForFile(path, fileRoot)),
		);
		const textarea = textareaRef.current;
		const start = textarea?.selectionStart ?? value.length;
		const before = (textarea?.value ?? value).slice(0, start);
		const separator = before && !/\s$/.test(before) ? " " : "";
		replaceRange(
			start,
			textarea?.selectionEnd ?? start,
			`${separator}${mentions.join(" ")} `,
		);
	};
	const {
		menu: draftMenu,
		shortcuts,
		setMenu,
		suggestions,
		activeSuggestion,
		setActiveSuggestion,
		mentionsSkills,
		forgetAcceptedMention,
		insertSession,
	} = useComposerMenu({
		value,
		caret,
		harness,
		engine: isNative ? engineForModelKey(model) : undefined,
		fileRoot,
		projectPath,
		promptShortcuts,
		sessions,
		sessionProjects,
		resumeSessions,
		enabledSkills,
		skills,
		runtimeCommands,
		modelsByProvider,
		providers,
		reasoningLevels,
		reasoningLabels,
		replaceBeforeCaret: (start, text) =>
			replaceRange(start, Math.min(caret, value.length), text),
		insert,
		setDraft,
		openHandoff: handoffs && handoffSessionId && !disabled && !loading ? () => {
			setMenu(null);
			const input = textareaRef.current;
			const selected = input ? value.slice(input.selectionStart, input.selectionEnd) : '';
			const text = selected || value;
			handoffs.compose({
				sourceSessionId: handoffSessionId,
				...(handoffAddress(text) ?? { initialText: text.trim() }),
				onAccepted: () => { if (!selected && textareaRef.current?.value === value) setDraft(''); },
			});
		} : undefined,
		openSecret: () => { setMenu(null); secrets.setOpen(true); },
		openSettings: () => {
			setMenu(null);
			setSettingsOpen(true);
		},
		openFilePicker: () => {
			setMenu(null);
			fileInputRef.current?.click();
		},
		rememberSession: (session) =>
			setSessionReferenceIds((current) =>
				new Map(current).set(session.title.trim().toLocaleLowerCase(), session.id),
			),
		rememberSkill: (skill) =>
			setSelectedSkillIds((current) =>
				new Map(current).set(
					`${capabilityTrigger(skill)}${skill.name.trim().toLocaleLowerCase()}`,
					skill.id,
				),
			),
		onModelChange,
		onEffortChange,
		runCommand: (action) => onCommand?.(action),
	});
	const insertedDraftId = useRef<number | string | undefined>(undefined);
	useEffect(() => {
		if (!insertDraft || insertDraft.id === insertedDraftId.current) return;
		insertedDraftId.current = insertDraft.id;
		if ("session" in insertDraft) {
			insertSession(insertDraft.session, textareaRef.current?.selectionStart ?? value.length);
		} else {
			clearRecall();
			const current = textareaRef.current?.value ?? "";
			const next = !current ? insertDraft.text : "prepend" in insertDraft
				? `${insertDraft.text}\n\n${current}`
				: `${current}\n\n${insertDraft.text}`;
			setValue(next);
			setCaret(next.length);
		}
		onDraftInserted?.(insertDraft.id);
		if (!("prepend" in insertDraft)) requestAnimationFrame(() => textareaRef.current?.focus());
	}, [insertDraft, onDraftInserted]);
	// Argument choices execute commands immediately rather than just editing the draft.
	const menu = loading && draftMenu === "argument" ? null : draftMenu;
	const nativePrediction = isNativeModelKey(model) ? promptPrediction : undefined;
	const typeahead = useComposerTypeahead({
		enabled: false,
		...typeaheadConfig,
		draftKey, value, selectionStart: caret, selectionEnd, promptPrediction: nativePrediction,
		suppressed: Boolean(!focused || disabled || loading || busy || admitting || menu || dictation.state !== "idle" || isComposing),
	});
	const { ghostText } = typeahead;
	const chooseSuggestion = (index: number) => suggestions[index]?.choose();
	useEffect(() => {
		menuRef.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView?.({ block: "nearest" });
	}, [activeSuggestion, menu]);

	useEffect(() => {
		if (!menu) return;
		const close = (event: MouseEvent) => {
			const target = event.target;
			if (!(target instanceof Node) || menuRef.current?.contains(target))
				return;
			if (
				target instanceof Element &&
				target.closest("[data-composer-menu-trigger]")
			)
				return;
			setMenu(null);
		};
		const onEscape = (event: KeyboardEvent) => {
			if (event.key === "Escape") setMenu(null);
		};
		document.addEventListener("mousedown", close);
		document.addEventListener("keydown", onEscape);
		return () => {
			document.removeEventListener("mousedown", close);
			document.removeEventListener("keydown", onEscape);
		};
	}, [menu]);

	// Ctrl/Cmd+Enter in the annotation popover bumps sendSignal to submit the
	// draft (with the just-saved annotation) without switching focus here.
	const lastSendSignalRef = useRef(sendSignal);
	useEffect(() => {
		if (sendSignal === lastSendSignalRef.current) return;
		lastSendSignalRef.current = sendSignal;
		void submit();
	}, [sendSignal]);
	const lastDesignSendSignalRef = useRef(designSendSignal);
	useEffect(() => {
		if (designSendSignal === lastDesignSendSignalRef.current) return;
		lastDesignSendSignalRef.current = designSendSignal;
		void submit();
	}, [designSendSignal]);

	const submit = async (
		intent: PromptDeliveryIntent = messageEnterAction,
		valueOverride?: string,
	) => {
		const currentExcerpts = excerpts;
		const currentImages = imagesRef.current;
		const currentUnsupportedFiles = unsupportedFilesRef.current;
		const { visibleSelections: currentAnnotations, visibleAnnotations: local, visibleSharedSelections: captures, consume, processingSelection } = annotationsRef.current;
		const currentDesignPins = designPinsRef.current;
		const currentTerminalContext = terminalSelection?.text ? terminalSelection : undefined;
		const hasTerminalSelection = Boolean(currentTerminalContext?.text);
		const draftValue = valueOverride ?? value;
		const slash = parseSlashCommand(draftValue);
		if (slash?.name === "secret") {
			setDraft("");
			setMenu(null);
			secrets.setOpen(true);
			return;
		}
		if (slash && !slash.args) {
			const shortcut = shortcuts.find(entry => entry.name === slash.name.toLowerCase());
			if (shortcut) return setDraft(shortcut.prompt);
		}
		typeahead.handleSubmit(draftValue);
		const route = handoffAddress(draftValue);
		if (route) {
			if (!handoffs || !handoffSessionId || disabled || loading) {
				setAttachmentError('Open a saved session in an authorized project to hand off work.');
				return;
			}
			setMenu(null);
			setAttachmentError('');
			handoffs.compose({
				sourceSessionId: handoffSessionId,
				...route,
				onAccepted: () => { if (textareaRef.current?.value === draftValue) setDraft(''); },
			});
			return;
		}
		const prompt =
			draftValue.trim() ||
			(secrets.attachments.length ? "[Attached secrets]" : "") ||
			(currentImages.length > 0
				? currentImages.length === 1
					? "[Attached image]"
					: "[Attached images]"
				: currentUnsupportedFiles.length > 0
					? currentUnsupportedFiles.length === 1
						? "[Attached file]"
						: "[Attached files]"
					: currentAnnotations.length > 0
						? "[Page annotations]"
						: currentDesignPins.length > 0
							? "[Design annotations]"
							: currentExcerpts.length ? "[Selected context]" : "[Terminal selection]");
		if (
			(!draftValue.trim() && !secrets.attachments.length &&
				currentImages.length === 0 &&
				currentUnsupportedFiles.length === 0 &&
				currentAnnotations.length === 0 &&
				currentDesignPins.length === 0 &&
				!hasTerminalSelection && currentExcerpts.length === 0) ||
			loading ||
			disabled ||
			(!busy && (admitting || submittingRef.current))
		)
			return;
		if (currentExcerpts.some((excerpt) => excerpt.text.length > EXCERPT_LIMIT)) {
			setAttachmentError('Select a shorter excerpt. Each context attachment is limited to 32,768 characters.');
			return;
		}
		if (slash && (slash.name === "btw" || slash.name === "finish")) {
			if (harness !== "pi" || !taskWorkflow?.sessionFile || (slash.name === "btw" ? !onCreateSide : !onReviewFinish))
				return setAttachmentError(`/${slash.name} is not available here.`);
			if (taskWorkflow.pending)
				return setAttachmentError("Wait for the current task action to finish.");
			if (slash.name === "finish" && !taskWorkflow.idle)
				return setAttachmentError("Finish is available when this saved Pi session is idle.");
			if (slash.name === "finish" && slash.args)
				return setAttachmentError("Usage: /finish");
			if (slash.name === "btw") onCreateSide?.(slash.args || undefined);
			else onReviewFinish?.();
			setAttachmentError("");
			setDraft("");
			return;
		}
		if (slash && isLocalCommand(slash.name)) {
			const outcome = resolveLocalCommand(slash.name, slash.args, {
				models: selectableModels(modelsByProvider, providers),
				reasoningLevels,
				sessions: resumeSessions,
			});
			if (outcome.type === "error") return setAttachmentError(outcome.message);
			if (outcome.type === "complete") return setDraft(outcome.draft);
			if (outcome.type === "model") onModelChange(outcome.key);
			else if (outcome.type === "effort") onEffortChange(outcome.level);
			else if (onCommand) onCommand(outcome.action);
			else return setAttachmentError(`/${slash.name} is not available here.`);
			setAttachmentError("");
			setDraft("");
			return;
		}
		// Commands take their text verbatim: context blocks would become command arguments.
		const commandDraft = /^\s*[/!]/.test(draftValue);
		const bashDraft = /^\s*!/.test(draftValue);
		if (commandDraft && secrets.attachments.length) {
			setAttachmentError("Send secrets with a message or remove them before running a command.");
			return;
		}
		if (commandDraft && currentExcerpts.length) {
			setAttachmentError('Selected context cannot be sent with a command. Remove it or write a message.');
			return;
		}
		const annotationImages = commandDraft ? [] : currentAnnotations.flatMap((annotation) => annotation.preview ? [annotation.preview] : []);
		if (!commandDraft && processingSelection) {
			setAttachmentError("Wait for the element preview to finish before sending.");
			return;
		}
		if (imageAttachments.hasPending()) {
			setAttachmentError(
				"Wait for the file to finish processing before sending.",
			);
			return;
		}
		if (currentUnsupportedFiles.length > 0) {
			const first = currentUnsupportedFiles[0];
			const remainder = currentUnsupportedFiles.length - 1;
			setAttachmentError(
				`${first.name}${remainder ? ` and ${remainder} more file${remainder === 1 ? "" : "s"}` : ""} cannot be sent to this model or agent. Remove ${remainder ? "them" : "it"} before sending.`,
			);
			return;
		}
		if ((currentImages.length > 0 || annotationImages.length > 0) && !imageInputSupported) {
			setAttachmentError(
				"This model does not accept images. Remove the attachment or choose a vision model.",
			);
			return;
		}
		if (
			currentImages.length > 0 &&
			(bashDraft ||
				parseCompactCommand(draftValue) !== undefined ||
				parsePiModeCommand(draftValue, harness) !== undefined)
		) {
			setAttachmentError(
				`${bashDraft ? "! commands do" : `${slash?.name ? `/${slash.name}` : "This command"} does`} not accept attachments. Remove the attachment and try again.`,
			);
			return;
		}
		const submittedImages = [...currentImages, ...annotationImages].map(({ type, data, mimeType }) => ({
			type,
			data,
			mimeType,
		}));
		if (submittedImages.length > MAX_RPC_IMAGES) {
			setAttachmentError("You can attach at most 8 images per message. Remove an attachment or selected element and try again.");
			return;
		}
		// Recognized mentions carry explicit routing semantics; annotations then
		// ride along inside the prompt as their own delimited plain-text block.
		const referencedSessions = findSessionMentions(
			prompt,
			sessions,
			sessionReferenceIds,
			sessionProjects,
		);
		const sessionTitles = new Set(
			referencedSessions.map(({ session }) =>
				session.title.trim().toLocaleLowerCase(),
			),
		);
		const promptWithSessions = appendSessionRouting(
			prompt,
			sessions,
			sessionReferenceIds,
			sessionProjects,
		);
		// If a session and @capability share a display name, the session chosen
		// from the combined menu wins; $skills use their own trigger.
		const promptWithCapabilities = appendCapabilityRouting(
			promptWithSessions,
			enabledSkills.filter(
				(skill) =>
					capabilityTrigger(skill) === "$" ||
					(!isNative && !sessionTitles.has(skill.name.trim().toLocaleLowerCase())),
			),
			selectedSkillIds,
		);
		const modelMentionNote =
			isNative && !commandDraft
				? buildModelMentionNote(
						findModelMentions(
							prompt,
							selectableModels(modelsByProvider, providers),
						),
					)
				: undefined;
		const promptWithModelMentions = modelMentionNote
			? `${promptWithCapabilities
					.replaceAll(MODEL_ROUTING_BEGIN, "[model routing boundary omitted]")
					.replaceAll(MODEL_ROUTING_END, "[model routing boundary omitted]")}\n\n${modelMentionNote}`
			: promptWithCapabilities;
		const sentAnnotations = commandDraft ? [] : currentAnnotations;
		const sentLocalAnnotationIds = commandDraft ? [] : local.map((a) => a.id);
		const sentSharedCaptures = commandDraft ? [] : captures.map(({ tabId, captureKey }) => ({ tabId, captureKey }));
		const sentDesignPins = commandDraft ? [] : currentDesignPins;
		const promptWithDesignPins = appendDesignPinsToPrompt(
			appendAnnotationsToPrompt(promptWithModelMentions, sentAnnotations, currentImages.length),
			sentDesignPins,
			designWorkspacePath,
		);
		const promptWithExistingContext = bashDraft
			? prompt
			: appendTerminalContextToPrompt(
					promptWithDesignPins,
					commandDraft ? undefined : currentTerminalContext,
				);
		const promptWithEditorContext = appendEditorContextToPrompt(
			appendTaskContext(promptWithExistingContext, currentExcerpts),
			commandDraft || bashDraft ? undefined : editorContext?.selection,
		);
		const promptWithContext = appendVsCodeContextToPrompt(
			promptWithEditorContext,
			commandDraft || bashDraft || vscode?.excluded ? undefined : vscode?.context,
		);
		const outgoing = appendSecrets(promptWithContext, secrets.attachments);
		const frame = `${JSON.stringify({ type: intent === "steer" ? "steer" : "follow_up", message: outgoing, streamingBehavior: intent === "steer" ? "steer" : "followUp", ...(submittedImages.length ? { images: submittedImages } : {}), id: "00000000-0000-0000-0000-000000000000" })}\n`;
		const remainingBytes = MAX_IMAGE_PROMPT_BYTES - new TextEncoder().encode(frame).byteLength;
		if (remainingBytes < 0) {
			setAttachmentError(
				"This message and its attachments are too large to send. Shorten the message or remove an attachment.",
			);
			return;
		}
		const attachDesign = imageInputSupported && sentDesignPins.some(pin => pinImage in pin);
		if (attachDesign && submittingRef.current) return;
		submittingRef.current = true;
		clearRecall();
		const submittedRevision = recallRevision.current;
		const submittedValue = draftValue;
		const submittedComposerImages = currentImages;
		setValue("");
		setCaret(0);
		imageAttachments.clear();
		setAttachmentError("");
		setMenu(null);
		if (sentLocalAnnotationIds.length) setPendingAnnotationIds((ids) => new Set([...ids, ...sentLocalAnnotationIds]));
		if (sentSharedCaptures.length) setPendingSharedCaptureKeys((keys) => new Set([...keys, ...sentSharedCaptures.map(({ captureKey }) => captureKey)]));
		secrets.release();
		try {
			if (attachDesign) {
				const imageBudget = Math.floor(MAX_COMPOSER_IMAGE_SOURCE_BYTES / 3) * 4 - submittedImages.reduce((n, image) => n + image.data.length, 0);
				const previews = await designImages(sentDesignPins, MAX_RPC_IMAGES - submittedImages.length, Math.min(remainingBytes, imageBudget));
				if (!mountedRef.current || (draftKeyRef.current !== draftKey && !isAdoptedDraft(draftKey, draftKeyRef.current))) throw new Error("Session changed during image preparation.");
				submittedImages.push(...previews);
			}
			await onSend(outgoing, submittedImages, intent);
			if (mountedRef.current && submittedValue.trim() && submittedRevision === recallRevision.current) {
				lastSentRef.current = { text: submittedValue, sentAt: Date.now(), draftKey: draftKeyRef.current ?? "" };
			}
			for (const { tabId, captureKey } of sentSharedCaptures) consume(tabId, captureKey);
			if (draftKeyRef.current && mountedRef.current && !textareaRef.current?.value)
				clearComposerDraft(draftKeyRef.current, true);
			if (sentLocalAnnotationIds.length) {
				if (localAnnotationsRef.current.every((a) => sentLocalAnnotationIds.includes(a.id))) {
					onClearAnnotations();
				} else {
					for (const id of sentLocalAnnotationIds) onRemoveAnnotation(id);
				}
			}
			if (sentDesignPins.length > 0 && mountedRef.current) {
				if (designPinsRef.current === sentDesignPins) onClearDesignPins();
				else for (const pin of sentDesignPins) onRemoveDesignPin(pin.id);
			}
			if (currentExcerpts.length) removeExcerpts?.(currentExcerpts.map((excerpt) => excerpt.id));
		} catch (error) {
			const sameDraft = draftKey === draftKeyRef.current || isAdoptedDraft(draftKey, draftKeyRef.current);
			if (mountedRef.current && sameDraft) secrets.restore();
			if ((!mountedRef.current || !sameDraft) && draftKey) {
				restoreComposerDraft(draftKey, { text: submittedValue, model, effort, fast }, true);
			}
			if (mountedRef.current && sameDraft) {
				const current = submittedRevision === recallRevision.current ? "" : textareaRef.current?.value ?? "";
				const restored = submittedValue && current
					? `${submittedValue}\n\n${current}`
					: submittedValue || current;
				setValue(restored);
				setCaret(restored.length, restored.length);
				const restoration = imageAttachments.restoreWithinLimits(submittedComposerImages);
				const detail = cleanRequestErrorDetail(error);
				const prefix = detail ? `Message was not sent (${detail.replace(/[.]+$/, "")}).` : "Message was not sent.";
				if (restoration.omitted > 0) {
					const restoredImages = restoration.restored > 0
						? ` along with ${restoration.restored} submitted image${restoration.restored === 1 ? "" : "s"}`
						: "";
					setAttachmentError(`${prefix} Your draft was restored${restoredImages}, but ${restoration.omitted} submitted image${restoration.omitted === 1 ? "" : "s"} could not be restored because the attachment limits are full.`);
				} else if (submittedComposerImages.length > 0) {
					setAttachmentError(`${prefix} Your draft and images were restored.`);
				} else {
					setAttachmentError(`${prefix} Your draft was restored.`);
				}
			}
		} finally {
			submittingRef.current = false;
			if (mountedRef.current) {
				if (sentLocalAnnotationIds.length) setPendingAnnotationIds((ids) => {
					const next = new Set(ids);
					for (const id of sentLocalAnnotationIds) next.delete(id);
					return next;
				});
				if (sentSharedCaptures.length) setPendingSharedCaptureKeys((keys) => {
					const next = new Set(keys);
					for (const { captureKey } of sentSharedCaptures) next.delete(captureKey);
					return next;
				});
				textareaRef.current?.focus();
			}
		}
	};

	const finishDictation = async (send: boolean) => {
		const transcript = await dictation.finish();
		if (!transcript) return;
		const next = value.trimEnd()
			? `${value.trimEnd()} ${transcript}`
			: transcript;
		clearRecall();
		setValue(next);
		setCaret(next.length);
		if (send) await submit(messageEnterAction, next);
		else requestAnimationFrame(() => textareaRef.current?.focus());
	};

	const sendQueuedMessageImmediately = async (queued: QueuedPrompt) => {
		if (loading || disabled) return;
		if (onSendQueuedMessage) return onSendQueuedMessage(queued);
		onDeleteQueuedMessage?.(queued);
		try {
			await onSend(queued.text, [], "steer");
		} catch {
			// sendPrompt reports failures itself; there is no composer draft to restore.
		}
	};

	const shortcutHint = (
		<ComposerShortcutHint
			visible={busy && dictation.state !== "recording"}
			instant={instant}
			enterAction={messageEnterAction}
		/>
	);
	const emptyContext = !secrets.attachments.length && images.length === 0 && unsupportedFiles.length === 0 &&
		visibleSelections.length === 0 && designPins.length === 0 &&
		!terminalSelection?.text && excerpts.length === 0;
	const prediction = value === "" && emptyContext && !menu && !queuedMessages.length &&
		!busy && !admitting && !loading && !disabled && !processingImages && !processingSelection &&
		dictation.state === "idle"
		? nativePrediction : undefined;
	const submitDisabled =
		(!value.trim() && emptyContext) ||
		processingImages ||
		(!busy && admitting) ||
		loading ||
		disabled;

	return (
		<div className={`composer-wrap ${stylex.props(workbenchStyles.composerWrap, workbenchStyles.composerWrapDocked).className ?? ""}`}>
			<ComposerSecrets secrets={secrets} />
			<AnimatePresence initial={false}>
				{queuedMessages.length ? (
					<ComposerQueue
						queuedMessages={queuedMessages}
						onSendNow={(queued) => {
							void sendQueuedMessageImmediately(queued);
						}}
						onEdit={(queued) => {
							onEditQueuedMessage?.(queued);
							setDraft(splitEditorContextBlock(splitVsCodeContextBlock(queued.text).text).text);
						}}
						onDelete={onDeleteQueuedMessage}
					/>
				) : null}
			</AnimatePresence>
			<AnimatePresence initial={false}>
				{browserExtension && extensionTabs.length > 0 ? (
					<motion.div
						key="composer-extension-tabs"
						data-testid="composer-extension-tabs-bar"
						{...stylex.props(styles.extensionTabsBar)}
						initial={instant ? false : { opacity: 0, y: 4 }}
						animate={{ opacity: 1, y: 0, transition: instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
						exit={instant ? undefined : { opacity: 0, y: 4, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
					>
						<ExtensionTabs
							extension={browserExtension}
							tabs={extensionTabs.map((tab) => {
								const key = shared.captureKeys.get(tab.tabId);
								return key && !pendingSharedCaptureKeys.has(key) ? tab : { ...tab, selection: undefined };
							})}
						/>
					</motion.div>
				) : null}
			</AnimatePresence>
			<div
				ref={dockRef}
				className={`composer ${stylex.props(composerMarker, styles.composer, floating && styles.floating, showUtilities && styles.withUtilities, imageAttachments.dragging && styles.dragging, [responsiveStyles.composer, responsiveLayoutStyles.composer]).className ?? ""}`}
				{...imageAttachments.dragHandlers}
			>
				<ComposerBusyIndicator busy={busy} admitting={admitting} instant={instant} />
				<AnimatePresence initial={false}>
					{imageAttachments.dragging ? (
						<motion.div
							key="drop-feedback"
							className={`composer-drop-feedback ${stylex.props(styles.dropFeedback).className}`}
							aria-hidden="true"
							initial={instant ? false : { opacity: 0, scale: 0.98 }}
							animate={{ opacity: 1, scale: 1, transition: instant ? { duration: 0 } : { duration: 0.14, ease: [0.23, 1, 0.32, 1] } }}
							exit={instant ? undefined : { opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
						>
							<Paperclip size={18} />
							Drop files to attach
						</motion.div>
					) : null}
				</AnimatePresence>
				{excerpts.length ? (
					<div className={`task-context-tray ${stylex.props(taskWorkflowsStyles.taskContextTray).className ?? ""}`} aria-label="Selected context attachments">
						<AnimatePresence initial={false}>
							{excerpts.map((excerpt) => (
								<motion.div
									className={`task-context-tray__item ${stylex.props(taskWorkflowsStyles.taskContextTrayItem).className ?? ""}`}
									key={excerpt.id}
									initial={instant ? false : { scale: 0.95, opacity: 0 }}
									animate={{ scale: 1, opacity: 1, transition: instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
									exit={instant ? undefined : { scale: 0.95, opacity: 0, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
								>
									<details><summary>{excerpt.source}{excerpt.path ? ` · ${excerpt.path}` : ''}{excerpt.range ? ` · ${excerpt.range}` : ''}</summary>{excerpt.sessionFile ? <small>{excerpt.sessionFile}</small> : null}<pre>{excerpt.text}</pre></details>
									<IconButton size="small" label={`Remove context ${excerpt.source}`} onClick={() => removeExcerpts?.([excerpt.id])}><X size={12} /></IconButton>
								</motion.div>
							))}
						</AnimatePresence>
					</div>
				) : null}
				<BrowserSelectionTray
					annotations={visibleSelections}
					processing={processingSelection}
					error={shared.error}
					onClear={() => {
						onClearAnnotations();
						for (const [tabId, captureKey] of shared.captureKeys) {
							if (!pendingSharedCaptureKeys.has(captureKey)) shared.consume(tabId, captureKey);
						}
					}}
					onRemove={(id) => {
						const selection = visibleSharedSelections.find(({ annotation }) => annotation.id === id);
						if (selection) shared.consume(selection.tabId, selection.captureKey);
						else onRemoveAnnotation(id);
					}}
					onReveal={onRevealBrowserReference}
				/>
				<DesignPinTray imageInputSupported={imageInputSupported} pins={designPins} onRemove={onRemoveDesignPin} onClear={onClearDesignPins} onFocusPin={onFocusDesignPin} />
				{images.length ||
				unsupportedFiles.length ||
				vscode ||
				editorContext ||
				terminalSelection?.text ? (
					<div {...stylex.props(baseStyles.scrollArea, styles.attachments)} aria-label="Attachments">
						{vscode && <VsCodeContextTray tray={vscode} />}
						<EditorSelectionTray tray={editorContext} />
						<AnimatePresence initial={false}>
							{terminalSelection?.text ? (
								<motion.div
									key="terminal-selection-chip"
									initial={instant ? false : { scale: 0.95, opacity: 0 }}
									animate={{ scale: 1, opacity: 1, transition: instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
									exit={instant ? undefined : { scale: 0.95, opacity: 0, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
									className={`composer-attachment composer-attachment--terminal ${stylex.props(styles.attachment, styles.terminalAttachment).className}`}
									title={`Selected text from ${terminalSelection.label}`}
								>
									<button
										type="button"
										{...stylex.props(styles.terminalExpand)}
										aria-expanded={terminalSelectionOpen}
										aria-label={`Inspect selected text from ${terminalSelection.label}`}
										onClick={() => setTerminalSelectionOpen((open) => !open)}
									>
										<TerminalWindow size={13} />
										<span {...stylex.props(styles.terminalLabel)}>{terminalSelection.label}</span>
										<small {...stylex.props(styles.terminalSelected)}>selected</small>
										<CaretDown
											size={11}
											{...stylex.props(styles.fixedIcon, terminalSelectionOpen && styles.openCaret)}
										/>
									</button>
									<IconButton
										size="small"
										xstyle={styles.terminalClear}
										label="Clear terminal selection"
										onClick={onClearTerminalSelection}
									>
										<X size={12} />
									</IconButton>
								</motion.div>
							) : null}
						</AnimatePresence>
						<AnimatePresence initial={false}>
							{images.map((image) => (
								<motion.div
									className={`composer-attachment ${stylex.props(styles.attachment).className}`}
									key={image.id}
									initial={instant ? false : { scale: 0.95, opacity: 0 }}
									animate={{ scale: 1, opacity: 1, transition: instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
									exit={instant ? undefined : { scale: 0.95, opacity: 0, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
								>
									<img
										{...stylex.props(styles.attachmentImage)}
										src={`data:${image.mimeType};base64,${image.data}`}
										alt=""
									/>
									<span {...stylex.props(styles.attachmentLabel)}>
										<ImageIcon {...stylex.props(styles.fixedIcon)} size={12} />
										{image.name}
									</span>
									<IconButton
										size="small"
										xstyle={styles.attachmentRemove}
										label={`Remove ${image.name}`}
										onClick={() => imageAttachments.remove(image.id)}
									>
										<X size={12} />
									</IconButton>
								</motion.div>
							))}
						</AnimatePresence>
						<AnimatePresence initial={false}>
							{unsupportedFiles.map((file) => (
								<motion.div
									className={`composer-attachment ${stylex.props(styles.attachment).className}`}
									key={file.id}
									initial={instant ? false : { scale: 0.95, opacity: 0 }}
									animate={{ scale: 1, opacity: 1, transition: instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
									exit={instant ? undefined : { scale: 0.95, opacity: 0, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
								>
									<span {...stylex.props(styles.attachmentLabel)}>
										<Paperclip {...stylex.props(styles.fixedIcon)} size={12} />
										{file.name}
									</span>
									<IconButton
										size="small"
										xstyle={styles.attachmentRemove}
										label={`Remove ${file.name}`}
										onClick={() => imageAttachments.remove(file.id)}
									>
										<X size={12} />
									</IconButton>
								</motion.div>
							))}
						</AnimatePresence>
					</div>
				) : null}
				<VsCodeContextPreview tray={vscode} onOpenInEditor={onOpenVsCodeFile} />
				<EditorSelectionPreview tray={editorContext} />
				<AnimatePresence initial={false}>
					{terminalSelectionOpen && terminalSelection?.text ? (
						<motion.div
							key="terminal-selection-preview"
							initial={instant ? false : { height: 0, opacity: 0 }}
							animate={{ height: "auto", opacity: 1, transition: instant ? { duration: 0 } : { duration: 0.18, ease: [0.23, 1, 0.32, 1] } }}
							exit={instant ? undefined : { height: 0, opacity: 0, transition: { duration: 0.13, ease: [0.2, 0, 0, 1] } }}
							style={{ overflow: "hidden" }}
							className={`composer-terminal-selection ${stylex.props(styles.terminalSelection).className}`}
							role="region"
							aria-label="Selected terminal text"
						>
							<div {...stylex.props(styles.terminalHeading)}>
								<TerminalWindow size={14} aria-hidden="true" />
								<strong {...stylex.props(styles.terminalHeadingLabel)}>{terminalSelection.label}</strong>
								{terminalSelection.truncated ? (
									<small {...stylex.props(styles.terminalTruncated)}>start truncated</small>
								) : null}
							</div>
							<pre {...stylex.props(styles.terminalText)}>{terminalSelection.text}</pre>
						</motion.div>
					) : null}
				</AnimatePresence>
				<div {...stylex.props(styles.input, floating && styles.compactInput)}>
					<ComposerTypeaheadOverlay value={value} ghostText={ghostText} mirrorRef={mirrorRef} textareaRef={textareaRef} />
					<textarea
						{...stylex.props(styles.inputLayer, styles.textarea, floating && styles.compactInput)}
						data-isolated-draft={isolatedDraft || undefined}
						data-composer-draft-key={draftKey}
						ref={textareaRef}
						value={value}
						disabled={disabled}
						rows={floating ? 1 : 2}
						onScroll={(event) => {
							if (mirrorRef.current && mirrorRef.current.scrollTop !== event.currentTarget.scrollTop) {
								mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
							}
						}}
						onFocus={() => {
							setFocused(true);
							if (typeaheadConfig?.enabled && typeaheadConfig.cwd) {
								void window.apex?.composerAutocomplete?.warm?.({
									cwd: typeaheadConfig.cwd,
									engine: typeaheadConfig.engine,
								})?.catch(() => undefined);
							}
						}}
						onBlur={() => {
							setFocused(false);
							setIsComposing(false);
							typeahead.handleBlur();
						}}
						onCompositionStart={() => setIsComposing(true)}
						onCompositionEnd={(event) => {
							setIsComposing(false);
							const { selectionStart, selectionEnd, value } = event.currentTarget;
							setCaret(selectionStart ?? value.length, selectionEnd ?? value.length);
						}}
						placeholder={
							prediction ? `${prediction}  ·  Tab to accept` : disabled
								? "Add a project to begin"
								: loading
									? "Loading session…"
									: busy
										? "Send a follow-up…"
										: admitting
											? `Starting ${shortName}…`
											: isNative
												? `Ask ${shortName} anything  ·  @ files & models  / commands  $ skills`
												: `Ask ${shortName} anything  ·  @ files  / commands  $ skills`
						}
						aria-label={`Message ${shortName}`}
						aria-description={prediction || ghostText ? `Suggestion: ${prediction || ghostText}. Press Tab to insert or Escape to dismiss.` : busy ? busyShortcutCopy(messageEnterAction).description : undefined}
						role="combobox"
						aria-autocomplete={prediction || ghostText ? "both" : "list"}
						aria-expanded={Boolean(menu && suggestions.length)}
						aria-controls={menu ? menuId : undefined}
						aria-activedescendant={
							menu && suggestions.length
								? `${menuId}-option-${activeSuggestion}`
								: undefined
						}
						onChange={(event) => {
							clearRecall();
							setValue(event.target.value);
							setCaret(event.target.selectionStart, event.target.selectionEnd);
						}}
						onSelect={(event) => {
							// React can replay the pre-acceptance selection during the same keydown.
							if (event.nativeEvent.type === "keydown" && event.nativeEvent.defaultPrevented) return;
							setCaret(event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
						}}
						onPaste={(event) => {
							const files = [...event.clipboardData.items]
								.filter((item) => item.kind === "file")
								.flatMap((item) => {
									const file = item.getAsFile();
									return file ? [file] : [];
								});
							if (!files.length) return;
							const pastedText = event.clipboardData.getData("text/plain");
							event.preventDefault();
							if (pastedText) insert(pastedText);
							void imageAttachments.ingest(files);
						}}
						onKeyDown={(event) => {
							if (
								isNative &&
								(event.metaKey || event.ctrlKey) &&
								event.shiftKey &&
								!event.altKey &&
								!event.nativeEvent.isComposing &&
								event.key.toLowerCase() === "a"
							) {
								event.preventDefault();
								handlePermissionModeChange(
									effectivePermissionMode === "supervised"
										? "full"
										: "supervised",
								);
								return;
							}
							const last = lastSentRef.current;
							if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && !event.nativeEvent.isComposing &&
								event.key.toLowerCase() === "z" && value === "" && last &&
								last.draftKey === (draftKey ?? "") && Date.now() - last.sentAt <= 30_000) {
								event.preventDefault();
								setDraft(last.text);
								setShowRecallHint(true);
								return;
							}
							if (event.key === "Backspace") forgetAcceptedMention();
							if (
								menu &&
								suggestions.length &&
								(event.key === "ArrowDown" || event.key === "ArrowUp")
							) {
								event.preventDefault();
								setActiveSuggestion((current) =>
									event.key === "ArrowDown"
										? (current + 1) % suggestions.length
										: (current - 1 + suggestions.length) % suggestions.length,
								);
								return;
							}
							// Tab completes like Enter, but leaves focus traversal alone in the Add context action menu.
							if (
								(event.key === "Enter" ||
									(event.key === "Tab" && menu !== "add")) &&
								!event.ctrlKey &&
								!event.metaKey &&
								!event.altKey &&
								!event.shiftKey &&
								!event.nativeEvent.isComposing &&
								menu &&
								suggestions.length
							) {
								event.preventDefault();
								chooseSuggestion(activeSuggestion);
								return;
							}
							if (prediction && event.currentTarget.value === "" &&
								(event.key === "Tab" || event.key === "Escape") &&
								!event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
								!event.nativeEvent.isComposing && !event.defaultPrevented) {
								event.preventDefault();
								onDismissPrediction?.();
								if (event.key === "Tab") setDraft(prediction);
								return;
							}
							if (handleTypeaheadKey(event, typeahead, setDraft, nativePrediction, onDismissPrediction)) return;
							const intent = messageActionForKey(
								{
									key: event.key,
									ctrlKey: event.ctrlKey,
									metaKey: event.metaKey,
									altKey: event.altKey,
									shiftKey: event.shiftKey,
									isComposing: event.nativeEvent.isComposing,
								},
								messageEnterAction,
							);
							if (intent) {
								event.preventDefault();
								void submit(intent);
							}
							if (event.key === "Escape" && (menu || !floating)) {
								event.preventDefault();
								setMenu(null);
							}
						}}
					/>
				</div>
				<AnimatePresence initial={false}>
					{menu && suggestions.length ? (
						<motion.div
							key={menu === "add" ? "composer-menu-add" : "composer-menu-kbd"}
							ref={menuRef}
							className={`composer-menu ${stylex.props(styles.menu, menu === "add" && styles.addMenu).className}`}
							style={{ transformOrigin: "bottom left" }}
							initial={instant || menu !== "add" ? false : { opacity: 0, scale: 0.95, y: 4 }}
							animate={{
								opacity: 1,
								scale: 1,
								y: 0,
								transition: instant || menu !== "add" ? { duration: 0 } : { duration: 0.15, ease: [0.23, 1, 0.32, 1] },
							}}
							exit={
								instant || menu !== "add"
									? undefined
									: { opacity: 0, scale: 0.96, y: 2, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }
							}
						>
							{menu === "add" && (
								<div {...stylex.props(styles.menuHeading)}>
									Add context
									<IconButton label="Close add context" onClick={() => { setMenu(null); textareaRef.current?.focus(); }}><X size={15} /></IconButton>
								</div>
							)}
							<div id={menuId} role="listbox"
								aria-label={
									menu === "command"
										? "Commands"
										: menu === "argument"
											? "Command options"
											: menu === "mention"
												? mentionsSkills
													? "Skills"
													: isNative
														? "Models, files, and sessions"
														: "Files, sessions, and capabilities"
												: "Add context"
								}
							>
								{suggestions.map((suggestion, index) => (
									<button
										id={`${menuId}-option-${index}`}
										type="button"
										role="option"
										tabIndex={-1}
										aria-selected={activeSuggestion === index}
										{...stylex.props(styles.menuItem, menu === "add" && styles.addItem, menu === "add" && suggestion.key === "settings" && styles.settingsItem, activeSuggestion === index && styles.menuItemActive)}
										key={suggestion.key}
										onMouseEnter={() => setActiveSuggestion(index)}
										onClick={suggestion.choose}
									>
										{suggestion.icon}
										<span {...stylex.props(styles.menuText)}>
											<strong {...stylex.props(styles.menuTitle)}>{suggestion.label}</strong>
											{suggestion.detail && <small {...stylex.props(styles.menuDetail)}>{suggestion.detail}</small>}
										</span>
										{menu === "add" && (suggestion.shortcut ? <kbd {...stylex.props(styles.shortcutKey)}>{suggestion.shortcut}</kbd> : <CaretRight size={12} />)}
									</button>
								))}
							</div>
						</motion.div>
					) : null}
				</AnimatePresence>
				<AnimatePresence initial={false}>
					{attachmentError ? (
						<motion.div
							key={attachmentError}
							initial={instant ? false : { opacity: 0, y: 4 }}
							animate={{ opacity: 1, y: 0, transition: instant ? { duration: 0 } : { duration: 0.15, ease: [0.23, 1, 0.32, 1] } }}
							exit={instant ? undefined : { opacity: 0, y: -2, transition: { duration: 0.11, ease: [0.2, 0, 0, 1] } }}
						>
							<Banner status="error" role="alert" xstyle={styles.attachmentError} title={attachmentError} />
						</motion.div>
					) : null}
				</AnimatePresence>
				{showRecallHint && <p role="status" {...stylex.props(styles.recallHint)}>Restored last sent prompt.</p>}
				<p
					id={imageStatusId}
					className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}
					role="status"
					aria-live="polite"
				>
					{imageAttachments.dragging
						? "Drop files to attach."
						: processingImages
							? "Adding files."
							: images.length + unsupportedFiles.length
								? `${images.length + unsupportedFiles.length} file${images.length + unsupportedFiles.length === 1 ? "" : "s"} attached.`
								: ""}
				</p>
				<div className={`composer__footer ${stylex.props(styles.footer).className}`}>
					<div className={`composer__controls ${stylex.props(styles.controls, (settingsOpen || Boolean(menu)) && styles.controlsOpen).className}`}>
						<IconButton
							label="Add context"
							data-composer-menu-trigger
							aria-expanded={menu === "add"}
							aria-controls={menu === "add" ? menuId : undefined}
							onClick={() => {
								setMenu((current) => (current === "add" ? null : "add"));
								requestAnimationFrame(() => textareaRef.current?.focus());
							}}
						>
							<Plus size={17} />
						</IconButton>
						<input
							ref={fileInputRef}
							className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}
							type="file"
							multiple
							tabIndex={-1}
							aria-label="Choose files to attach"
							aria-describedby={imageStatusId}
							disabled={disabled || loading || admitting}
							onChange={(event) => {
								const files = Array.from(event.currentTarget.files ?? []);
								event.currentTarget.value = "";
								void imageAttachments.ingest(files);
							}}
						/>
						<IconButton ref={settingsTriggerRef} label="Chat settings" aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => { setMenu(null); setSettingsOpen(true); }}><SlidersHorizontal size={17} /></IconButton>
						<ActiveConfigOverview
							dock
							harness={harness}
							conversationOnly={conversationOnly}
							mode={modeController.mode}
							hydraTier={modeController.hydraTier}
							fusionPair={modeController.pair}
							model={model}
							effort={effort}
							modelsByProvider={modelsByProvider}
							providers={providers}
							reasoningLevels={reasoningLevels}
							onModelChange={onModelChange}
							onEffortChange={onEffortChange}
							disabled={modelControlsDisabled}
							executingModel={executingModel ?? undefined}
							fast={fast}
							onOpenSettings={() => {
								setMenu(null);
								setSettingsOpen(true);
							}}
						/>
					</div>
					<AnimatePresence initial={false}>
						{settingsOpen ? (
							<Modal key="composer-chat-settings" anchor={dockRef} title="Chat settings" onClose={closeSettings}>
								<ChatSettings>
									{!isNative && !conversationOnly ? (
										<PiModeFields
											controller={modeController}
											modelsByProvider={modelsByProvider}
											providers={providers}
										>
											{modelControls}
										</PiModeFields>
									) : (
										<ChatSettingsSection>{modelControls}</ChatSettingsSection>
									)}
									{!conversationOnly || fastSupported ? (
										<ChatSettingsSection divider>
											{!conversationOnly ? (
												<ChatSettingsField label="Checkout" icon={<GitBranch size={16} aria-hidden="true" />}>
													<CheckoutPickerFields
														controller={checkoutController}
														catalog={checkoutCatalog}
														fallbackLabel={checkoutLabel}
														loading={checkoutsLoading}
														disabled={busy || admitting}
														onExecute={onExecuteCheckout}
													/>
												</ChatSettingsField>
											) : null}
											{fastSupported ? (
												<ChatSettingsField label="Service tier" icon={<Lightning size={16} aria-hidden="true" />}>
													<ApexButton
														variant="quiet"
														compact
														label="Fast"
														className={`fast-mode-toggle ${fast ? "is-active" : ""}`}
														xstyle={[
															chatSettingsStyles.fastToggle,
															fast && chatSettingsStyles.fastToggleActive,
														]}
														aria-pressed={fast}
														disabled={!fastAvailable}
														title={
															fastAvailable
																? `Use ${agentName} priority service tier`
																: `The installed ${agentName} RPC runtime does not expose fast mode`
														}
														onClick={() => onFastChange(!fast)}
													>
														<span className="fast-mode-toggle__label">Fast</span>
													</ApexButton>
												</ChatSettingsField>
											) : null}
										</ChatSettingsSection>
									) : null}
								</ChatSettings>
							</Modal>
						) : null}
					</AnimatePresence>
					<LayoutGroup id={actionClusterId}>
					<div className={`composer__actions ${stylex.props(styles.actions).className}`}>
						{!showUtilities && shortcutHint}
						<DictationLevels observeLevel={dictation.observeLevel} instant={instant} />
						{dictation.state === "connecting" ||
						dictation.state === "recording" ? (
							<motion.button
								type="button"
								layout={instant ? false : "position"}
								layoutDependency={`${dictation.state}:${busy}`}
								transition={{ layout: slideTransition }}
								{...stylex.props(styles.actionSize, styles.cancelDictation)}
								aria-label="Cancel dictation"
								title="Cancel dictation"
								onClick={dictation.cancel}
							>
								<X size={14} />
							</motion.button>
						) : (
							<ContextUsageRing
								xstyle={styles.actionSize}
								contextUsage={contextUsage}
								sessionUsage={sessionUsage}
								layout={instant ? false : "position"}
								layoutDependency={`${dictation.state}:${busy}`}
								layoutTransition={slideTransition}
							/>
						)}
						{onToggleVoice && (
							<IconButton
								label={voiceOpen ? "Close realtime voice" : "Open realtime voice"}
								aria-pressed={voiceOpen}
								className={voiceOpen ? `is-active voice-toggle--active ${stylex.props(voiceStyles.voiceToggleActive).className}` : ""}
								onClick={onToggleVoice}
							>
								<Waveform size={16} />
							</IconButton>
						)}
						<DictationButton
							state={dictation.state}
							instant={instant}
							layoutDependency={`${dictation.state}:${busy}`}
							slideTransition={slideTransition}
							disabled={Boolean(!voice || loading || disabled || admitting)}
							onClick={() => {
								if (dictation.state === "recording") void finishDictation(false);
								else void dictation.start();
							}}
						/>
						{dictation.state === "recording" ? (
							<motion.button
								type="button"
								layout={instant ? false : "position"}
								layoutDependency={`${dictation.state}:${busy}`}
								transition={{ layout: slideTransition, scale: { duration: 0.11, ease: "easeOut" } }}
								whileTap={instant ? undefined : { scale: 0.96 }}
								{...stylex.props(styles.actionSize, styles.send)}
								aria-label="Transcribe and send message"
								onClick={() => void finishDictation(true)}
							>
								<ArrowUp size={16} />
							</motion.button>
						) : (
							<ComposerSubmit
								busy={busy}
								admitting={Boolean(admitting)}
								disabled={Boolean(submitDisabled)}
								instant={instant}
								enterAction={messageEnterAction}
								slideTransition={slideTransition}
								onSubmit={(intent) => void submit(intent)}
								onStop={() => void onStop()}
							/>
						)}
					</div>
					</LayoutGroup>
				</div>
				{!isNative && !conversationOnly ? <PiModeStatus controller={modeController} /> : null}
			</div>
			<AnimatePresence initial={false}>
				{showUtilities && (
					<motion.div
						key="composer-utilities"
						className={`composer__utilities ${stylex.props(styles.utilities).className}`}
						{...arrivalMotionProps(instant, true)}
						exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
					>
						<div {...stylex.props(styles.utilitiesStart)}>
							{showNativeControls && (
								<div role="group" aria-label="Native engine and permissions" {...stylex.props(styles.nativeControls)}>
									<NativeEngineDockChip
										model={model}
										onClick={() => {
											setMenu(null);
											setSettingsOpen(true);
										}}
									/>
									<NativePermissionToggle
										model={model}
										mode={effectivePermissionMode}
										disabled={Boolean(disabled || loading)}
										onToggle={handlePermissionModeChange}
									/>
								</div>
							)}
							<SessionHarnessChip
								session={activeSession}
								onOpenSessionInHarness={onOpenSessionInHarness}
							/>
							<ExecutingModelChip executingModel={executingModel ?? undefined} />
						</div>
						{shortcutHint}
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	);
});
