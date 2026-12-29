import { createContext, useContext, useMemo, type ReactNode } from 'react'

export interface InteractiveChatContextValue {
  sessionKey: string
  onSendFeedback: (text: string) => Promise<void>
  onPinWidget?: (title: string, html: string) => Promise<void>
  disabled?: boolean
}

const InteractiveChatContext = createContext<InteractiveChatContextValue | null>(null)

export function InteractiveChatProvider({
  children,
  sessionKey,
  disabled,
  onSendFeedback,
  onPinWidget,
}: InteractiveChatContextValue & { children: ReactNode }) {
  const value = useMemo(
    () => ({ sessionKey, disabled, onSendFeedback, onPinWidget }),
    [sessionKey, disabled, onSendFeedback, onPinWidget],
  )
  return <InteractiveChatContext.Provider value={value}>{children}</InteractiveChatContext.Provider>
}

export function useInteractiveChat() {
  return useContext(InteractiveChatContext)
}
