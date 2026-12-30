import { useCallback, useEffect, useRef, useState } from 'react'

export const TOAST_DURATION_MS = 2_500
export const TOAST_ACTION_DURATION_MS = 6_000

export interface ToastAction {
  label: string
  onAction(): void
}

export interface ToastNotice {
  message: string
  action?: ToastAction
  durationMs?: number
}

export interface ToastEntry extends ToastNotice {
  id: number
}

export type ToastInput = string | ToastNotice | null

export function useToast({ autoDismiss = true } = {}) {
  const [toast, setToastEntry] = useState<ToastEntry | null>(null)
  const nextIdRef = useRef(0)

  const setToast = useCallback((next: ToastInput) => {
    if (!next) {
      setToastEntry(null)
      return
    }
    nextIdRef.current += 1
    const notice = typeof next === 'string' ? { message: next } : next
    setToastEntry({ ...notice, id: nextIdRef.current })
  }, [])

  useEffect(() => {
    if (!autoDismiss || !toast) return
    const duration = toast.durationMs ?? (toast.action ? TOAST_ACTION_DURATION_MS : TOAST_DURATION_MS)
    const timer = window.setTimeout(() => setToastEntry(null), duration)
    return () => window.clearTimeout(timer)
  }, [autoDismiss, toast])

  return { toast, setToast }
}
