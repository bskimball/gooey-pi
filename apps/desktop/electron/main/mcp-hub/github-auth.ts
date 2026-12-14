import { BrowserWindow, dialog, shell, type MessageBoxOptions } from 'electron'
import * as S from 'effect/Schema'
import { assign, createActor, fromPromise, setup, toPromise } from 'xstate'

const verificationUrl = 'https://github.com/login/device'
const maxSeconds = 900
const seconds = S.Int.check(S.isGreaterThan(0))
const deviceSchema = S.Struct({
  device_code: S.NonEmptyString,
  user_code: S.String.check(S.isPattern(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/)),
  expires_in: seconds,
  interval: S.optional(seconds),
})
const tokenSchema = S.Union([S.Struct({ error: S.NonEmptyString, interval: S.optional(seconds) }), S.Struct({ access_token: S.String.check(S.isPattern(/^[A-Za-z0-9_-]+$/)) })])

async function post<T extends S.ConstraintDecoder<unknown>>(path: 'device/code' | 'oauth/access_token', fields: Record<string, string>, schema: T, signal?: AbortSignal): Promise<T['Type']> {
  const timeout = AbortSignal.timeout(30_000)
  try {
    const response = await fetch(`https://github.com/login/${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      body: new URLSearchParams(fields),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (response.ok) {
      const decoded = S.decodeUnknownOption(schema)(await response.json())
      if (decoded._tag === 'Some') return decoded.value
    }
  } catch {
    // Network and decoding errors can include the request or response body.
    if (timeout.aborted) throw new Error('GitHub sign-in request timed out. Try again.')
  }
  throw new Error('GitHub sign-in failed. Check your connection and that the GitHub OAuth app has device flow enabled.')
}

export async function githubSignIn(allowWrites: boolean): Promise<string> {
  const clientId = process.env.APEX_GITHUB_CLIENT_ID?.trim()
  if (!clientId) throw new Error('Set APEX_GITHUB_CLIENT_ID to the client ID of a GitHub OAuth app with device flow enabled and restart Apex, or use a personal access token (PAT).')

  const owner = BrowserWindow.getFocusedWindow()
  if (!owner && process.platform === 'darwin') throw new Error('Focus the Apex window and try GitHub sign-in again.')
  const device = await post('device/code', { client_id: clientId, scope: allowWrites ? 'repo' : '' }, deviceSchema)
  const scopeNotice = allowWrites
    ? 'The repo scope grants read and write access to public and private repositories you can access.'
    : 'Apex requests no scopes for public data. GitHub may retain earlier grants. For read-only access to private repositories, use a fine-grained personal access token.'

  const flow = setup({
    types: {} as { context: { interval: number; result: string | Error }; output: string | Error },
    actors: {
      showCode: fromPromise(({ signal }) => {
        const options: MessageBoxOptions = {
          title: 'Sign in to GitHub',
          message: `Enter ${device.user_code} at ${verificationUrl}`,
          detail: `${scopeNotice}\n\nKeep this dialog open while you authorize Apex in your browser.`,
          buttons: ['Cancel'],
          cancelId: 0,
          signal,
        }
        return owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options)
      }),
      openBrowser: fromPromise(() => shell.openExternal(verificationUrl)),
      poll: fromPromise<typeof tokenSchema.Type>(({ signal }) =>
        post(
          'oauth/access_token',
          {
            client_id: clientId,
            device_code: device.device_code,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          },
          tokenSchema,
          signal,
        ),
      ),
    },
    delays: {
      expiry: Math.min(device.expires_in, maxSeconds) * 1000,
      interval: ({ context }) => Math.min(context.interval, maxSeconds) * 1000,
    },
  }).createMachine({
    context: { interval: device.interval ?? 5, result: new Error('GitHub sign-in failed.') },
    initial: 'authorizing',
    states: {
      authorizing: {
        invoke: [
          {
            src: 'showCode',
            onDone: { target: 'done', actions: assign({ result: () => new Error('GitHub sign-in cancelled.') }) },
            onError: 'done',
          },
          { src: 'openBrowser', onError: { target: 'done', actions: assign({ result: () => new Error('Could not open GitHub in your browser.') }) } },
        ],
        after: { expiry: 'expired' },
        initial: 'waiting',
        states: {
          waiting: { after: { interval: 'polling' } },
          polling: {
            invoke: {
              src: 'poll',
              onError: { target: '#done', actions: assign({ result: ({ event }) => (event.error instanceof Error ? event.error : new Error('GitHub sign-in failed.')) }) },
              onDone: [
                { guard: ({ event }) => 'error' in event.output && event.output.error === 'authorization_pending', target: 'waiting' },
                {
                  guard: ({ event }) => 'error' in event.output && event.output.error === 'slow_down',
                  target: 'waiting',
                  actions: assign({ interval: ({ context, event }) => Math.max(context.interval + 5, 'interval' in event.output ? (event.output.interval ?? 0) : 0) }),
                },
                { guard: ({ event }) => 'error' in event.output && event.output.error === 'expired_token', target: '#expired' },
                {
                  target: '#done',
                  actions: assign({
                    result: ({ event }) => {
                      if ('access_token' in event.output) return event.output.access_token
                      return new Error(event.output.error === 'access_denied' ? 'GitHub sign-in denied.' : 'GitHub sign-in failed.')
                    },
                  }),
                },
              ],
            },
          },
        },
      },
      expired: { id: 'expired', type: 'final', entry: assign({ result: () => new Error('GitHub sign-in expired. Try again.') }) },
      done: { id: 'done', type: 'final' },
    },
    output: ({ context }) => context.result,
  })
  const result = await toPromise(createActor(flow).start())
  if (result instanceof Error) throw result
  return result
}
