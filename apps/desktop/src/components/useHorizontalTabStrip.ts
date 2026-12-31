import { useLayoutEffect, useRef, type WheelEvent } from 'react'

/** Reveal the selected tab inside its own strip without moving a parent scroll area.
 * Offset geometry follows the new layout even while a tab is animating from its old position. */
export function useHorizontalTabStrip(selection: string | undefined, order: string) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const strip = ref.current
    const selected = strip?.querySelector<HTMLElement>(
      ':scope > [role="tab"][aria-selected="true"]:not([inert]), :scope > :not([inert]) > [role="tab"][aria-selected="true"]',
    )
    const target = selected?.parentElement === strip ? selected : selected?.parentElement
    if (!strip || !target) return
    const reveal = () => {
      if (!strip.clientWidth || strip.scrollWidth <= strip.clientWidth) return
      const left = target.offsetLeft
      const right = left + target.offsetWidth
      const inset = Math.min(6, Math.max(0, (strip.clientWidth - target.offsetWidth) / 2))
      if (left - inset < strip.scrollLeft) strip.scrollLeft = left - inset
      else if (right + inset > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right + inset - strip.clientWidth
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(target)
    return () => observer.disconnect()
  }, [selection, order])
  return ref
}

export function scrollTabStrip(event: WheelEvent<HTMLDivElement>) {
  const strip = event.currentTarget
  if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1
  strip.scrollLeft += event.deltaY * unit
}
