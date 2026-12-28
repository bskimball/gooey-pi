// @vitest-environment jsdom

import * as stylex from '@stylexjs/stylex'
import { shimmer } from 'apex-ui/styles/motion.stylex'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { styles } from '../../apps/desktop/src/components/composer.stylex'
import * as contentMotion from '../../apps/desktop/src/components/ContentMotion'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('composer busy highlight', () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  function render(busy: boolean, admitting: boolean) {
    act(() => root.render(<Composer
      busy={busy} admitting={admitting} loading={false} disabled={false}
      model="auto" effort="medium" modelsByProvider={new Map()} providers={[]} reasoningLevels={['medium']}
      fast={false} fastSupported={false} fastAvailable={false} imageInputSupported messageEnterAction="queue" skills={[]}
      onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()} onSend={vi.fn()} onStop={vi.fn()}
    />))
    return container.querySelector<HTMLElement>('.composer > span[aria-hidden="true"]')
  }

  it('keeps the activity sweep running through admission and fades out on idle', async () => {
    vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    expect(render(false, false)).toBeNull()
    const edge = render(false, true)
    expect(edge?.style.opacity).toBe('0')
    const glint = edge?.firstElementChild
    expect(glint?.className).toBe(stylex.props(shimmer.text, styles.busyGlint).className)
    expect(render(true, false)?.firstElementChild).toBe(glint)
    await vi.waitFor(() => expect(edge?.style.opacity).toBe('1'))
    expect(render(false, false)).toBe(edge)
    await act(async () => {
      await vi.waitFor(() => expect(edge?.style.opacity).toBe('0'))
    })
    expect(edge?.isConnected).toBe(false)
  })

  it('shows only the steady edge and removes it immediately with reduced motion', () => {
    vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(true)
    const edge = render(true, false)
    expect(edge?.className).toBe(stylex.props(styles.busyEdge).className)
    expect(edge?.childElementCount).toBe(0)
    expect(render(false, false)).toBeNull()
  })
})
