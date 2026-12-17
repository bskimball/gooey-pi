import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { TranscriptMessage } from '@/types/api'
import { newestWindow } from '@/lib/render-bounds'

// Allow fractional layout/scroll rounding, not several lines of deliberate scrollback.
const BOTTOM_SLOP = 4

export function useTranscriptScroll(
  messages: TranscriptMessage[],
  active = false,
  externalScrollRef?: RefObject<HTMLDivElement | null>,
  workingName = 'Pi',
) {
  const localScrollRef = useRef<HTMLDivElement>(null)
  const scrollRef = externalScrollRef ?? localScrollRef
  const previousCountRef = useRef(0)
  const previousStreamingRef = useRef(false)
  const pinnedToBottomRef = useRef(true)
  const observedScroller = useRef<HTMLDivElement | null>(null)
  const lastScrollTopRef = useRef(0)
  const lastBottomRef = useRef(-1)
  const [pausedAt, setPausedAt] = useState<{ lastId?: string; live: boolean } | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(250)
  const [announcement, setAnnouncement] = useState('')
  const streaming = messages.some((message) => message.streaming)
  const live = streaming || active
  const lastId = messages.at(-1)?.id
  const visibleMessages = useMemo(() => newestWindow(messages, visibleLimit), [messages, visibleLimit])
  const hiddenCount = messages.length - visibleMessages.length

  const pinToBottom = useCallback(() => {
    const scroller = scrollRef.current
    if (!scroller || !pinnedToBottomRef.current) return
    const bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const top = scroller.scrollTop
    if (lastBottomRef.current >= 0 && bottom < lastBottomRef.current) {
      lastScrollTopRef.current = Math.min(lastScrollTopRef.current, bottom)
    }
    // A streamed render may land between the browser moving the viewport and its scroll event.
    if (top < lastScrollTopRef.current && bottom - top > BOTTOM_SLOP) return
    if (bottom === lastBottomRef.current && Math.abs(top - bottom) <= 1) return
    lastBottomRef.current = bottom
    if (Math.abs(top - bottom) > 1) scroller.scrollTop = bottom
    lastScrollTopRef.current = scroller.scrollTop
  }, [scrollRef])

  useLayoutEffect(() => {
    const firstLoad = previousCountRef.current === 0 && messages.length > 0
    if (firstLoad) {
      pinnedToBottomRef.current = true
      lastScrollTopRef.current = 0
      lastBottomRef.current = -1
      setPausedAt(null)
    }
    // During streaming let ResizeObserver pin once after layout, including delayed
    // Markdown commits. Keep synchronous first load, fallback and disk reconciliation.
    if (firstLoad || !live || observedScroller.current !== scrollRef.current) pinToBottom()
    if (previousStreamingRef.current && !streaming) setAnnouncement(`${workingName} response complete.`)
    else if (!previousStreamingRef.current && streaming) setAnnouncement(`${workingName} is working.`)
    previousStreamingRef.current = streaming
    previousCountRef.current = messages.length
  }, [live, messages, pinToBottom, scrollRef, streaming, workingName])

  useLayoutEffect(() => {
    // Removing “Jump to latest” clamps scrollTop. Record the new bottom before
    // a queued message can shrink the viewport and look like a scroll up.
    if (pausedAt === null) pinToBottom()
  }, [pausedAt, pinToBottom])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || typeof ResizeObserver === 'undefined') return
    // Typing, the queue, the terminal, and post-turn settlement (receipts, changes cards,
    // reconciled rows) can resize the viewport or content after live flips false.
    const observer = new ResizeObserver(pinToBottom)
    observer.observe(scroller)
    const inner = scroller.querySelector('.transcript__inner')
    if (inner) {
      observer.observe(inner)
      observedScroller.current = scroller
    }
    return () => {
      observedScroller.current = null
      observer.disconnect()
    }
  }, [pinToBottom, scrollRef])

  const updatePinnedState = () => {
    const scroller = scrollRef.current
    if (!scroller) return
    const top = scroller.scrollTop
    // A scroll event from our own pin cannot unpin or resume following.
    if (pinnedToBottomRef.current && top === lastScrollTopRef.current) return
    const atBottom = scroller.scrollHeight - top - scroller.clientHeight <= BOTTOM_SLOP
    if (atBottom && !pinnedToBottomRef.current) {
      pinnedToBottomRef.current = true
      setPausedAt(null)
    } else if (!atBottom && pinnedToBottomRef.current && top < lastScrollTopRef.current) {
      pinnedToBottomRef.current = false
      setPausedAt({ lastId, live })
    }
    lastScrollTopRef.current = top
  }

  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const scroller = scrollRef.current
    if (!scroller) return
    // Keep a smooth jump interruptible. Scroll events resume following only on arrival.
    if (behavior === 'smooth' && typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: scroller.scrollHeight, behavior })
      return
    }
    pinnedToBottomRef.current = true
    lastScrollTopRef.current = scroller.scrollTop
    setPausedAt(null)
    pinToBottom()
  }, [pinToBottom, scrollRef])

  const messageCount = messages.length
  const showEarlier = useCallback((targetIndex: number) => {
    // Reveal whole pages through the requested prompt in one state update.
    setVisibleLimit((limit) => {
      const pages = Math.ceil((messageCount - limit - targetIndex) / 250)
      return pages > 0 ? Math.min(messageCount, limit + pages * 250) : limit
    })
  }, [messageCount])
  const newOutput = pausedAt !== null && (pausedAt.live || pausedAt.lastId !== lastId)
  return { announcement, hiddenCount, isPinned: pausedAt === null, live, newOutput, scrollRef, scrollToBottom, showEarlier, updatePinnedState, visibleMessages }
}
