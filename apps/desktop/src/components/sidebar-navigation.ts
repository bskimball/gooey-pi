import { useEffect, useId, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'

type MenuKey = 'sort' | `project:${string}` | `session:${string}`

const triggerSelector = '.project-row__more, .session-row__more, .sidebar__sort-toggle'

/** The sidebar has one open menu. Keep only its own trigger and panel inside the dismissal boundary. */
export function useSidebarMenu() {
  const [active, setActive] = useState<MenuKey>()
  const panelId = useId()

  useEffect(() => {
    if (!active) return
    const panel = document.getElementById(panelId)
    const trigger = panel?.parentElement?.querySelector<HTMLButtonElement>(triggerSelector)
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel?.contains(event.target) && !trigger?.contains(event.target)) {
        setActive(undefined)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      setActive(undefined)
      trigger?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [active, panelId])

  return {
    active,
    panelId,
    open: setActive,
    close: () => setActive(undefined),
    toggle: (key: MenuKey) => setActive(current => current === key ? undefined : key),
  }
}

/** Position the menu relative to its row, not the window. Scrolling the sidebar
 * to fit a popover would move the trigger away from the pointer. */
export function placeSidebarMenu(menu: HTMLDivElement | null) {
  const row = menu?.closest('.sidebar__section-heading') ?? menu?.parentElement
  const viewport = row?.closest('.sidebar__scroll')
  if (!menu || !row || !viewport) return
  const bounds = viewport.getBoundingClientRect()
  const anchor = row.getBoundingClientRect()
  const above = anchor.top - bounds.top - 8
  const below = bounds.bottom - anchor.bottom - 8
  const flip = below < menu.offsetHeight && above > below
  menu.toggleAttribute('data-above', flip)
  menu.style.maxHeight = `${Math.max(0, flip ? above : below)}px`
  const trigger = row.querySelector(triggerSelector)
  if (trigger?.matches(':focus-visible')) {
    const selected = menu.querySelector<HTMLButtonElement>('button[aria-checked="true"]')
    const first = selected ?? menu.querySelector<HTMLButtonElement>('button:enabled')
    first?.focus({ preventScroll: true })
  }
}

export function navigateRowMenu(event: ReactKeyboardEvent<HTMLDivElement>) {
  const menu = event.currentTarget
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button:enabled')]
  if (!items.length) return
  event.preventDefault()
  const index = items.findIndex((button) => button === event.target)
  if (event.key === 'Home') items[0].focus()
  else if (event.key === 'End') items.at(-1)?.focus()
  else items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
}

/** Move actual focus through primary row actions, skipping secondary controls and
 * disappearing Motion rows. Tab still reaches the full set of per-row actions. */
export function navigateSidebar(event: ReactKeyboardEvent<HTMLElement>, search: HTMLInputElement | null, clear: () => void) {
  if (!search || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const fromSearch = event.target === search
  const target = event.target instanceof HTMLButtonElement ? event.target : null
  const { key } = event
  if (target?.matches(triggerSelector) && (key === 'ArrowDown' || key === 'ArrowUp')) {
    event.preventDefault()
    const panelId = target.getAttribute('aria-controls')
    if (!panelId) target.click()
    else {
      const items = document.getElementById(panelId)?.querySelectorAll<HTMLButtonElement>('button:enabled')
      if (items?.length) items[key === 'ArrowDown' ? 0 : items.length - 1].focus()
    }
    return
  }
  if (!fromSearch && !target?.hasAttribute('data-sidebar-item')) return
  if (key === 'Escape' && search.value) {
    event.preventDefault()
    clear()
    return
  }
  if (target && !search.value && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    const project = target.closest('.project-group')
    const toggle = project?.querySelector<HTMLButtonElement>('.project-row__collapse')
    if (!toggle) return
    event.preventDefault()
    if (target.dataset.sidebarItem === 'project') {
      const expanded = toggle.getAttribute('aria-expanded') === 'true'
      if (key === 'ArrowRight' && expanded) project?.querySelector<HTMLButtonElement>('[data-sidebar-item="session"]')?.focus()
      else if (key === 'ArrowRight' || expanded) toggle.click()
    } else if (key === 'ArrowLeft') project?.querySelector<HTMLButtonElement>('.project-row__main')?.focus()
    return
  }
  const enter = fromSearch && key === 'Enter' && search.value.trim() !== ''
  if (!enter && key !== 'ArrowDown' && key !== 'ArrowUp' && (fromSearch || (key !== 'Home' && key !== 'End'))) return
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-sidebar-item]:enabled')]
    .filter((button) => !button.closest('[inert], [hidden]'))
  if (!items.length) return
  event.preventDefault()
  if (enter) {
    items[0].click()
    return
  }
  const index = target ? items.indexOf(target) : -1
  if (key === 'Home' || (fromSearch && key === 'ArrowDown')) items[0].focus()
  else if (key === 'End' || fromSearch) items.at(-1)?.focus()
  else if (key === 'ArrowUp') (items[index - 1] ?? search).focus()
  else (items[index + 1] ?? search).focus()
}
