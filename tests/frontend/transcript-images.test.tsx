// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownText } from '../../apps/desktop/src/components/MarkdownText'
import { WorkspaceImageContext } from '../../apps/desktop/src/components/WorkspaceImage'
import { ImageCarousel } from '../../apps/desktop/src/components/transcript/ImageCarousel'
import { TranscriptImage, TranscriptVideo } from '../../apps/desktop/src/components/transcript/TranscriptImage'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const source = 'data:image/png;base64,iVBORw0KGgo='
const sourceTwo = 'data:image/png;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const videoUrl = 'apex-media://asset/valid_token_1234567890abcdef'

let container: HTMLDivElement
let root: Root

function flushPromises(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0)
  })
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture',
  init: { pointerId?: number; clientX?: number; clientY?: number; pointerType?: string; button?: number } = {},
) {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  })
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1, configurable: true })
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'touch', configurable: true })
  target.dispatchEvent(event)
}

function dispatchTouch(
  target: Element,
  type: 'touchstart' | 'touchmove' | 'touchend',
  clientX: number,
  clientY = 100,
) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const point = { clientX, clientY }
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [point], configurable: true })
  Object.defineProperty(event, 'changedTouches', { value: [point], configurable: true })
  target.dispatchEvent(event)
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0)
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  container = document.createElement('div')
  container.className = 'app-shell'
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  delete (window as unknown as { apex?: unknown }).apex
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function openLightbox(): HTMLElement {
  const preview = container.querySelector('[aria-label="Expand image"]') as HTMLButtonElement
  preview.focus()
  act(() => preview.click())
  return document.querySelector('[role="dialog"]') as HTMLElement
}

describe('transcript image lightbox', () => {
  beforeEach(() => {
    act(() => root.render(<TranscriptImage source={source} alt="User attachment" />))
  })

  it('opens the original image in an accessible modal and keeps clicks on the image open', () => {
    const dialog = openLightbox()
    const expanded = dialog.querySelector('.image-lightbox__image') as HTMLImageElement

    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.textContent).toContain('Expanded image')
    expect(expanded.src).toBe(source)
    expect(container.getAttribute('aria-hidden')).toBe('true')
    expect(container.inert).toBe(true)

    act(() => expanded.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(document.querySelector('[role="dialog"]')).toBe(dialog)
  })

  it('closes on Escape or a click outside the image and restores thumbnail focus', () => {
    const preview = container.querySelector('[aria-label="Expand image"]') as HTMLButtonElement
    let dialog = openLightbox()
    const close = dialog.querySelector('[aria-label="Close expanded image"]') as HTMLButtonElement

    act(() => close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(preview)
    expect(container.hasAttribute('aria-hidden')).toBe(false)

    dialog = openLightbox()
    const backdrop = dialog.parentElement as HTMLElement
    act(() => backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(preview)
  })

  it('supports zoom controls (50%-300%, Fit, 100%), wheel zoom, double-click zoom, and drag-to-pan', () => {
    const dialog = openLightbox()
    const viewport = dialog.querySelector('.image-lightbox__viewport') as HTMLElement
    const readout = dialog.querySelector('.image-lightbox__zoom-readout') as HTMLElement
    const zoomIn = dialog.querySelector('[aria-label="Zoom in"]') as HTMLButtonElement
    const zoomOut = dialog.querySelector('[aria-label="Zoom out"]') as HTMLButtonElement
    const actualBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === '100%')!
    const fitBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Fit')!

    expect(readout.textContent).toBe('Fit')
    expect(viewport.dataset.zoom).toBe('fit')

    // Step zoom in and out
    act(() => zoomIn.click())
    expect(readout.textContent).toBe('125%')
    act(() => zoomIn.click())
    expect(readout.textContent).toBe('150%')

    // Pan while zoomed > 100%
    act(() => {
      dispatchPointer(viewport, 'pointerdown', { pointerId: 3, clientX: 100, clientY: 100, pointerType: 'mouse' })
      dispatchPointer(viewport, 'pointermove', { pointerId: 3, clientX: 145, clientY: 130, pointerType: 'mouse' })
      dispatchPointer(viewport, 'pointerup', { pointerId: 3, clientX: 145, clientY: 130, pointerType: 'mouse' })
    })
    expect(viewport.dataset.panX).toBe('45')
    expect(viewport.dataset.panY).toBe('30')
    const img = dialog.querySelector('.image-lightbox__image') as HTMLImageElement
    expect(img.style.transform).toContain('translate3d(45px, 30px, 0) scale(1.5)')

    // 100% resets pan
    act(() => actualBtn.click())
    expect(readout.textContent).toBe('100%')
    expect(viewport.dataset.panX).toBe('0')
    expect(viewport.dataset.panY).toBe('0')

    // Zoom out down to 50% floor
    act(() => zoomOut.click())
    expect(readout.textContent).toBe('75%')
    act(() => zoomOut.click())
    expect(readout.textContent).toBe('50%')
    expect(zoomOut.disabled).toBe(true)

    // Double-click jumps to 200%, second double-click returns to Fit
    act(() => viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(readout.textContent).toBe('200%')
    act(() => viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(readout.textContent).toBe('Fit')

    // Wheel zoom in up to 300% cap
    for (let i = 0; i < 10; i += 1) {
      act(() => viewport.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true })))
    }
    expect(readout.textContent).toBe('300%')
    expect(zoomIn.disabled).toBe(true)

    // Fit restores Fit state
    act(() => fitBtn.click())
    expect(readout.textContent).toBe('Fit')
  })

  it('renders 100% actual size at intrinsic naturalWidth x naturalHeight distinct from Fit', () => {
    const dialog = openLightbox()
    const viewport = dialog.querySelector('.image-lightbox__viewport') as HTMLElement
    const img = dialog.querySelector('.image-lightbox__image') as HTMLImageElement
    const actualBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === '100%')!
    const fitBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Fit')!

    Object.defineProperty(img, 'naturalWidth', { value: 2400, configurable: true })
    Object.defineProperty(img, 'naturalHeight', { value: 1600, configurable: true })
    act(() => {
      img.dispatchEvent(new Event('load'))
    })

    // Fit constrains image to viewport bounds without fixed pixel dimensions
    const fitClassName = img.className
    expect(viewport.dataset.zoom).toBe('fit')
    expect(viewport.dataset.sizeMode).toBe('fit')
    expect(img.style.width).toBe('')
    expect(img.style.height).toBe('')

    // 100% switches to un-clamped actual intrinsic pixel dimensions
    act(() => actualBtn.click())
    expect(viewport.dataset.zoom).toBe('1')
    expect(viewport.dataset.sizeMode).toBe('actual')
    expect(img.style.width).toBe('2400px')
    expect(img.style.height).toBe('1600px')
    expect(img.className).not.toBe(fitClassName)

    // Returning to Fit clears explicit pixel sizing and restores Fit styling
    act(() => fitBtn.click())
    expect(viewport.dataset.zoom).toBe('fit')
    expect(viewport.dataset.sizeMode).toBe('fit')
    expect(img.style.width).toBe('')
    expect(img.style.height).toBe('')
    expect(img.className).toBe(fitClassName)
  })
})

