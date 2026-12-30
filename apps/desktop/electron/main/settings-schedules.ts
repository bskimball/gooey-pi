import { decodeDefaultRightDockLayoutId, decodeRightDockLayout, decodeSavedRightDockLayouts } from 'apex-core/right-dock-layout'
import * as Schema from 'effect/Schema'
import { session } from 'electron'
import { requirePromptShortcuts } from 'apex-core/prompt-shortcuts'
import { isAbsolute } from 'node:path'
import { BROWSER_PARTITION, INSPECTOR_TABS, HARNESS_IDS, INTERFACE_FONT_SCALES, PROJECT_SORT_MODES, type AppSettings, type ProjectSortMode } from '../../src/types/api'
import type { JsonStateStore } from './store'
import { isModelKey, isRecord, rejectUnknownKeys, requireBoolean, requireInteger, requireSelfHostedVoiceUrl, requireString, requireWebUrl } from 'apex-core/validation'

const decodeInspectorTab = Schema.decodeUnknownOption(Schema.Literals(INSPECTOR_TABS))
const decodeDockPolicy = Schema.decodeUnknownSync(Schema.Literals(['keep', 'reset']))

export class SettingsService {
  constructor(
    private readonly store: JsonStateStore,
    private readonly validateShell: (shell: unknown) => string,
    private readonly cancelBrowserDownloads: () => void = () => undefined,
    private readonly onDidUpdate: (previous: AppSettings, next: AppSettings) => void | Promise<void> = () => undefined,
  ) {}

  get(): AppSettings { return this.store.getSettings() }

