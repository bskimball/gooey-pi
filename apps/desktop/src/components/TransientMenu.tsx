import { DropdownMenu, type DropdownMenuProps } from '@astryxdesign/core/DropdownMenu'
import { usePresence } from 'motion/react'
import { useEffect } from 'react'
import { useInstantMotion } from './ContentMotion'

/** Lazy context menus need their anchor and last items until the native popover finishes closing. */
export function TransientMenu({ onOpenChange, ...props }: DropdownMenuProps) {
  const [present, remove] = usePresence()
  const instant = useInstantMotion()
  useEffect(() => {
    if (present) return
    if (instant) {
      remove?.()
      return
    }
    // Match the discrete display transition in control-overrides.css.
    const timer = window.setTimeout(() => remove?.(), 120)
    return () => window.clearTimeout(timer)
  }, [present, instant, remove])

  if (!present && instant) return null
  return <DropdownMenu {...props} isMenuOpen={present} onOpenChange={open => {
    if (present || open) onOpenChange?.(open)
  }} />
}
