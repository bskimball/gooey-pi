import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { DEFAULT_NATIVE_ENGINE, nativeEngineDescriptor, firstNativeEngine, nativeEngineForSessionFile } from 'apex-core/native-engines'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useId, useState } from 'react'
import { CaretRight, Check, WarningCircle } from '../icons'
import { collapseMotionProps, useInstantMotion } from '../ContentMotion'
import type { EffectiveCapability, EffectiveInstructionSource, EffectiveRunConfig, HarnessId, RuntimeInfo } from '@/types/api'

const styles = stylex.create({
  body: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', rowGap: 14, paddingTop: 8, paddingBottom: 4 },
  metadata: {
    display: 'grid',
    gridTemplateColumns: 'max-content minmax(0, 1fr)',
    alignItems: 'baseline',
    columnGap: 12,
    rowGap: 4,
    margin: 0,
    color: 'var(--text-tertiary)',
    fontSize: 'var(--fs-ui)',
  },
  value: { margin: 0, color: 'var(--text)', textAlign: 'right', overflowWrap: 'anywhere' },
  subhead: { flexWrap: 'wrap', rowGap: 2, marginTop: 0, marginBottom: 6 },
  heading: { color: 'var(--text-secondary)' },
  list: {
    display: 'grid',
    columnGap: 12,
    rowGap: 2,
    margin: 0,
    padding: 0,
    listStyle: 'none',
    color: 'var(--text-secondary)',
    fontSize: 'var(--fs-ui)',
  },
  sources: { gridTemplateColumns: 'minmax(0, 1fr) max-content max-content' },
  source: { display: 'grid', gridColumn: '1 / -1', gridTemplateColumns: 'subgrid', columnGap: 'normal' },
  path: { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  scope: { color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
  size: { fontVariantNumeric: 'tabular-nums', textAlign: 'right' },
  extensions: { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  extension: {
    minWidth: 0,
    columnGap: 6,
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    fontSize: 'inherit',
    fontWeight: 400,
    overflowWrap: 'anywhere',
  },
  check: { flexShrink: 0, color: 'var(--text-tertiary)' },
  warning: { flexShrink: 0, color: 'var(--warning)' },
})

const NOT_REPORTED = 'Not yet reported'

const CAPABILITY_LABELS: Record<string, string> = {
  piFastMode: 'Fast mode',
  schedule: 'Schedules',
  browser: 'Browser',
  browserAgent: 'Browser agent',
  askUser: 'Ask user',
  collaboration: 'Collaboration',
  mcpHub: 'MCP Hub',
}

const SCOPE_LABELS: Record<EffectiveInstructionSource['scope'], string> = {
  user: 'Global',
  project: 'Project',
  parent: 'Parent',
}

interface LoadedConfig { cwd: string; config: EffectiveRunConfig }

/** Reads the effective config once per project/session change; returns null until the result for the current cwd arrives, undefined when unavailable. */
function useEffectiveRunConfig(cwd: string | undefined, sessionKey: string | undefined): EffectiveRunConfig | null | undefined {
  const [loaded, setLoaded] = useState<LoadedConfig | null>(null)
  useEffect(() => {
    const read = typeof window !== 'undefined' ? window.apex?.runtime?.effectiveConfig : undefined
    if (!read || !cwd) { setLoaded(null); return }
    let current = true
    void read(cwd).then((next) => {
      if (current) setLoaded((previous) => previous?.cwd === cwd && JSON.stringify(previous.config) === JSON.stringify(next) ? previous : { cwd, config: next })
    }).catch(() => { if (current) setLoaded(null) })
    return () => { current = false }
  }, [cwd, sessionKey])
  if (!cwd || typeof window === 'undefined' || !window.apex?.runtime?.effectiveConfig) return undefined
  return loaded?.cwd === cwd ? loaded.config : null
}

function shortPath(path: string, cwd: string | undefined): string {
  const normalized = path.replaceAll('\\', '/')
  const root = cwd?.replaceAll('\\', '/').replace(/\/+$/, '')
  if (root && normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1)
  return normalized.split('/').slice(-3).join('/')
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  return `${kb >= 10 ? Math.round(kb) : kb.toFixed(1).replace(/\.0$/, '')} KB`
}

function capabilityLabel({ capability }: EffectiveCapability): string {
  return CAPABILITY_LABELS[capability] ?? capability.replace(/([a-z])([A-Z])/g, '$1 $2')
}

interface RunConfigSectionProps {
  harness?: HarnessId
  runtime?: RuntimeInfo | null
  behaviorMode?: string
  cwd?: string
  sessionKey?: string
}

export function RunConfigSection({ harness, runtime, behaviorMode, cwd, sessionKey }: RunConfigSectionProps) {
  const [open, setOpen] = useState(false)
  const [keyboardToggle, setKeyboardToggle] = useState(false)
  const instant = useInstantMotion() || keyboardToggle
  const bodyId = useId()
  const isNative = harness === 'native' || runtime?.harness === 'native' || Boolean(sessionKey?.startsWith('native://'))
  const nativeEngineLabel = nativeEngineDescriptor(firstNativeEngine(runtime?.engine, nativeEngineForSessionFile(sessionKey)) ?? DEFAULT_NATIVE_ENGINE).label
  const config = useEffectiveRunConfig(isNative ? undefined : cwd, sessionKey)
  const model = runtime?.executingModel?.label ?? runtime?.model?.name ?? runtime?.model?.id
  const effort = runtime?.thinkingLevel
  const summaryParts = [model, effort, isNative ? nativeEngineLabel : behaviorMode].filter((value): value is string => Boolean(value))
  const totalSkills = config ? config.skillDirs.reduce((sum, dir) => sum + dir.count, 0) : 0
  const presentExtensions = config ? config.injectedCapabilities.filter((item) => item.present).length : 0
  const missingExtensions = config ? config.injectedCapabilities.length - presentExtensions : 0
  return (
    <section className={[`summary-section run-config${open ? ' is-open' : ''}`, stylex.props(inspectorStyles.summarySection, inspectorStyles.summarySectionRunConfig).className].filter(Boolean).join(' ')}>
      <h3 className="run-config__heading">
        <button
          type="button"
          className={`run-config__toggle ${stylex.props(inspectorStyles.runConfigToggle).className ?? ""}`}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={(event) => {
            setKeyboardToggle(event.detail === 0)
            setOpen((value) => !value)
          }}
        >
          <CaretRight size={12} className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ""}`} aria-hidden="true" />
          <span className={`run-config__title ${stylex.props(inspectorStyles.runConfigTitle).className ?? ""}`}>Run configuration</span>
          <span className={`run-config__summary ${stylex.props(inspectorStyles.runConfigSummary).className ?? ""}`} title={summaryParts.join(' · ') || undefined}>
            {summaryParts.length ? summaryParts.join(' · ') : NOT_REPORTED}
          </span>
          {missingExtensions > 0 ? (
            <span className={`run-config__alert ${stylex.props(inspectorStyles.runConfigAlert).className ?? ""}`} title={`${missingExtensions} bundled ${missingExtensions === 1 ? 'extension' : 'extensions'} missing`}>
              <WarningCircle size={12} aria-hidden="true" />
            </span>
          ) : null}
        </button>
      </h3>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div {...collapseMotionProps(instant)}>
            <div id={bodyId} className={`run-config__body ${stylex.props(styles.body).className ?? ''}`}>
              <dl {...stylex.props(styles.metadata)}>
                {isNative ? (
                  <>
                    <dt>Engine</dt>
                    <dd {...stylex.props(styles.value)}>{nativeEngineLabel}</dd>
                  </>
                ) : null}
                <dt>Model</dt>
                <dd {...stylex.props(styles.value)} title={model ?? undefined}>{model ?? NOT_REPORTED}</dd>
                <dt>Effort</dt>
                <dd {...stylex.props(styles.value)}>{effort ?? NOT_REPORTED}</dd>
                {isNative ? (
                  <>
                    <dt>Approval</dt>
                    <dd {...stylex.props(styles.value)}>{runtime?.permissionMode === 'supervised' ? 'Supervised' : 'Autonomous'}</dd>
                    <dt>MCP bridge</dt>
                    <dd {...stylex.props(styles.value)}>Apex loopback · MCP Hub</dd>
                  </>
                ) : (
                  <>
                    <dt>Mode</dt>
                    <dd {...stylex.props(styles.value)}>{behaviorMode ?? NOT_REPORTED}</dd>
                  </>
                )}
              </dl>
              {config === undefined ? null : config === null ? <p className={`run-config__empty ${stylex.props(inspectorStyles.runConfigEmpty).className ?? ""}`}>Loading…</p> : (
                <>
                  <div>
                    <div className={`run-config__subhead ${stylex.props(inspectorStyles.runConfigSubhead, styles.subhead).className ?? ''}`}>
                      <h4 {...stylex.props(styles.heading)}>Instructions &amp; skills</h4>
                      <span>
                        {config.instructionSources.length} {config.instructionSources.length === 1 ? 'file' : 'files'}
                        {totalSkills > 0 ? ` · ${totalSkills} ${totalSkills === 1 ? 'skill' : 'skills'}` : ''}
                      </span>
                    </div>
                    {config.instructionSources.length || config.skillDirs.length ? (
                      <ul className={`run-config__items ${stylex.props(styles.list, styles.sources).className ?? ''}`}>
                        {config.instructionSources.map((source) => (
                          <li key={source.path} title={source.path} {...stylex.props(styles.source)}>
                            <span {...stylex.props(styles.path)}>{source.scope === 'user' ? source.kind : shortPath(source.path, cwd)}</span>
                            <span {...stylex.props(styles.scope)}>{SCOPE_LABELS[source.scope]}</span>
                            <small {...stylex.props(styles.size)}>{formatBytes(source.bytes)}</small>
                          </li>
                        ))}
                        {config.skillDirs.map((dir) => (
                          <li key={dir.path} title={dir.path} {...stylex.props(styles.source)}>
                            <span {...stylex.props(styles.path)}>{shortPath(dir.path, cwd)}</span>
                            <span {...stylex.props(styles.scope)}>Skills</span>
                            <small {...stylex.props(styles.size)}>{dir.count}</small>
                          </li>
                        ))}
                      </ul>
                    ) : <p {...stylex.props(inspectorStyles.runConfigEmpty)}>No instruction files found</p>}
                  </div>
                  <div>
                    <div className={`run-config__subhead ${stylex.props(inspectorStyles.runConfigSubhead, styles.subhead).className ?? ''}`}>
                      <h4 {...stylex.props(styles.heading)}>Bundled extensions</h4>
                      <span>{presentExtensions}/{config.injectedCapabilities.length} bundled</span>
                    </div>
                    <ul className={`run-config__chips ${stylex.props(styles.list, styles.extensions).className ?? ''}`}>
                      {config.injectedCapabilities.map((item) => (
                        <li
                          key={item.capability}
                          title={`${item.filename} (${item.present ? 'bundled' : 'missing'})`}
                          className={`${item.present ? 'is-present' : 'is-missing'} ${stylex.props(styles.extension).className ?? ''}`}
                        >
                          {item.present ? <Check size={12} aria-hidden="true" {...stylex.props(styles.check)} /> : <WarningCircle size={12} aria-hidden="true" {...stylex.props(styles.warning)} />}
                          <span>{capabilityLabel(item)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  )
}
