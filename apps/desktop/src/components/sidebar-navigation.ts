import type { KeyboardEvent } from 'react'

/** Position the menu relative to its row, not the window. Scrolling the sidebar
 * to fit a popover would move the trigger away from the pointer. */
export function placeSidebarMenu(menu: HTMLDivElement | null) {
  const row = menu?.parentElement
  const viewport = row?.closest('.sidebar__scroll')
  if (!menu || !row || !viewport) return
  const bounds = viewport.getBoundingClientRect()
  const anchor = row.getBoundingClientRect()
  const above = anchor.top - bounds.top - 8
  const below = bounds.bottom - anchor.bottom - 8
  const flip = below < menu.offsetHeight && above > below
  menu.toggleAttribute('data-above', flip)
  menu.style.maxHeight = `${Math.max(0, flip ? above : below)}px`
  const trigger = row.querySelector('.project-row__more, .session-row__more')
  if (trigger?.matches(':focus-visible')) menu.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
}

export function navigateRowMenu(event: KeyboardEvent<HTMLDivElement>) {
  const menu = event.currentTarget
  if (event.key === 'Escape') {
    menu.parentElement?.querySelector<HTMLButtonElement>('.project-row__more, .session-row__more')?.focus()
    return
  }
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
export function navigateSidebar(event: KeyboardEvent<HTMLElement>, search: HTMLInputElement | null, clear: () => void) {
  if (!search || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const fromSearch = event.target === search
  const target = event.target instanceof HTMLButtonElement ? event.target : null
  if (!fromSearch && !target?.hasAttribute('data-sidebar-item')) return
  const { key } = event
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
