import { Badge } from '@astryxdesign/core/Badge'
import { Button as AstryxButton, type ButtonProps } from '@astryxdesign/core/Button'
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import * as stylex from '@stylexjs/stylex'
import { useActorRef, useSelector } from '@xstate/react'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as railStyles } from 'apex-ui/styles/rail.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Ref } from 'react'
import {
  isLiveHarnessBusyPhase,
  type LiveHarnessApplyResult,
  type LiveHarnessChangeKind,
  type LiveHarnessPhase,
  type LiveHarnessReloadSkillsResult,
  type LiveHarnessStatus,
} from '@/hooks/useLiveHarness'
import { collapseMotionProps, useInstantMotion } from './ContentMotion'
import {
  ArrowClockwise,
  ArrowsClockwise,
  CaretDown,
  CircleNotch,
  FileText,
  GitDiff,
  GitFork,
  Sparkle,
  Warning,
  X,
} from './icons'
import { styles } from './liveHarnessChip.stylex'
import {
  busyLabelForPhase,
  changeCategoryLabel,
  checkoutLabel,
  extractFeedback,
  formatError,
  railTooltipText,
  rollbackReasonLabel,
  shortGitHead,
} from './liveHarnessChipHelpers'
import {
  isLiveHarnessChipActing,
  isLiveHarnessMenuOpen,
  isLiveHarnessRollbackDetailsOpen,
  liveHarnessChipMachine,
  type LiveHarnessChipAction,
} from './liveHarnessChipMachine'
import { WarmTooltip } from './react-bits/WarmTooltip'
import { IconButton } from './ui'

const EASE_OUT = [0.23, 1, 0.32, 1] as const
const EASE_EXIT = [0.2, 0, 0, 1] as const

export interface LiveHarnessChipProps {
  status: LiveHarnessStatus | null | undefined
  variant?: 'toolbar' | 'rail'
  busy?: boolean
  onCheckChanges?: () => Promise<LiveHarnessStatus | null | void> | void
  onApplyUi?: () => Promise<LiveHarnessApplyResult | null | void> | void
  onRebuildAndRestart?: () => Promise<LiveHarnessApplyResult | null | void> | void
  onReloadSkills?: () => Promise<LiveHarnessReloadSkillsResult | null | void> | void
  onDismissRollback?: () => Promise<LiveHarnessStatus | null | void> | void
  onRevealPath?: (path: string) => Promise<void> | void
}

interface ChipButtonProps extends ButtonProps {
  title?: string
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (!ref) return
  if (typeof ref === 'function') ref(value)
  else (ref as { current: T | null }).current = value
}

function ChipButton({ title, isDisabled, ref, ...props }: ChipButtonProps) {
  const innerRef = useRef<HTMLButtonElement | null>(null)
  const attachRef = useCallback(
    (node: HTMLButtonElement | null) => {
      innerRef.current = node
      assignRef(ref, node)
    },
    [ref],
  )

  useLayoutEffect(() => {
    const button = innerRef.current
    if (!button) return
    button.disabled = Boolean(isDisabled)
    if (title !== undefined) button.setAttribute('title', title)
    else button.removeAttribute('title')
    const live = button.querySelector('[role="status"][aria-live="polite"]')
    if (live && !live.textContent) live.removeAttribute('role')
  }, [isDisabled, title])

  return <AstryxButton {...props} ref={attachRef} isDisabled={isDisabled} />
}

function labelMotionProps(instant: boolean) {
  return {
    initial: instant ? (false as const) : { opacity: 0, scale: 0.95 },
    animate: { opacity: 1, scale: 1 },
    exit: instant ? undefined : { opacity: 0, scale: 0.95, transition: { duration: 0.1, ease: EASE_EXIT } },
    transition: instant ? { duration: 0 } : { duration: 0.16, ease: EASE_OUT },
  }
}

