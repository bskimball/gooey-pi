import { createContext, useContext } from 'react'
import { TOAST_ACTION_DURATION_MS, TOAST_DURATION_MS, type ToastAction } from '@/hooks/useToast'
import { SwipeToast } from './react-bits/SwipeToast'

export const ToastDuration = createContext<number | undefined>(undefined)

export function AppToast({ message, action, onDismiss }: { message: string; action?: ToastAction; onDismiss(): void }) {
  const durationMs = useContext(ToastDuration) ?? (action ? TOAST_ACTION_DURATION_MS : TOAST_DURATION_MS)
  return <SwipeToast message={message} action={action} durationMs={durationMs} onDismiss={onDismiss} />
}
