import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import {
  DropdownMenu,
  type DropdownMenuItemData,
  type DropdownMenuOption,
} from '@astryxdesign/core/DropdownMenu'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import {
  BUILT_IN_RIGHT_DOCK_PRESETS,
  type RightDockLayoutPreset,
  type SavedRightDockLayout,
} from 'apex-core/right-dock-layout'
import { styles } from 'apex-ui/styles/right-dock.stylex'
import { AnimatePresence } from 'motion/react'
import { useMemo, useRef } from 'react'
import { assign, fromPromise, setup } from 'xstate'
import {
  ArrowCounterClockwise,
  Check,
  Columns,
  Equals,
  FloppyDisk,
  Layout,
  Rows,
  Star,
  Trash,
} from '../icons'
import { ApexButton, IconButton, Modal } from '../ui'
import {
  SPLIT_X_MAX_REASON,
  SPLIT_X_NARROW_REASON,
  SPLIT_Y_MAX_REASON,
} from './rightDockDragMachine'

export interface RightDockSavedLayoutSummary {
  readonly id: string
  readonly name: string
  readonly isDefault?: boolean
}

export interface RightDockLayoutMenuProps {
  presets?: readonly RightDockLayoutPreset[]
  activeLayoutId?: string | null
  savedLayouts: readonly (SavedRightDockLayout | RightDockSavedLayoutSummary)[]
  defaultLayoutId?: string | null
  canSplitX?: boolean
  canFitTwoColumns?: boolean
  canSplitY?: boolean
  canEqualize?: boolean
  onSplitRight(): void
  onSplitDown(): void
  onEqualizePanes(): void
  onApplyPreset(presetId: string): void
  onApplySavedLayout(layoutId: string): void
  onSaveCurrentLayout(input: { name: string; setAsDefault: boolean }): void | Promise<void>
  onSetDefaultLayout?(layoutId: string): void | Promise<void>
  onDeleteSavedLayout?(layoutId: string): void | Promise<void>
  onResetDefaultLayout(): void
}

interface SaveLayoutContext {
  name: string
  setAsDefault: boolean
  error: string | null
}

type SaveLayoutEvent =
  | { type: 'OPEN' }
  | { type: 'SET_NAME'; name: string }
  | { type: 'SET_DEFAULT'; setAsDefault: boolean }
  | { type: 'SUBMIT' }
  | { type: 'CLOSE' }

function createSaveRightDockLayoutMachine(
  persistRef: { current: RightDockLayoutMenuProps['onSaveCurrentLayout'] },
) {
  return setup({
    types: {
      context: {} as SaveLayoutContext,
      events: {} as SaveLayoutEvent,
    },
    actors: {
      persist: fromPromise(
        async ({ input }: { input: { name: string; setAsDefault: boolean } }) => {
          await persistRef.current(input)
        },
      ),
    },
  }).createMachine({
    id: 'saveRightDockLayout',
    initial: 'closed',
    context: {
      name: '',
      setAsDefault: false,
      error: null,
    },
    states: {
      closed: {
        entry: assign({ name: '', setAsDefault: false, error: null }),
        on: {
          OPEN: 'editing',
        },
      },
      editing: {
        on: {
          SET_NAME: {
            actions: assign(({ event }) => ({ name: event.name, error: null })),
          },
          SET_DEFAULT: {
            actions: assign(({ event }) => ({ setAsDefault: event.setAsDefault })),
          },
          SUBMIT: {
            target: 'saving',
            guard: ({ context }) => context.name.trim().length > 0,
            actions: assign({ error: null }),
          },
          CLOSE: 'closed',
        },
      },
      saving: {
        invoke: {
          src: 'persist',
          input: ({ context }) => ({
            name: context.name.trim(),
            setAsDefault: context.setAsDefault,
          }),
          onDone: 'closed',
          onError: {
            target: 'editing',
            actions: assign(({ event }) => ({
              error:
                event.error instanceof Error && event.error.message
                  ? event.error.message
                  : 'Could not save layout. Try again.',
            })),
          },
        },
      },
    },
  })
}