describe('inline workspace video and mixed-media carousel', () => {
  it('resolves local .mp4/.webm/.mov markdown media via workspace.resolveMedia and renders native inline video', async () => {
    const resolveMedia = vi.fn().mockResolvedValue({
      type: 'video',
      url: videoUrl,
      mimeType: 'video/mp4',
      size: 4096,
    })
    ;(window as unknown as { apex: unknown }).apex = {
      workspace: { resolveMedia },
    }

    act(() => {
      root.render(
        <WorkspaceImageContext.Provider value="/repo/demo">
          <MarkdownText text="![Feature walkthrough](recordings/demo.mp4?v=1)" />
        </WorkspaceImageContext.Provider>,
      )
    })
    await act(async () => {
      await flushPromises()
    })

    expect(resolveMedia).toHaveBeenCalledWith('/repo/demo', 'recordings/demo.mp4?v=1')
    const video = container.querySelector('video.video-part') as HTMLVideoElement
    expect(video).not.toBeNull()
    expect(video.getAttribute('src')).toBe(videoUrl)
    expect(video.controls).toBe(true)
    expect(video.playsInline).toBe(true)
    expect(video.preload).toBe('metadata')
    expect(video.getAttribute('aria-label')).toBe('Feature walkthrough')

    // Expanding video pauses inline playback and opens video in lightbox
    const pauseSpy = vi.fn()
    video.pause = pauseSpy
    const expandBtn = container.querySelector('[aria-label="Expand video"]') as HTMLButtonElement
    act(() => expandBtn.click())
    expect(pauseSpy).toHaveBeenCalledTimes(1)

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    const expandedVideo = dialog.querySelector('video.image-lightbox__video') as HTMLVideoElement
    expect(expandedVideo).not.toBeNull()
    expect(expandedVideo.getAttribute('src')).toBe(videoUrl)
    const expandedPauseSpy = vi.fn()
    expandedVideo.pause = expandedPauseSpy

    // Closing lightbox pauses expanded video
    const closeBtn = dialog.querySelector('[aria-label="Close expanded image"]') as HTMLButtonElement
    act(() => closeBtn.click())
    expect(expandedPauseSpy).toHaveBeenCalled()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('groups mixed image + video markdown items into a carousel, pauses videos on slide switch, swipes in lightbox, and syncs inline scroll on close', async () => {
    const readWorkspaceImage = vi.fn().mockResolvedValue({
      type: 'image',
      mimeType: 'image/png',
      data: 'iVBORw0KGgo=',
    })
    const resolveMedia = vi.fn().mockResolvedValue({
      type: 'video',
      url: videoUrl,
      mimeType: 'video/webm',
      size: 2048,
    })
    ;(window as unknown as { apex: unknown }).apex = {
      app: { readWorkspaceImage },
      workspace: { resolveMedia },
    }

    act(() => {
      root.render(
        <WorkspaceImageContext.Provider value="/repo/demo">
          <MarkdownText text={'![First shot](shots/one.png)\n![Clip](clips/demo.webm)\n![Second shot](shots/two.png)'} />
        </WorkspaceImageContext.Provider>,
      )
    })
    await act(async () => {
      await flushPromises()
    })

    const carousel = container.querySelector('.chat-image-carousel') as HTMLElement
    expect(carousel).not.toBeNull()
    expect(carousel.querySelectorAll('[aria-roledescription="slide"]')).toHaveLength(3)
    expect(carousel.querySelectorAll('img.image-part')).toHaveLength(2)
    expect(carousel.querySelectorAll('video.video-part')).toHaveLength(1)

    const inlineVideo = carousel.querySelector('video.video-part') as HTMLVideoElement
    const inlinePauseSpy = vi.fn()
    inlineVideo.pause = inlinePauseSpy

    const track = carousel.querySelector('[aria-roledescription="slide"]')?.parentElement as HTMLElement
    Object.defineProperty(track, 'clientWidth', { value: 400, configurable: true })
    const scrollToSpy = vi.fn()
    track.scrollTo = scrollToSpy

    // Open lightbox on slide 0 (image)
    const firstPreview = carousel.querySelector('[aria-label="Expand image"]') as HTMLButtonElement
    act(() => firstPreview.click())

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.textContent).toContain('1 / 3')
    expect(inlinePauseSpy).toHaveBeenCalled()

    const stage = dialog.querySelector('.chat-image-carousel__expanded') as HTMLElement

    // Zoom in on slide 0 locks swipe so pointer drag pans instead of changing slide
    const zoomIn = dialog.querySelector('[aria-label="Zoom in"]') as HTMLButtonElement
    act(() => zoomIn.click())
    expect(stage.dataset.swipeLocked).toBe('true')
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 10, clientX: 300, clientY: 120 })
      dispatchPointer(stage, 'pointermove', { pointerId: 10, clientX: 120, clientY: 120 })
      dispatchPointer(stage, 'pointerup', { pointerId: 10, clientX: 120, clientY: 120 })
    })
    expect(dialog.textContent).toContain('1 / 3')

    // Reset to Fit unlocks swipe navigation
    const fitBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Fit')!
    act(() => fitBtn.click())
    expect(stage.dataset.swipeLocked).toBe('false')

    // Swipe left advances to slide 1 (video)
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 11, clientX: 300, clientY: 120 })
      dispatchPointer(stage, 'pointermove', { pointerId: 11, clientX: 200, clientY: 122 })
      dispatchPointer(stage, 'pointerup', { pointerId: 11, clientX: 180, clientY: 122 })
    })
    expect(dialog.textContent).toContain('2 / 3')
    const expandedVideo = dialog.querySelector('video.image-lightbox__video') as HTMLVideoElement
    expect(expandedVideo).not.toBeNull()
    const expandedVideoPause = vi.fn()
    expandedVideo.pause = expandedVideoPause

    // Touch swipe left advances to slide 2 (image) and pauses the slide 1 video
    act(() => {
      dispatchTouch(stage, 'touchstart', 280, 100)
      dispatchTouch(stage, 'touchmove', 160, 100)
      dispatchTouch(stage, 'touchend', 140, 100)
    })
    expect(dialog.textContent).toContain('3 / 3')
    expect(expandedVideoPause).toHaveBeenCalled()

    // Close lightbox -> inline carousel syncs to last viewed slide (index 2 => scrollLeft 800)
    scrollToSpy.mockClear()
    const closeBtn = dialog.querySelector('[aria-label="Close expanded image"]') as HTMLButtonElement
    act(() => closeBtn.click())
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(carousel.textContent).toContain('3 / 3')
    expect(scrollToSpy).toHaveBeenCalledWith({ left: 800, behavior: 'instant' })
  })

  it('pauses inline carousel video when switching slides via Next button', () => {
    act(() => {
      root.render(
        <ImageCarousel>
          {[
            <TranscriptVideo key="v" source={videoUrl} mimeType="video/mp4" alt="Demo" />,
            <TranscriptImage key="i" source={sourceTwo} alt="Still" />,
          ]}
        </ImageCarousel>,
      )
    })

    const video = container.querySelector('video.video-part') as HTMLVideoElement
    const pauseSpy = vi.fn()
    video.pause = pauseSpy

    const nextBtn = container.querySelector('[aria-label="Next image"]') as HTMLButtonElement
    act(() => nextBtn.click())

    expect(pauseSpy).toHaveBeenCalled()
    expect(container.textContent).toContain('2 / 2')
  })

  it('captures swipe pointer, ignores competing pointers, and cancels swipe on lostpointercapture', () => {
    act(() => {
      root.render(
        <ImageCarousel>
          {[
            <TranscriptImage key="a" source={source} alt="Slide A" />,
            <TranscriptImage key="b" source={sourceTwo} alt="Slide B" />,
          ]}
        </ImageCarousel>,
      )
    })

    const firstPreview = container.querySelector('[aria-label="Expand image"]') as HTMLButtonElement
    act(() => firstPreview.click())

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    const stage = dialog.querySelector('.chat-image-carousel__expanded') as HTMLElement
    const setPointerCapture = vi.fn()
    const hasPointerCapture = vi.fn().mockReturnValue(true)
    const releasePointerCapture = vi.fn()
    stage.setPointerCapture = setPointerCapture
    stage.hasPointerCapture = hasPointerCapture
    stage.releasePointerCapture = releasePointerCapture

    // Start swipe with pointer 21 -> captures pointer and updates offset
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 21, clientX: 300, clientY: 120 })
      dispatchPointer(stage, 'pointermove', { pointerId: 21, clientX: 220, clientY: 120 })
    })
    expect(setPointerCapture).toHaveBeenCalledWith(21)
    expect(stage.style.transform).toBe('translate3d(-80px, 0, 0)')

    // Competing pointer 22 must be ignored and must not reset or end pointer 21's swipe
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 22, clientX: 100, clientY: 120 })
      dispatchPointer(stage, 'pointermove', { pointerId: 22, clientX: 20, clientY: 120 })
      dispatchPointer(stage, 'pointercancel', { pointerId: 22, clientX: 20, clientY: 120 })
      dispatchPointer(stage, 'pointerup', { pointerId: 22, clientX: 20, clientY: 120 })
    })
    expect(setPointerCapture).toHaveBeenCalledTimes(1)
    expect(stage.style.transform).toBe('translate3d(-80px, 0, 0)')
    expect(dialog.textContent).toContain('1 / 2')

    // Losing pointer capture on active pointer 21 cancels and resets swipe offset
    act(() => {
      dispatchPointer(stage, 'lostpointercapture', { pointerId: 21, clientX: 220, clientY: 120 })
    })
    expect(stage.style.transform).toBe('')

    // Subsequent pointerup from pointer 21 must not advance the slide
    act(() => {
      dispatchPointer(stage, 'pointerup', { pointerId: 21, clientX: 100, clientY: 120 })
    })
    expect(dialog.textContent).toContain('1 / 2')

    // A fresh swipe afterwards still works cleanly
    act(() => {
      dispatchPointer(stage, 'pointerdown', { pointerId: 23, clientX: 300, clientY: 120 })
      dispatchPointer(stage, 'pointermove', { pointerId: 23, clientX: 200, clientY: 120 })
      dispatchPointer(stage, 'pointerup', { pointerId: 23, clientX: 180, clientY: 120 })
    })
    expect(setPointerCapture).toHaveBeenCalledWith(23)
    expect(releasePointerCapture).toHaveBeenCalledWith(23)
    expect(dialog.textContent).toContain('2 / 2')
  })
})
