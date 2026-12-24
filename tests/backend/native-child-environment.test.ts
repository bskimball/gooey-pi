import { expect, it } from 'vitest'
import { withLoopbackNoProxy } from '../../apps/desktop/electron/main/native-harnesses/child-environment'

it('merges Windows proxy exclusions into one key without changing the parent environment', () => {
  const env = Object.freeze({
    Path: 'bin', HTTP_PROXY: 'http://proxy',
    No_Proxy: ' .Example.org, , LOCALHOST ',
    NO_PROXY: '.example.ORG, internal:8080',
    no_proxy: '127.0.0.1, INTERNAL:8080, 10.0.0.0/8',
  })
  expect(withLoopbackNoProxy(env, 'win32')).toEqual({
    Path: 'bin', HTTP_PROXY: 'http://proxy',
    NO_PROXY: '.Example.org,localhost,internal:8080,127.0.0.1,10.0.0.0/8',
  })
})

it('synchronizes both Unix spellings and remains stable when applied twice', () => {
  const child = withLoopbackNoProxy({ no_proxy: 'example.org,', No_Proxy: 'EXAMPLE.org, .internal' }, 'linux')
  const hosts = 'example.org,.internal,127.0.0.1,localhost'
  expect(child).toEqual({ NO_PROXY: hosts, no_proxy: hosts })
  expect(withLoopbackNoProxy(child, 'linux')).toEqual(child)
})

it('adds loopback exclusions when none were inherited', () => {
  expect(withLoopbackNoProxy({}, 'win32')).toEqual({ NO_PROXY: '127.0.0.1,localhost' })
})
