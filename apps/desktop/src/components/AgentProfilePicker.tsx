import { useMemo } from 'react'
import * as stylex from '@stylexjs/stylex'
import { Badge } from '@astryxdesign/core/Badge'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { AnimatePresence, motion } from 'motion/react'
import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import type { AgentProfile, ApexApi, ApexModelDescriptor, ApexThinkingLevel, NativePermissionMode } from '@/types/api'
import { Robot } from './icons'
import { IconButton } from './ui'
import { arrivalMotionProps, useInstantMotion } from './ContentMotion'

const styles = stylex.create({
  badge: { maxWidth: 104, overflow: 'hidden', display: 'inline-flex', whiteSpace: 'nowrap' },
})
type Api = NonNullable<ApexApi['agentProfiles']>
const picker = setup({
  types: { input: {} as Api, context: {} as { api: Api, rows: AgentProfile[] } },
  actors: { list: fromPromise(({ input }: { input: Api }) => input.list()) },
}).createMachine({
  context: ({ input }) => ({ api: input, rows: [] }),
  initial: 'loading',
  states: {
    loading: {
      invoke: {
        src: 'list', input: ({ context }) => context.api,
        onDone: { target: 'ready', actions: assign({ rows: ({ event }) => event.output }) },
        onError: 'failed',
      },
    },
    ready: {},
    failed: {},
  },
})

export function withProfileGuidance(prompt: string, profile?: AgentProfile) {
  const guidance = profile?.systemPrompt?.trim()
  return guidance ? prompt + '\n\nSession guidance (' + profile?.name + '):\n' + guidance : prompt
}

interface Props {
  api: Api
  active?: AgentProfile
  models: ApexModelDescriptor[]
  model: string
  native: boolean
  fastAvailable: boolean
  disabled?: boolean
  onSelect(profile?: AgentProfile): void
  onManage?(): void
  onModelChange(model: string): void
  onEffortChange(level: ApexThinkingLevel): void
  onFastChange(enabled: boolean): void
  onChangePermissionMode(mode: NativePermissionMode, targetModel?: string): void
}

export function AgentProfilePicker(props: Props) {
  const [state] = useMachine(picker, { input: props.api })
  const instant = useInstantMotion()
  const { active, models, onManage, onSelect } = props
  const byKey = useMemo(() => new Map(models.map(model => [model.key, model])), [models])
  const items = state.context.rows.map(profile => {
    const target = byKey.get(profile.modelKey ?? props.model)
    const unavailable = Boolean(profile.modelKey && !target)
    return {
      id: 'profile-' + profile.id,
      label: profile.name + (unavailable ? ' (model unavailable)' : ''),
      description: [profile.modelKey, props.native && profile.permissionMode === 'full' ? 'Full access' : undefined].filter(Boolean).join(' · ') || profile.description,
      isDisabled: props.disabled || unavailable,
      onClick: () => {
        if (profile.modelKey) props.onModelChange(profile.modelKey)
        if (profile.thinking && target?.availableThinkingLevels.includes(profile.thinking)) props.onEffortChange(profile.thinking)
        if (profile.fast !== undefined && target?.fastModeSupported && props.fastAvailable) props.onFastChange(profile.fast)
        if (props.native && profile.permissionMode) props.onChangePermissionMode(profile.permissionMode, profile.modelKey)
        onSelect(profile)
      },
    }
  })
  if (!items.length && !active && !onManage) return null
  return <>
    <DropdownMenu presentation="popover" placement="above" alignment="start" items={[
      ...(state.matches('failed') ? [{ id: 'failed', label: 'Could not load profiles', isDisabled: true }] : []),
      ...items,
      ...(active ? [{ id: 'clear', label: 'Clear profile guidance', onClick: () => onSelect(undefined) }] : []),
      ...(onManage ? [{ id: 'manage', label: 'Manage profiles in Settings', onClick: onManage }] : []),
    ]} renderTrigger={trigger => (
      <IconButton {...trigger} label="Agent profiles"><Robot size={17} /></IconButton>
    )} />
    <AnimatePresence initial={false}>
      {active && <motion.span key={active.id} title={active.name} {...arrivalMotionProps(instant, true)}
        exit={instant ? undefined : { opacity: 0 }} {...stylex.props(styles.badge)}>
        <Badge variant="neutral" label={active.name} />
      </motion.span>}
    </AnimatePresence>
  </>
}
