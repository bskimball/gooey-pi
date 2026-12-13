import { assign, fromPromise, setup } from 'xstate'

type Request = { type: 'LOAD'; requestKey: string; cwd: string; src: string }
const types: { events?: Request | { type: 'CLEAR' }; context?: { requestKey: string; dataUrl: string } } = {}

export const workspaceImageMachine = setup({
  types,
  actors: {
    read: fromPromise<string, Request>(async ({ input }) => {
      const image = await window.apex.app.readWorkspaceImage(input.cwd, input.src)
      if (!image || image.type !== 'image' || !/^image\/(png|jpeg|gif|webp)$/i.test(image.mimeType) || !image.data || !/^[a-z\d+/=\s]+$/i.test(image.data)) {
        throw new Error('Invalid workspace image')
      }
      return `data:${image.mimeType.toLowerCase()};base64,${image.data.replace(/\s/g, '')}`
    }),
  },
}).createMachine({
  id: 'workspaceImage',
  initial: 'idle',
  context: { requestKey: '', dataUrl: '' },
  on: {
    CLEAR: { target: '.idle', actions: assign({ requestKey: '', dataUrl: '' }) },
    LOAD: {
      target: '.loading',
      reenter: true,
      actions: assign({ requestKey: ({ event }) => event.requestKey, dataUrl: '' }),
    },
  },
  states: {
    idle: {},
    loading: {
      invoke: {
        src: 'read',
        input: ({ event }) => {
          if (event.type !== 'LOAD') throw new Error('Missing image request')
          return event
        },
        onDone: { target: 'ready', actions: assign({ dataUrl: ({ event }) => event.output }) },
        onError: 'error',
      },
    },
    ready: {},
    error: {},
  },
})
