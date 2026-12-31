import { assign, fromPromise, setup } from 'xstate'

export type WorkspaceMediaKind = 'image' | 'video'

type Request = {
  type: 'LOAD'
  requestKey: string
  cwd: string
  src: string
  mediaKind?: WorkspaceMediaKind
}

interface ResolvedMedia {
  dataUrl: string
  mediaKind: WorkspaceMediaKind
  mimeType: string
}

interface Context {
  requestKey: string
  dataUrl: string
  mediaKind: WorkspaceMediaKind
  mimeType: string
}

const types: { events?: Request | { type: 'CLEAR' }; context?: Context } = {}

export const workspaceImageMachine = setup({
  types,
  actors: {
    read: fromPromise<ResolvedMedia, Request>(async ({ input }) => {
      const kind = input.mediaKind ?? 'image'
      if (kind === 'video') {
        const resolveMedia = window.apex?.workspace?.resolveMedia
        if (!resolveMedia) throw new Error('Workspace media streaming is unavailable')
        const media = await resolveMedia(input.cwd, input.src)
        if (
          !media ||
          media.type !== 'video' ||
          typeof media.url !== 'string' ||
          !media.url.startsWith('apex-media://asset/') ||
          !/^video\/(mp4|webm|quicktime)$/i.test(media.mimeType)
        ) {
          throw new Error('Invalid workspace video')
        }
        return {
          dataUrl: media.url,
          mediaKind: 'video',
          mimeType: media.mimeType.toLowerCase(),
        }
      }
      const image = await window.apex.app.readWorkspaceImage(input.cwd, input.src)
      if (
        !image ||
        image.type !== 'image' ||
        !/^image\/(png|jpeg|gif|webp)$/i.test(image.mimeType) ||
        !image.data ||
        !/^[a-z\d+/=\s]+$/i.test(image.data)
      ) {
        throw new Error('Invalid workspace image')
      }
      const mimeType = image.mimeType.toLowerCase()
      return {
        dataUrl: `data:${mimeType};base64,${image.data.replace(/\s/g, '')}`,
        mediaKind: 'image',
        mimeType,
      }
    }),
  },
}).createMachine({
  id: 'workspaceImage',
  initial: 'idle',
  context: { requestKey: '', dataUrl: '', mediaKind: 'image', mimeType: '' },
  on: {
    CLEAR: {
      target: '.idle',
      actions: assign({ requestKey: '', dataUrl: '', mediaKind: 'image', mimeType: '' }),
    },
    LOAD: {
      target: '.loading',
      reenter: true,
      actions: assign({
        requestKey: ({ event }) => event.requestKey,
        dataUrl: '',
        mediaKind: ({ event }) => event.mediaKind ?? 'image',
        mimeType: '',
      }),
    },
  },
  states: {
    idle: {},
    loading: {
      invoke: {
        src: 'read',
        input: ({ event }) => {
          if (event.type !== 'LOAD') throw new Error('Missing media request')
          return event
        },
        onDone: {
          target: 'ready',
          actions: assign({
            dataUrl: ({ event }) => event.output.dataUrl,
            mediaKind: ({ event }) => event.output.mediaKind,
            mimeType: ({ event }) => event.output.mimeType,
          }),
        },
        onError: 'error',
      },
    },
    ready: {},
    error: {},
  },
})
