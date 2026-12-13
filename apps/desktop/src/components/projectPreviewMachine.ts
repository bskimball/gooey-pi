import { assign, setup } from 'xstate'

type Controls = { collapsed: boolean; enlarged: boolean; revision: number }
type ControlEvent = { type: 'START' } | { type: 'STOP' } | { type: 'COLLAPSE' } | { type: 'ENLARGE' } | { type: 'RELOAD' }

export const projectPreviewMachine = setup<Controls, ControlEvent>({}).createMachine({
  id: 'projectPreview',
  context: { collapsed: false, enlarged: false, revision: 0 },
  initial: 'stopped',
  states: {
    stopped: { on: { START: { target: 'running', actions: assign({ collapsed: false }) } } },
    running: {
      on: {
        STOP: 'stopped',
        COLLAPSE: { actions: assign({ collapsed: ({ context }) => !context.collapsed }) },
        ENLARGE: { actions: assign({ enlarged: ({ context }) => !context.enlarged }) },
        RELOAD: { actions: assign({ revision: ({ context }) => context.revision + 1 }) },
      },
    },
  },
})

export const previewGuestMachine = setup<{}, { type: 'READY' } | { type: 'FAILED' }>({}).createMachine({
  id: 'previewGuest',
  initial: 'loading',
  on: { READY: '.ready', FAILED: '.failed' },
  states: { loading: {}, ready: {}, failed: {} },
})