  async update(raw: unknown): Promise<AppSettings> {
    if (!isRecord(raw)) throw new TypeError('settings patch must be an object')
    // One validator per AppSettings field, compiler-enforced: adding a field
    // without a validator (or vice versa) is a type error, so a patch can
    // never be silently rejected or silently dropped.
    const validators: { [K in keyof Required<AppSettings>]: (value: unknown, current: AppSettings) => AppSettings[K] } = {
      theme: (value) => {
        if (value !== 'system' && value !== 'light' && value !== 'dark') throw new TypeError('Invalid theme')
        return value
      },
      locale: (value) => {
        if (value !== 'system' && value !== 'en' && value !== 'zh-CN') throw new TypeError('Invalid locale')
        return value
      },
      interfaceFontScale: (value) => {
        if (!INTERFACE_FONT_SCALES.includes(value as AppSettings['interfaceFontScale'])) throw new TypeError('Invalid interface font scale')
        return value as AppSettings['interfaceFontScale']
      },
      projectSortMode: (value) => {
        if (!PROJECT_SORT_MODES.includes(value as ProjectSortMode)) throw new TypeError('Invalid project sort mode')
        return value as ProjectSortMode
      },
      sidebarOpen: (value) => requireBoolean(value, 'sidebarOpen'),
      inspectorOpen: (value) => requireBoolean(value, 'inspectorOpen'),
      showFileChangesPopup: (value) => requireBoolean(value, 'showFileChangesPopup'),
      checkoutStrategy: (value) => {
        if (value !== 'worktree' && value !== 'branch') throw new TypeError('Invalid checkout strategy')
        return value
      },
      keepRunningInBackground: (value) => requireBoolean(value, 'keepRunningInBackground'),
      launchAtLogin: (value) => requireBoolean(value, 'launchAtLogin'),
      terminalOpen: (value) => requireBoolean(value, 'terminalOpen'),
      browserAskForDownloads: (value) => requireBoolean(value, 'browserAskForDownloads'),
      reduceMotion: (value) => requireBoolean(value, 'reduceMotion'),
      showReasoningSummaries: (value) => requireBoolean(value, 'showReasoningSummaries'),
      showToolCalls: (value) => requireBoolean(value, 'showToolCalls'),
      telemetry: (value) => requireBoolean(value, 'telemetry'),
      askUserEnabled: (value) => requireBoolean(value, 'askUserEnabled'),
      browserEnabled: (value) => requireBoolean(value, 'browserEnabled'),
      computerUseEnabled: (value) => requireBoolean(value, 'computerUseEnabled'),
      defaultInspectorTab: (value) => {
        const tab = decodeInspectorTab(value)
        if (tab._tag === 'None') throw new TypeError('Invalid inspector tab')
        return tab.value
      },
      rightDockLayout: (value) => {
        const layout = decodeRightDockLayout(value)
        if (!layout) throw new TypeError('Invalid right dock layout')
        return layout
      },
      savedRightDockLayouts: (value) => {
        const layouts = decodeSavedRightDockLayouts(value)
        if (!layouts) throw new TypeError('Invalid saved right dock layouts')
        return layouts
      },
      defaultRightDockLayoutId: (value) => {
        const id = decodeDefaultRightDockLayoutId(value)
        if (id._tag === 'None') throw new TypeError('Invalid default right dock layout ID')
        return id.value
      },
      rightDockNewSessionPolicy: (value) => decodeDockPolicy(value),
      promptShortcuts: requirePromptShortcuts,
      messageEnterAction: (value) => {
        if (value !== 'queue' && value !== 'steer') throw new TypeError('Invalid message Enter action')
        return value
      },
      runtimePaths: (value, current) => {
        if (!isRecord(value)) throw new TypeError('runtimePaths must be an object')
        rejectUnknownKeys(value, HARNESS_IDS, 'runtimePaths')
        const paths = { ...current.runtimePaths }
        for (const harness of HARNESS_IDS) {
          if (!Object.hasOwn(value, harness)) continue
          const path = requireString(value[harness], `runtimePaths.${harness}`, { max: 4_096 })
          if (path && !isAbsolute(path)) throw new TypeError(`runtimePaths.${harness} must be absolute`)
          paths[harness] = path
        }
        return paths
      },
      enabledHarnesses: (value) => {
        if (!Array.isArray(value) || value.length > HARNESS_IDS.length) throw new TypeError('enabledHarnesses must be a bounded array')
        const enabled = [...new Set(value.map((entry, index) => {
          if (entry !== 'pi' && entry !== 'native') throw new TypeError(`enabledHarnesses[${index}] is invalid`)
          return entry
        }))]
        if (!enabled.length) throw new TypeError('At least one harness must be enabled')
        return enabled
      },
      browserHome: (value) => requireWebUrl(value),
      terminalShell: (value) => this.validateShell(value),
      activeHarness: (value) => {
        if (value !== 'pi' && value !== 'native') throw new TypeError('Invalid harness')
        return value
      },
      petEnabled: (value) => requireBoolean(value, 'petEnabled'),
      petId: (value) => {
        const id = requireString(value, 'petId', { min: 1, max: 128, trim: true })
        if (!/^[a-z0-9][a-z0-9._/-]{0,127}$/i.test(id)) throw new TypeError('Invalid pet id')
        return id
      },
      petSize: (value) => requireInteger(value, 'petSize', 50, 125),
      voiceTranscriptionProvider: (value) => {
        if (value !== 'openai-live' && value !== 'openai' && value !== 'groq' && value !== 'deepgram' && value !== 'self-hosted' && value !== 'local-whisper') throw new TypeError('Invalid voice transcription provider')
        return value
      },
      voiceOpenAiLiveTranscriptionModel: (value) => this.voiceModel(value, 'voiceOpenAiLiveTranscriptionModel'),
      voiceOpenAiTranscriptionModel: (value) => this.voiceModel(value, 'voiceOpenAiTranscriptionModel'),
      voiceGroqTranscriptionModel: (value) => this.voiceModel(value, 'voiceGroqTranscriptionModel'),
      voiceDeepgramTranscriptionModel: (value) => this.voiceModel(value, 'voiceDeepgramTranscriptionModel'),
      voiceSelfHostedUrl: (value) => {
        const url = requireString(value, 'voiceSelfHostedUrl', { max: 2_048, trim: true })
        return url ? requireSelfHostedVoiceUrl(url) : ''
      },
      voiceSelfHostedModel: (value) => {
        const model = requireString(value, 'voiceSelfHostedModel', { max: 128, trim: true })
        if (model && !/^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(model)) throw new TypeError('voiceSelfHostedModel is not valid')
        return model
      },
      voiceLocalWhisperExecutable: (value) => requireString(value, 'voiceLocalWhisperExecutable', { max: 4_096, trim: true }),
      voiceLocalWhisperModel: (value) => requireString(value, 'voiceLocalWhisperModel', { max: 4_096, trim: true }),
      voiceRealtimeModel: (value) => this.voiceModel(value, 'voiceRealtimeModel'),
      voiceRealtimeVoice: (value) => this.voiceModel(value, 'voiceRealtimeVoice'),
      codexBackgroundCompaction: (value) => requireBoolean(value, 'codexBackgroundCompaction'),
      codexPromptPredictions: (value) => requireBoolean(value, 'codexPromptPredictions'),
      antigravityPromptPredictions: (value) => requireBoolean(value, 'antigravityPromptPredictions'),
      claudePromptPredictions: (value) => requireBoolean(value, 'claudePromptPredictions'),
      composerAutocomplete: (value) => requireBoolean(value, 'composerAutocomplete'),
      editorAutocomplete: (value) => requireBoolean(value, 'editorAutocomplete'),
      editorFormatOnSave: (value) => requireBoolean(value, 'editorFormatOnSave'),
      editorAutocompleteModels: (value) => {
        if (!isRecord(value)) throw new TypeError('editorAutocompleteModels must be an object')
        rejectUnknownKeys(value, ['codex', 'antigravity', 'claude'], 'editorAutocompleteModels')
        const limits = { min: 1, max: 256, trim: true }
        return {
          codex: requireString(value.codex, 'editorAutocompleteModels.codex', limits),
          antigravity: requireString(value.antigravity, 'editorAutocompleteModels.antigravity', limits),
          claude: requireString(value.claude, 'editorAutocompleteModels.claude', limits),
        }
      },
      piDisabledProviders: (value) => {
        if (!Array.isArray(value) || value.length > 256) throw new TypeError('piDisabledProviders must be a bounded array')
        return [...new Set(value.map((entry, index) => {
          const id = requireString(entry, `piDisabledProviders[${index}]`, { min: 1, max: 128, trim: true })
          if (!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(id)) throw new TypeError(`piDisabledProviders[${index}] is not a valid provider ID`)
          return id
        }))]
      },
      piDisabledModels: (value) => this.disabledModels(value, 'piDisabledModels'),
      lastSelectedModels: (value, current) => {
        if (!isRecord(value)) throw new TypeError('lastSelectedModels must be an object')
        rejectUnknownKeys(value, HARNESS_IDS, 'lastSelectedModels')
        const models = { ...current.lastSelectedModels }
        for (const harness of HARNESS_IDS) {
          if (!Object.hasOwn(value, harness)) continue
          const model = requireString(value[harness], `lastSelectedModels.${harness}`, { max: 385, trim: true })
          if (model && !isModelKey(model)) throw new TypeError(`lastSelectedModels.${harness} is not a valid model key`)
          models[harness] = model
        }
        return models
      },
    }
    const keys = Object.keys(validators) as Array<keyof AppSettings>
    rejectUnknownKeys(raw, keys, 'settings patch')
    let previous: AppSettings | undefined
    const next = await this.store.update((state) => {
      previous = structuredClone(state.settings)
      const applyField = <K extends keyof AppSettings>(key: K): void => {
        if (raw[key] !== undefined) state.settings[key] = validators[key](raw[key], state.settings)
      }
      for (const key of keys) applyField(key)
      return state.settings
    })
    await this.onDidUpdate(previous!, next)
    return next
  }

  private voiceModel(value: unknown, label: string): string {
    const model = requireString(value, label, { min: 1, max: 128, trim: true })
    if (!/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(model)) throw new TypeError(`${label} is not valid`)
    return model
  }

  private disabledModels(value: unknown, label: string): string[] {
    if (!Array.isArray(value) || value.length > 5_000) throw new TypeError(`${label} must be a bounded array`)
    return [...new Set(value.map((entry, index) => {
      const key = requireString(entry, `${label}[${index}]`, { min: 3, max: 385, trim: true })
      if (!isModelKey(key)) throw new TypeError(`${label}[${index}] is not a valid model key`)
      return key
    }))]
  }

  async resetBrowserData(): Promise<boolean> {
    try {
      this.cancelBrowserDownloads()
      const browserSession = session.fromPartition(BROWSER_PARTITION)
      await Promise.all([
        browserSession.clearStorageData(), browserSession.clearCache(), browserSession.clearAuthCache(),
        session.defaultSession.clearStorageData(), session.defaultSession.clearCache(), session.defaultSession.clearAuthCache(),
      ])
      return true
    } catch (error) {
      console.warn('Browser data reset failed:', error instanceof Error ? error.message : error)
      return false
    }
  }
}