export const LiveHarnessChip = memo(function LiveHarnessChip({
  status,
  variant = 'toolbar',
  busy = false,
  onCheckChanges,
  onApplyUi,
  onRebuildAndRestart,
  onReloadSkills,
  onDismissRollback,
  onRevealPath,
}: LiveHarnessChipProps) {
  const instant = useInstantMotion()
  const actorRef = useActorRef(liveHarnessChipMachine)
  const menuOpen = useSelector(actorRef, isLiveHarnessMenuOpen)
  const rollbackDetailsOpen = useSelector(actorRef, isLiveHarnessRollbackDetailsOpen)
  const acting = useSelector(actorRef, isLiveHarnessChipActing)
  const activeAction = useSelector(actorRef, (snapshot) => snapshot.context.activeAction)
  const feedback = useSelector(actorRef, (snapshot) => snapshot.context.feedback)

  const hasRollback = Boolean(status?.rollbackNotice?.rolledBack)

  useEffect(() => {
    actorRef.send({ type: 'SYNC_ROLLBACK_PRESENCE', hasRollbackNotice: hasRollback })
  }, [actorRef, hasRollback])

  useEffect(() => {
    if (!feedback) return
    const delayMs = feedback.tone === 'error' || feedback.tone === 'warning' ? 7000 : 4500
    const timer = window.setTimeout(() => {
      actorRef.send({ type: 'DISMISS_FEEDBACK', id: feedback.id })
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [actorRef, feedback])

  const isBusy = Boolean(busy || acting || isLiveHarnessBusyPhase(status?.phase))

  const runAction = useCallback(
    async (
      action: LiveHarnessChipAction,
      fn: (() => Promise<unknown> | unknown) | undefined,
      options?: { keepMenuOpen?: boolean },
    ) => {
      if (!fn || isBusy) return
      if (actorRef.getSnapshot().matches({ action: 'acting' })) return
      const token = Symbol(action)
      actorRef.send({ type: 'START_ACTION', action, token, keepMenuOpen: options?.keepMenuOpen })
      try {
        const result = await fn()
        actorRef.send({ type: 'ACTION_SUCCEEDED', token, feedback: extractFeedback(result) })
      } catch (error) {
        actorRef.send({ type: 'ACTION_FAILED', token, message: formatError(error) })
      }
    },
    [actorRef, isBusy],
  )

  const enabled = Boolean(status?.enabled)
  const isPreviewClone = Boolean(status?.isPreviewClone)
  const changeKind: LiveHarnessChangeKind = status?.changeKind ?? 'clean'
  const changedCount = status?.changedFiles.length ?? 0
  const sha = shortGitHead(status?.gitHead)
  const checkoutName = checkoutLabel(status?.checkoutRoot)
  const supervised = Boolean(status?.supervised)
  const phase: LiveHarnessPhase = status?.phase ?? 'idle'

  const menuItems = useMemo<DropdownMenuOption[]>(() => {
    if (!status || !enabled) return []
    const items: DropdownMenuOption[] = [
      {
        id: 'reload-ui',
        label: 'Reload UI',
        description: 'Zero-downtime renderer reload',
        icon: <ArrowsClockwise size={14} aria-hidden="true" />,
        isDisabled: isBusy || !onApplyUi,
        onClick: () => { void runAction('applyUi', onApplyUi) },
      },
      {
        id: 'reload-skills',
        label: 'Reload skills & extensions',
        description: 'Refresh bundled skills without restarting',
        icon: <Sparkle size={14} aria-hidden="true" />,
        isDisabled: isBusy || !onReloadSkills,
        onClick: () => { void runAction('reloadSkills', onReloadSkills) },
      },
      {
        id: 'rebuild-restart',
        label: supervised ? 'Rebuild & Restart' : 'Rebuild & Restart (supervisor required)',
        description: supervised
          ? 'Rebuild main process and resume session'
          : 'Run under the live supervisor to restart in place',
        icon: <ArrowClockwise size={14} aria-hidden="true" />,
        isDisabled: isBusy || !supervised || !onRebuildAndRestart,
        onClick: () => { void runAction('rebuildAndRestart', onRebuildAndRestart) },
      },
      { type: 'divider' },
      {
        id: 'check-changes',
        label: 'Check for changes',
        icon: <GitDiff size={14} aria-hidden="true" />,
        isDisabled: isBusy || !onCheckChanges,
        onClick: () => { void runAction('checkChanges', onCheckChanges, { keepMenuOpen: true }) },
      },
    ]

    if (status.logPath && onRevealPath) {
      const logPath = status.logPath
      items.push({
        id: 'reveal-log',
        label: 'Reveal supervisor log',
        icon: <FileText size={14} aria-hidden="true" />,
        isDisabled: isBusy,
        onClick: () => { void runAction('revealLog', () => onRevealPath(logPath)) },
      })
    }

    return items
  }, [enabled, isBusy, onApplyUi, onCheckChanges, onRebuildAndRestart, onReloadSkills, onRevealPath, runAction, status, supervised])

  if (!status || (!enabled && !isPreviewClone)) return null

  if (isPreviewClone && !enabled) {
    if (variant === 'rail') {
      const previewTooltip = 'Preview clone · Isolated profile'
      return (
        <WarmTooltip content={previewTooltip} placement="right">
          <span
            role="img"
            tabIndex={0}
            aria-label={previewTooltip}
            title={previewTooltip}
            {...stylex.props(baseStyles.noDrag, styles.railPreviewIcon)}
          >
            <GitFork size={18} aria-hidden="true" />
          </span>
        </WarmTooltip>
      )
    }

    return (
      <span
        {...stylex.props(baseStyles.noDrag, styles.root)}
        title="Isolated preview clone profile — changes here do not modify your primary Apex profile."
      >
        <Badge
          variant="neutral"
          icon={<GitFork size={11} aria-hidden="true" />}
          label="Preview clone"
          xstyle={styles.previewBadge}
        />
      </span>
    )
  }

  const rollbackNotice = hasRollback ? status.rollbackNotice : undefined
  const isActionable = changeKind === 'ui' || changeKind === 'assets' || changeKind === 'main'
  const busyText = busyLabelForPhase(phase, activeAction)
  const fileSuffix = changedCount > 0 ? ` (${changedCount} changed ${changedCount === 1 ? 'file' : 'files'})` : ''

  const primaryAction = (() => {
    if (changeKind === 'ui') {
      return {
        label: isBusy ? busyText : 'Reload UI',
        title: `Reload renderer UI without restarting${fileSuffix}`,
        icon: <ArrowsClockwise size={12} aria-hidden="true" />,
        onPress: () => { void runAction('applyUi', onApplyUi) },
        disabled: isBusy || !onApplyUi,
      }
    }
    if (changeKind === 'assets') {
      return {
        label: isBusy ? busyText : 'Reload skills',
        title: `Reload bundled skills & extensions${fileSuffix}`,
        icon: <Sparkle size={12} aria-hidden="true" />,
        onPress: () => { void runAction('reloadSkills', onReloadSkills) },
        disabled: isBusy || !onReloadSkills,
      }
    }
    if (changeKind === 'main') {
      if (supervised) {
        return {
          label: isBusy ? busyText : 'Restart',
          title: `Rebuild and restart Apex to apply main-process changes${fileSuffix}`,
          icon: <ArrowClockwise size={12} aria-hidden="true" />,
          onPress: () => { void runAction('rebuildAndRestart', onRebuildAndRestart) },
          disabled: isBusy || !onRebuildAndRestart,
        }
      }
      return {
        label: isBusy ? busyText : 'Restart needed',
        title: 'Main-process files changed. Restart Apex manually or run under the live supervisor.',
        icon: <Warning size={12} aria-hidden="true" />,
        onPress: () => actorRef.send({ type: 'OPEN_MENU' }),
        disabled: isBusy,
      }
    }
    return null
  })()

  const pillToneStyle =
    hasRollback || changeKind === 'main'
      ? styles.pillWarning
      : phase === 'error'
        ? styles.pillError
        : isActionable
          ? styles.pillAction
          : undefined

  const menuHeader = (
    <div {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.headerTop)}>
        <span {...stylex.props(styles.headerTitleGroup)}>
          <span
            {...stylex.props(
              styles.statusDot,
              supervised && styles.statusDotSupervised,
              phase === 'error' && styles.statusDotError,
            )}
            aria-hidden="true"
          />
          <span {...stylex.props(styles.headerTitle)}>
            {supervised ? 'Live harness' : 'Local checkout'}
          </span>
        </span>
        {sha || status.buildId ? (
          <span {...stylex.props(styles.headerMeta)}>{sha ?? status.buildId}</span>
        ) : null}
      </div>

      <div {...stylex.props(styles.headerSummary)}>
        {changedCount > 0
          ? `${changedCount} changed ${changedCount === 1 ? 'file' : 'files'} (${changeCategoryLabel(changeKind)})`
          : checkoutName
            ? `Up to date · ${checkoutName}`
            : 'Up to date'}
        {isPreviewClone ? ' · Preview clone' : ''}
        {changedCount > 0 ? (
          <ul {...stylex.props(styles.filePreviewList)}>
            {status.changedFiles.slice(0, 3).map((file) => (
              <li key={file} {...stylex.props(styles.filePreviewItem)} title={file}>
                {file}
              </li>
            ))}
            {changedCount > 3 ? (
              <li {...stylex.props(styles.filePreviewItem)}>+{changedCount - 3} more</li>
            ) : null}
          </ul>
        ) : null}
      </div>

      {rollbackNotice ? (
        <div {...stylex.props(styles.rollbackBox)} role="alert">
          <div {...stylex.props(styles.rollbackHeader)}>
            <Warning size={13} aria-hidden="true" />
            <span>Rolled back · {rollbackReasonLabel(rollbackNotice)}</span>
          </div>
          {rollbackNotice.at ? (
            <div {...stylex.props(styles.rollbackMeta)}>Recovered at {rollbackNotice.at}</div>
          ) : null}
          <AnimatePresence initial={false}>
            {rollbackNotice.detail && rollbackDetailsOpen ? (
              <motion.div key="rollback-detail" {...collapseMotionProps(instant)}>
                <pre {...stylex.props(styles.rollbackDetail)}>{rollbackNotice.detail}</pre>
              </motion.div>
            ) : null}
          </AnimatePresence>
          <div {...stylex.props(styles.rollbackActions)}>
            {rollbackNotice.detail ? (
              <ChipButton
                variant="ghost"
                size="sm"
                label={rollbackDetailsOpen ? 'Hide details' : 'View details'}
                xstyle={styles.inlineButton}
                onClick={() => actorRef.send({ type: 'TOGGLE_ROLLBACK_DETAILS' })}
              />
            ) : null}
            <ChipButton
              variant="ghost"
              size="sm"
              label="Dismiss rollback notice"
              isDisabled={isBusy || !onDismissRollback}
              xstyle={styles.inlineButton}
              onClick={() => {
                void runAction('dismissRollback', onDismissRollback, { keepMenuOpen: true })
              }}
            />
          </div>
        </div>
      ) : null}

      {status.lastError ? (
        <div {...stylex.props(styles.inlineError)} role="alert">
          {status.lastError}
        </div>
      ) : null}

      <AnimatePresence initial={false}>
        {feedback ? (
          <motion.div
            key={feedback.id}
            {...labelMotionProps(instant)}
            {...stylex.props(
              styles.feedbackRow,
              feedback.tone === 'success' && styles.feedbackSuccess,
              feedback.tone === 'warning' && styles.feedbackWarning,
              feedback.tone === 'error' && styles.feedbackError,
            )}
          >
            <span>
              {feedback.message}
              {feedback.detail ? ` — ${feedback.detail}` : ''}
            </span>
            <ChipButton
              variant="ghost"
              size="sm"
              isIconOnly
              label="Dismiss feedback"
              icon={<X size={11} aria-hidden="true" />}
              xstyle={styles.feedbackDismiss}
              onClick={() => actorRef.send({ type: 'DISMISS_FEEDBACK', id: feedback.id })}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )

  const transitionKey = `${changeKind}:${hasRollback ? 'rb' : 'ok'}:${isBusy ? phase : 'idle'}:${supervised ? 'sup' : 'dev'}`
  const spinnerIcon = (
    <span {...stylex.props(styles.spinner)} aria-hidden="true">
      <CircleNotch size={12} />
    </span>
  )
  const sharedMenuProps = {
    presentation: 'popover' as const,
    placement: variant === 'rail' ? ('end' as const) : ('below' as const),
    alignment: 'end' as const,
    menuWidth: 284,
    menuMaxHeight: variant === 'rail' ? 440 : undefined,
    isMenuOpen: menuOpen,
    onOpenChange: (open: boolean) => actorRef.send({ type: 'SET_MENU_OPEN', open }),
    header: menuHeader,
    items: menuItems,
  }

  if (variant === 'rail') {
    const railTooltip = railTooltipText({
      supervised,
      isPreviewClone,
      sha,
      phase,
      changeKind,
      changedCount,
      hasRollback,
      isBusy,
      busyText,
    })

    const railToneStyle =
      phase === 'error'
        ? styles.railButtonError
        : hasRollback || changeKind === 'main'
          ? styles.railButtonWarning
          : isActionable
            ? styles.railButtonAction
            : menuOpen
              ? styles.railButtonOpen
              : undefined

    const railBadgeToneStyle =
      phase === 'error'
        ? styles.railBadgeError
        : hasRollback || changeKind === 'main'
          ? styles.railBadgeWarning
          : isActionable
            ? undefined
            : supervised
              ? styles.railBadgeSupervised
              : undefined

    const railIcon = isBusy ? (
      <span {...stylex.props(styles.spinner)} aria-hidden="true">
        <CircleNotch size={18} />
      </span>
    ) : hasRollback || phase === 'error' ? (
      <Warning size={18} aria-hidden="true" />
    ) : changeKind === 'assets' ? (
      <Sparkle size={18} aria-hidden="true" />
    ) : changeKind === 'ui' ? (
      <ArrowsClockwise size={18} aria-hidden="true" />
    ) : changeKind === 'main' ? (
      <ArrowClockwise size={18} aria-hidden="true" />
    ) : (
      <GitFork size={18} aria-hidden="true" />
    )

    const showCountBadge = changedCount > 0 && !isBusy

    return (
      <div {...stylex.props(baseStyles.noDrag, styles.root)}>
        <DropdownMenu
          {...sharedMenuProps}
          renderTrigger={(triggerProps) => (
            <WarmTooltip content={railTooltip} placement="right">
              <IconButton
                {...triggerProps}
                label={railTooltip}
                title={railTooltip}
                aria-busy={isBusy || undefined}
                className={menuOpen ? 'is-active' : ''}
                xstyle={[railStyles.button, railToneStyle]}
              >
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={transitionKey}
                    {...stylex.props(styles.railIconWrap)}
                    {...labelMotionProps(instant)}
                  >
                    {railIcon}
                  </motion.span>
                </AnimatePresence>
                {showCountBadge ? (
                  <span
                    {...stylex.props(styles.railBadgeCount, railBadgeToneStyle)}
                    aria-hidden="true"
                  >
                    {changedCount > 9 ? '9+' : changedCount}
                  </span>
                ) : (
                  <span
                    {...stylex.props(styles.railBadgeDot, railBadgeToneStyle)}
                    aria-hidden="true"
                  />
                )}
              </IconButton>
            </WarmTooltip>
          )}
        />
      </div>
    )
  }

  return (
    <div {...stylex.props(baseStyles.noDrag, styles.root)}>
      <motion.div
        layout={!instant}
        transition={instant ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT }}
        {...stylex.props(styles.pill, pillToneStyle)}
      >
        {primaryAction ? (
          <>
            <ChipButton
              variant="ghost"
              size="sm"
              label={primaryAction.label}
              title={primaryAction.title}
              isDisabled={primaryAction.disabled}
              aria-busy={isBusy || undefined}
              xstyle={[styles.pillButton, styles.pillButtonPrimary]}
              onClick={primaryAction.onPress}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={transitionKey} {...stylex.props(styles.pillLabelRow)} {...labelMotionProps(instant)}>
                  {isBusy ? spinnerIcon : primaryAction.icon}
                  <span>{primaryAction.label}</span>
                  {changedCount > 0 && !isBusy ? (
                    <span {...stylex.props(styles.changeCount)} aria-hidden="true">
                      {changedCount}
                    </span>
                  ) : null}
                </motion.span>
              </AnimatePresence>
            </ChipButton>
            <span {...stylex.props(styles.splitDivider)} aria-hidden="true" />
            <DropdownMenu
              {...sharedMenuProps}
              renderTrigger={(triggerProps) => (
                <ChipButton
                  {...triggerProps}
                  variant="ghost"
                  size="sm"
                  isIconOnly
                  label={hasRollback ? 'Harness status menu (rolled back)' : 'Harness status menu'}
                  title={hasRollback ? 'Harness status (rolled back)' : 'Harness status & actions'}
                  icon={
                    hasRollback ? (
                      <Warning size={11} aria-hidden="true" />
                    ) : (
                      <CaretDown size={11} aria-hidden="true" />
                    )
                  }
                  xstyle={[styles.pillButton, styles.pillButtonMenu]}
                />
              )}
            />
          </>
        ) : (
          <DropdownMenu
            {...sharedMenuProps}
            renderTrigger={(triggerProps) => (
              <ChipButton
                {...triggerProps}
                variant="ghost"
                size="sm"
                label={
                  isBusy
                    ? `Harness status: ${busyText}`
                    : hasRollback
                      ? 'Harness status: Rolled back'
                      : sha
                        ? `Harness status: Live ${sha}`
                        : 'Harness status: Live'
                }
                title={
                  hasRollback
                    ? 'Previous live build rolled back — open for details'
                    : supervised
                      ? 'Live harness active — open for reload and restart actions'
                      : 'Local checkout active — open for reload actions'
                }
                aria-busy={isBusy || undefined}
                xstyle={[styles.pillButton, styles.pillButtonSingle]}
              >
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span key={transitionKey} {...stylex.props(styles.pillLabelRow)} {...labelMotionProps(instant)}>
                    {isBusy ? (
                      <>
                        {spinnerIcon}
                        <span>{busyText}</span>
                      </>
                    ) : hasRollback ? (
                      <>
                        <Warning size={12} aria-hidden="true" />
                        <span>Rolled back</span>
                      </>
                    ) : (
                      <>
                        <span
                          {...stylex.props(
                            styles.statusDot,
                            supervised && styles.statusDotSupervised,
                            phase === 'error' && styles.statusDotError,
                          )}
                          aria-hidden="true"
                        />
                        <span>Live</span>
                        {sha ? <span {...stylex.props(styles.shortSha)}>{sha}</span> : null}
                      </>
                    )}
                    <CaretDown size={10} aria-hidden="true" />
                  </motion.span>
                </AnimatePresence>
              </ChipButton>
            )}
          />
        )}
      </motion.div>
    </div>
  )
})
