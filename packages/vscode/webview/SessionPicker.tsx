import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import * as stylex from '@stylexjs/stylex'
import { styles } from './session-controls.stylex'
import { styles as webview } from './webview.stylex'
import { Badge } from '@astryxdesign/core/Badge'
import { TextInput } from '@astryxdesign/core/TextInput'
import { ApexButton, CaretDown, Check, CircleNotch, ClockCounterClockwise, IconButton, MagnifyingGlass, X, formatRelative } from 'apex-ui'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useMachine } from '@xstate/react'
import type { HostState, SessionSummary } from '../src/protocol'
import { sessions } from './host'
import { sessionPickerMachine } from './sessionPickerMachine'

const EASE_ENTER = [0.23, 1, 0.32, 1] as const
const EASE_EXIT = [0.2, 0, 0, 1] as const

interface SessionPickerProps {
  status?: HostState['status']
  busy: boolean
  sessionName?: string
  onNotice(text: string): void
}

export function SessionPicker({ status, busy, sessionName, onNotice }: SessionPickerProps) {
  const [snapshot, send] = useMachine(sessionPickerMachine)
  const [query, setQuery] = useState('')
  const instant = Boolean(useReducedMotion())
    || (typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion'))
    || Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT)
  const open = snapshot.matches({ disclosure: 'open' })
  const loading = snapshot.matches({ catalog: 'loading' })
  const { items, currentPath } = snapshot.context
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const refresh = useCallback((reportError: boolean) => {
    send({
      type: 'REFRESH',
      reportError,
      listSessions: () => sessions.list(),
      onNotice,
    })
  }, [onNotice, send])

  useEffect(() => {
    const stop = sessions.onCurrent((path) => {
      send({
        type: 'CURRENT_CHANGED',
        path,
        listSessions: () => sessions.list(),
        onNotice,
      })
    })
    refresh(false)
    return stop
  }, [onNotice, refresh, send])

  const close = useCallback((restoreFocus = false) => {
    setQuery('')
    send({ type: 'CLOSE' })
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus())
  }, [send])

  useEffect(() => {
    if (!open) return
    refresh(true)
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) close()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close(true)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [close, open, refresh])

  const activeSession = items.find((item) => item.path === currentPath)
  const activeTitle = sessionName?.trim() || activeSession?.title.trim() || activeSession?.preview.trim() || 'Sessions'

  const normalizedQuery = query.trim().toLowerCase()
  const filteredItems = useMemo(() => {
    if (!normalizedQuery) return items
    return items.filter((session) =>
      session.title.toLowerCase().includes(normalizedQuery)
      || session.preview.toLowerCase().includes(normalizedQuery)
      || Boolean(session.owner?.toLowerCase().includes(normalizedQuery)),
    )
  }, [items, normalizedQuery])

  const handleSelect = (session: SessionSummary) => {
    close(true)
    if (session.path === currentPath && !busy && status === 'ready') return
    void sessions.switch(session.path).catch((error: unknown) => {
      onNotice(error instanceof Error ? error.message : String(error))
    })
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        send({ type: 'OPEN' })
      }
      return
    }
    const inSearchInput = event.target instanceof HTMLInputElement
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button.session-row') ?? [])
    if (!buttons.length) return
    const currentIndex = buttons.findIndex((button) => button === document.activeElement)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const next = currentIndex < 0 ? 0 : (currentIndex + 1) % buttons.length
      buttons[next]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      const next = currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1
      buttons[next]?.focus()
    } else if (event.key === 'Home' && !inSearchInput) {
      event.preventDefault()
      buttons[0]?.focus()
    } else if (event.key === 'End' && !inSearchInput) {
      event.preventDefault()
      buttons.at(-1)?.focus()
    }
  }

  return (
    <div className={`apex-session-picker ${stylex.props(webview.picker).className}`} ref={rootRef} onKeyDown={handleKeyDown}>
      <ApexButton
        ref={triggerRef}
        variant="secondary"
        compact
        xstyle={[styles.chip, webview.pickerTrigger, open && webview.pickerOpen]}
        className="apex-session-picker__trigger"
        aria-label={`Sessions: ${activeTitle}`}
        title={`Sessions: ${activeTitle}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => {
          if (open) setQuery('')
          send({ type: 'TOGGLE' })
        }}
        icon={<ClockCounterClockwise size={14} aria-hidden="true" />}
        endIcon={<CaretDown className={`${open ? 'is-open' : ''} ${stylex.props(webview.pickerIcon, open && webview.pickerCaretOpen).className}`} size={11} aria-hidden="true" />}
      >
        <span className={`apex-session-picker__trigger-label ${stylex.props(webview.pickerLabel).className}`}>{activeTitle}</span>
      </ApexButton>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            key="picker-popover"
            className={`apex-session-picker__popover ${stylex.props(webview.pickerPopover).className}`}
            style={{ transformOrigin: 'top left' }}
            initial={instant ? false : { opacity: 0, scale: 0.96, y: -3 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={instant ? undefined : { opacity: 0, scale: 0.96, y: -2, transition: { duration: 0.1, ease: EASE_EXIT } }}
            transition={instant ? { duration: 0 } : { duration: 0.16, ease: EASE_ENTER }}
            onBlur={(event) => {
              const next = event.relatedTarget
              if (next instanceof Node && !rootRef.current?.contains(next)) close()
            }}
          >
            <div className={`apex-session-picker__header ${stylex.props(webview.pickerHeader).className}`}>
              <span className={`sidebar-menu__label ${stylex.props(sidebarStyles.sidebarMenuLabel).className ?? ''}`}>Sessions</span>
              <span {...stylex.props(webview.pickerHeaderMeta)}>
                {loading && items.length > 0 ? <CircleNotch size={12} aria-hidden="true" {...stylex.props(webview.pickerSpinner)} /> : null}
                {items.length > 0 ? (
                  <Badge
                    label={normalizedQuery ? `${filteredItems.length}/${items.length}` : String(items.length)}
                    className="apex-session-picker__count"
                    xstyle={webview.pickerCount}
                  />
                ) : null}
              </span>
            </div>
            {items.length > 0 ? (
              <div {...stylex.props(webview.pickerSearchWrap)}>
                <div className={`apex-session-picker__search ${stylex.props(webview.pickerSearch).className}`}>
                  <MagnifyingGlass size={13} aria-hidden="true" />
                  <TextInput
                    label="Filter sessions"
                    isLabelHidden
                    aria-label="Filter sessions"
                    placeholder="Filter sessions…"
                    value={query}
                    onChange={setQuery}
                    size="sm"
                    containerXstyle={webview.pickerSearchField}
                    controlClassName="text-input--embedded"
                    controlXstyle={webview.pickerSearchInput}
                  />
                  {query ? (
                    <IconButton
                      size="small"
                      label="Clear filter"
                      xstyle={webview.pickerSearchClear}
                      onClick={() => setQuery('')}
                    >
                      <X size={11} aria-hidden="true" />
                    </IconButton>
                  ) : null}
                </div>
              </div>
            ) : null}
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label="Sessions"
              aria-busy={loading}
              className={`apex-session-picker__list scroll-area ${stylex.props(baseStyles.scrollArea, webview.pickerList).className}`}
            >
              {loading && items.length === 0 ? (
                <div className={`sidebar__empty ${stylex.props(webview.pickerState).className}`} role="status">
                  <CircleNotch size={14} aria-hidden="true" {...stylex.props(webview.pickerSpinner)} />
                  <span>Loading sessions…</span>
                </div>
              ) : null}
              {!loading && items.length === 0 ? (
                <p className={`sidebar__empty ${stylex.props(webview.pickerState).className}`}>No saved sessions yet</p>
              ) : null}
              {items.length > 0 && filteredItems.length === 0 ? (
                <p className={`sidebar__empty ${stylex.props(webview.pickerState).className}`}>No matching sessions</p>
              ) : null}
              {filteredItems.map((session) => {
                const isActive = currentPath !== null && session.path === currentPath
                const title = session.title.trim() || session.preview.trim() || 'Untitled session'
                const preview = session.preview.trim()
                const relativeTime = formatRelative(session.updatedAt)
                const subtitle = session.owner
                  ? `Open in ${session.owner}`
                  : preview && preview !== title
                    ? preview
                    : `${session.messageCount} ${session.messageCount === 1 ? 'message' : 'messages'}`
                return (
                  <div
                    key={session.id || session.path}
                    className={[
                      `session-row-wrap${isActive ? ' is-selected' : ''}`,
                      stylex.props(sidebarStyles.sessionRowWrap, webview.sessionRowWrap, isActive && [sidebarStyles.sessionRowWrapIsSelected, webview.sessionRowWrapSelected]).className,
                    ].filter(Boolean).join(' ')}
                  >
                    {isActive ? <span {...stylex.props(sidebarStyles.sessionSelectionMark)} aria-hidden="true" /> : null}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      aria-current={isActive ? 'true' : undefined}
                      title={title}
                      className={[
                        `session-row${isActive ? ' is-selected' : ''}`,
                        stylex.props(sidebarStyles.sessionRow, webview.sessionRow).className,
                      ].filter(Boolean).join(' ')}
                      onClick={() => handleSelect(session)}
                    >
                      <span
                        className={`session-status-mark ${isActive ? 'session-status-mark--active' : 'session-status-mark--idle'} ${stylex.props(isActive && webview.sessionActive).className ?? ''}`}
                        aria-hidden="true"
                      >
                        {isActive ? <Check size={12} /> : <span />}
                      </span>
                      <span className={`session-row__text ${stylex.props(sidebarStyles.sessionRowText, webview.sessionText).className ?? ''}`}>
                        <span {...stylex.props(webview.sessionHeading)}>
                          <span className={`session-row__title ${stylex.props(sidebarStyles.sessionRowTitle, webview.sessionTitle).className ?? ''}`}>{title}</span>
                          {relativeTime ? <span {...stylex.props(webview.sessionTime)}>{relativeTime}</span> : null}
                        </span>
                        <span className={`session-row__meta ${stylex.props(sidebarStyles.sessionRowMeta, webview.sessionMeta).className ?? ''}`}>{subtitle}</span>
                      </span>
                    </button>
                  </div>
                )
              })}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
