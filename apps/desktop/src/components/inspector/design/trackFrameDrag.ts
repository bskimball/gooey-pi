import type { PointerEvent as ReactPointerEvent } from 'react'

// Capture keeps the gesture on the host even across preview iframes.
export function trackFrameDrag(e: ReactPointerEvent<HTMLDivElement>, zoom: number, change: (dx: number, dy: number, commit: boolean) => void, cancel: () => void, includeClick = false) {
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const target = e.currentTarget
  const win = target.ownerDocument.defaultView ?? window
  target.setPointerCapture?.(e.pointerId)
  let dx = 0
  let dy = 0
  const move = (event: PointerEvent) => {
    if (event.pointerId !== e.pointerId) return
    dx = Math.round((event.clientX - e.clientX) / zoom)
    dy = Math.round((event.clientY - e.clientY) / zoom)
    change(dx, dy, false)
  }
  const end = (event: PointerEvent | FocusEvent) => {
    if ('pointerId' in event && event.pointerId !== e.pointerId) return
    win.removeEventListener('blur', end)
    win.removeEventListener('pointermove', move)
    win.removeEventListener('pointerup', end)
    win.removeEventListener('pointercancel', end)
    target.removeEventListener('lostpointercapture', end)
    if (event.type === 'pointerup' && target.isConnected && includeClick && 'clientX' in event) {
      change(Math.round((event.clientX - e.clientX) / zoom), Math.round((event.clientY - e.clientY) / zoom), true)
    } else if (event.type === 'pointerup' && target.isConnected && (dx || dy)) change(dx, dy, true)
    else cancel()
  }
  win.addEventListener('blur', end)
  win.addEventListener('pointermove', move)
  win.addEventListener('pointerup', end)
  win.addEventListener('pointercancel', end)
  target.addEventListener('lostpointercapture', end)
}