export function RightDockLayoutMenu({
  presets = BUILT_IN_RIGHT_DOCK_PRESETS,
  activeLayoutId = null,
  savedLayouts,
  defaultLayoutId = null,
  canSplitX = true,
  canFitTwoColumns = true,
  canSplitY = true,
  canEqualize = true,
  onSplitRight,
  onSplitDown,
  onEqualizePanes,
  onApplyPreset,
  onApplySavedLayout,
  onSaveCurrentLayout,
  onSetDefaultLayout,
  onDeleteSavedLayout,
  onResetDefaultLayout,
}: RightDockLayoutMenuProps) {
  const persistRef = useRef(onSaveCurrentLayout)
  persistRef.current = onSaveCurrentLayout

  const machine = useMemo(() => createSaveRightDockLayoutMachine(persistRef), [])
  const [state, send] = useMachine(machine)

  const modalOpen = !state.matches('closed')
  const saving = state.matches('saving')
  const trimmedName = state.context.name.trim()
  const existingMatch = savedLayouts.find(
    (layout) => layout.name.trim().toLowerCase() === trimmedName.toLowerCase(),
  )

  const splitXDisabledReason = !canFitTwoColumns ? SPLIT_X_NARROW_REASON : SPLIT_X_MAX_REASON

  const menuItems = useMemo<DropdownMenuOption[]>(() => {
    const quickItems: DropdownMenuItemData[] = [
      {
        id: 'split-right',
        label: 'Split Right',
        description: !canSplitX ? splitXDisabledReason : undefined,
        icon: <Columns size={14} aria-hidden="true" />,
        isDisabled: !canSplitX,
        onClick: onSplitRight,
      },
      {
        id: 'split-down',
        label: 'Split Down',
        description: !canSplitY ? SPLIT_Y_MAX_REASON : undefined,
        icon: <Rows size={14} aria-hidden="true" />,
        isDisabled: !canSplitY,
        onClick: onSplitDown,
      },
      {
        id: 'equalize',
        label: 'Equalize Panes',
        icon: <Equals size={14} aria-hidden="true" />,
        isDisabled: !canEqualize,
        onClick: onEqualizePanes,
      },
    ]

    const items: DropdownMenuOption[] = [
      {
        type: 'section',
        id: 'quick-actions',
        title: 'Dock Panes',
        items: quickItems,
      },
      { type: 'divider' },
      {
        type: 'section',
        id: 'presets',
        title: 'Presets',
        items: presets.map((preset) => ({
          id: `preset:${preset.id}`,
          label: preset.name,
          description: preset.description,
          endContent:
            activeLayoutId === preset.id ? (
              <Check size={14} {...stylex.props(styles.layoutMenuCheck)} aria-label="Active" />
            ) : undefined,
          onClick: () => onApplyPreset(preset.id),
        })),
      },
    ]

    if (savedLayouts.length > 0) {
      const savedRows: DropdownMenuItemData[] = savedLayouts.map((layout) => {
        const isDefault = Boolean(
          layout.isDefault || (defaultLayoutId && layout.id === defaultLayoutId),
        )
        const isActive = activeLayoutId === layout.id
        return {
          id: `saved:${layout.id}`,
          label: layout.name,
          icon: isDefault ? <Star size={14} weight="fill" aria-hidden="true" /> : undefined,
          endContent:
            isDefault || isActive ? (
              <span {...stylex.props(styles.menuEndContent)}>
                {isDefault ? (
                  <span {...stylex.props(styles.layoutMenuBadge)}>Default</span>
                ) : null}
                {isActive ? (
                  <Check size={14} {...stylex.props(styles.layoutMenuCheck)} aria-label="Active" />
                ) : null}
              </span>
            ) : undefined,
          onClick: () => onApplySavedLayout(layout.id),
        }
      })

      if (onSetDefaultLayout || onDeleteSavedLayout) {
        savedRows.push({
          id: 'manage-saved-layouts',
          label: 'Manage Saved Layouts',
          items: savedLayouts.map((layout) => {
            const isDefault = Boolean(
              layout.isDefault || (defaultLayoutId && layout.id === defaultLayoutId),
            )
            const subItems: DropdownMenuOption[] = [
              {
                id: `apply:${layout.id}`,
                label: 'Apply Layout',
                icon: <Layout size={14} aria-hidden="true" />,
                onClick: () => onApplySavedLayout(layout.id),
              },
            ]
            if (onSetDefaultLayout) {
              subItems.push({
                id: `set-default:${layout.id}`,
                label: isDefault ? 'Default Layout' : 'Set as Default',
                icon: <Star size={14} weight={isDefault ? 'fill' : 'regular'} aria-hidden="true" />,
                isDisabled: isDefault,
                onClick: () => {
                  void onSetDefaultLayout(layout.id)
                },
              })
            }
            if (onDeleteSavedLayout) {
              subItems.push({ type: 'divider' })
              subItems.push({
                id: `delete:${layout.id}`,
                label: 'Delete Layout',
                icon: <Trash size={14} aria-hidden="true" />,
                variant: 'destructive',
                onClick: () => {
                  void onDeleteSavedLayout(layout.id)
                },
              })
            }
            return {
              id: `manage:${layout.id}`,
              label: layout.name,
              endContent: isDefault ? (
                <span {...stylex.props(styles.layoutMenuBadge)}>Default</span>
              ) : undefined,
              items: subItems,
            }
          }),
        })
      }

      items.push({ type: 'divider' })
      items.push({
        type: 'section',
        id: 'saved-layouts',
        title: 'Saved Layouts',
        items: savedRows,
      })
    }

    items.push({ type: 'divider' })
    items.push(
      {
        id: 'save-current-layout',
        label: 'Save Current Layout…',
        icon: <FloppyDisk size={14} aria-hidden="true" />,
        onClick: () => send({ type: 'OPEN' }),
      },
      {
        id: 'reset-default-layout',
        label: 'Reset to Default Layout',
        icon: <ArrowCounterClockwise size={14} aria-hidden="true" />,
        onClick: onResetDefaultLayout,
      },
    )

    return items
  }, [
    activeLayoutId,
    canEqualize,
    canSplitX,
    canSplitY,
    defaultLayoutId,
    onApplyPreset,
    onApplySavedLayout,
    onDeleteSavedLayout,
    onEqualizePanes,
    onResetDefaultLayout,
    onSetDefaultLayout,
    onSplitDown,
    onSplitRight,
    presets,
    savedLayouts,
    send,
    splitXDisabledReason,
  ])

  const closeModal = () => {
    if (!saving) send({ type: 'CLOSE' })
  }

  return (
    <>
      <DropdownMenu
        presentation="popover"
        placement="below"
        alignment="end"
        menuWidth={264}
        menuMaxHeight={460}
        renderTrigger={(triggerProps) => (
          <IconButton
            {...triggerProps}
            label="Dock layout"
            size="small"
            xstyle={[
              styles.layoutMenuTrigger,
              triggerProps['aria-expanded'] && styles.layoutMenuTriggerOpen,
            ]}
          >
            <Layout size={15} />
          </IconButton>
        )}
        items={menuItems}
      />

      <AnimatePresence initial={false}>
        {modalOpen ? (
          <Modal
            key="save-right-dock-layout"
            title="Save Dock Layout"
            onClose={closeModal}
            footer={
              <div {...stylex.props(styles.layoutModalActions)}>
                <ApexButton disabled={saving} onClick={closeModal}>
                  Cancel
                </ApexButton>
                <ApexButton
                  variant="primary"
                  disabled={saving || trimmedName.length === 0}
                  onClick={() => send({ type: 'SUBMIT' })}
                >
                  {saving ? 'Saving…' : existingMatch ? 'Update Layout' : 'Save Layout'}
                </ApexButton>
              </div>
            }
          >
            <div {...stylex.props(styles.layoutModalForm)}>
              <TextInput
                label="Layout name"
                placeholder="e.g. Browser & Terminal"
                hasAutoFocus
                width="100%"
                value={state.context.name}
                isDisabled={saving}
                onChange={(name) => send({ type: 'SET_NAME', name })}
                onEnter={() => send({ type: 'SUBMIT' })}
              />
              {existingMatch ? (
                <p {...stylex.props(styles.layoutModalHint)}>
                  A saved layout named &ldquo;{existingMatch.name}&rdquo; already exists and will be
                  updated.
                </p>
              ) : null}
              <CheckboxInput
                label="Use as default for new sessions"
                size="sm"
                value={state.context.setAsDefault}
                isDisabled={saving}
                onChange={(setAsDefault) => send({ type: 'SET_DEFAULT', setAsDefault })}
              />
              {state.context.error ? (
                <p role="alert" {...stylex.props(styles.layoutModalError)}>
                  {state.context.error}
                </p>
              ) : null}
            </div>
          </Modal>
        ) : null}
      </AnimatePresence>
    </>
  )
}
