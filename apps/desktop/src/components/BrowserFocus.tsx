import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo } from 'react'
import * as Schema from 'effect/Schema'
import { setup } from 'xstate'
import { CornersIn } from '@phosphor-icons/react/dist/csr/CornersIn'
import { CornersOut } from '@phosphor-icons/react/dist/csr/CornersOut'
import { useStableCallback } from '@/hooks/useStableCallback'
import { isOverlayOpen } from '@/lib/app-shortcuts'
import type { TranscriptMessage } from '@/types/api'
import { arrivalMotionProps, collapseMotionProps, useInstantMotion } from './ContentMotion'
import { CaretDown, ChatCircleText, CheckCircle, Minus, Pulse, WarningCircle } from './icons'
import type { WebviewElement } from './inspector/browserPreviewMachine'
import { ApexButton, IconButton } from './ui'

const RecentExchange = lazy(() => import('./transcript/messages').then(module => ({ default: module.RecentExchange })))

type FocusEvent = { type: 'ENTER' | 'EXIT' | 'ESCAPE' | 'REPLY' | 'MINIMIZE' | 'RESTORE' | 'PICK' | 'PICK_END' }

const machine = setup({ types: { events: {} as FocusEvent } }).createMachine({
  initial: 'split',
  states: {
    split: { on: { ENTER: 'full' } },
    full: {
      initial: 'composer',
      on: { EXIT: 'split', ESCAPE: 'split', PICK: '.selecting', MINIMIZE: '.minimized' },
      states: {
        composer: { on: { REPLY: 'reply' } },
        reply: { on: { REPLY: 'composer', ESCAPE: 'composer' } },
        minimized: { on: { RESTORE: 'composer' } },
        selecting: { on: { PICK_END: 'composer' } },
      },
    },
  },
})

export interface BrowserFocusControls {
  active: boolean
  send(event: FocusEvent): void
}

export function useBrowserFocus(available: boolean) {
  const [state, send] = useMachine(machine)
  const active = available && state.matches('full')
  useLayoutEffect(() => {
    if (!available) send({ type: 'EXIT' })
  }, [available, send])
  const controls = useMemo(() => ({ active, send }), [active, send])
  return {
    controls, active, send,
    reply: active && state.matches({ full: 'reply' }),
    minimized: active && state.matches({ full: 'minimized' }),
    selecting: active && state.matches({ full: 'selecting' }),
  }
}

const browserEscape = Schema.is(Schema.Struct({ webContentsId: Schema.Number }))

export function useBrowserFocusKeys(focus: BrowserFocusControls | undefined, picking: boolean, onEscape: () => void) {
  const escape = useStableCallback(onEscape)
  useLayoutEffect(() => {
    if (focus?.active) focus.send({ type: picking ? 'PICK' : 'PICK_END' })
  }, [focus, picking])
  useEffect(() => {
    if (!focus?.active) return
    const blocked = () => isOverlayOpen() || document.querySelector('dialog[open], [aria-haspopup][aria-expanded="true"]')
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || event.isComposing ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || blocked()) return
      event.preventDefault()
      escape()
    }
    window.addEventListener('keydown', key)
    // Guest keyboard events never bubble through the embedding document.
    const unsubscribe = window.apex?.app.onBrowserEscape?.(event => {
      if (!browserEscape(event) || blocked()) return
      // Background agent tabs can receive synthetic keystrokes too.
      const guest = document.activeElement
      if (guest?.localName !== 'webview') return
      try {
        if ((guest as WebviewElement).getWebContentsId() !== event.webContentsId) return
      } catch {
        // The guest detached before the keyboard event was delivered.
        return
      }
      escape()
    })
    return () => {
      window.removeEventListener('keydown', key)
      unsubscribe?.()
    }
  }, [focus?.active, escape])
}

export const focusStyles = stylex.create({
  hidden: { display: 'none' },
  contents: { display: 'contents' },
  workspace: { position: 'relative' },
  // Above both the inspector (10) and the independently positioned agent guest (90).
  overlay: { position: 'absolute', inset: 0, zIndex: 91, pointerEvents: 'none' },
  pane: { justifyContent: 'safe flex-end', overflowY: 'auto', minWidth: 0, padding: 12, paddingBottom: 'clamp(10px, 2.8vh, 24px)' },
  dock: {
    pointerEvents: 'auto', maxWidth: 632,
    paddingLeft: 0, paddingRight: 0, paddingBottom: 0, rowGap: 0, borderRadius: 19,
    backgroundColor: 'color-mix(in srgb, var(--surface-raised) 91%, transparent)',
    backdropFilter: 'blur(18px) saturate(125%)',
    boxShadow: '0 12px 42px #02151e38, 0 2px 8px #02151e26, 0 0 0 1px var(--edge)',
  },
  bar: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 9px', columnGap: 8 },
  summary: { minWidth: 0, flexShrink: 1, color: 'var(--text-secondary)' },
  statusLine: { display: 'flex', gap: 6, alignItems: 'center', whiteSpace: 'nowrap' },
  clip: { display: 'block', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', maxWidth: 'min(340px, 46vw)' },
  detail: {
    display: { default: 'inline', '@media (max-width: 560px)': 'none' },
    borderLeft: '1px solid var(--border)', paddingLeft: 10, marginLeft: 5,
    color: 'var(--text-tertiary)', fontWeight: 500,
  },
  ready: { display: 'flex', alignItems: 'center', gap: 7, padding: '0 10px', fontSize: 'var(--fs-ui)', color: 'var(--text-secondary)' },
  up: { display: 'flex', transform: 'rotate(180deg)' },
  reply: {
    overflowY: 'auto', maxHeight: 'min(230px, 27vh)', padding: '6px 17px 14px', fontSize: 'var(--fs-body)',
    lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text', color: 'var(--text)',
  },
  mini: {
    position: 'absolute', bottom: 20, right: 20, pointerEvents: 'auto', borderRadius: 24,
    backgroundColor: 'var(--surface-raised)', boxShadow: '0 4px 24px #02151e38',
  },
  toolbar: {
    height: { default: 43, '@container inspector (width < 380px)': 'auto' },
    flexBasis: { default: 43, '@container inspector (width < 380px)': 'auto' },
    flexWrap: { default: 'nowrap', '@container inspector (width < 380px)': 'wrap' },
    paddingBlock: { default: 0, '@container inspector (width < 380px)': 4 },
  },
  address: {
    order: { default: 0, '@container inspector (width < 380px)': -1 },
    flexBasis: { default: '0%', '@container inspector (width < 380px)': '100%' },
  },
  toggle: {
    flexShrink: 0, color: 'var(--apex)', marginLeft: 3, minWidth: 28,
    paddingInline: { default: 9, '@container inspector (width < 510px)': 4 },
  },
  toggleActive: { backgroundColor: 'var(--surface-selected)' },
  label: { display: { default: 'inline', '@container inspector (width < 510px)': 'none' } },
  key: { fontSize: 'var(--fs-micro)', color: 'var(--text-secondary)', marginLeft: 6, fontFamily: 'inherit' },
})

export function BrowserFocusToggle({ active, send }: BrowserFocusControls) {
  const label = active ? 'Exit full width' : 'Full width'
  return (
    <ApexButton compact variant="quiet" label={label} aria-label={label} aria-pressed={active}
      title={active ? 'Exit full width (Esc)' : 'Open full width with composer'}
      icon={active ? <CornersIn size={17} /> : <CornersOut size={17} />}
      xstyle={[focusStyles.toggle, active && focusStyles.toggleActive]} onClick={() => send({ type: active ? 'EXIT' : 'ENTER' })}>
      <span {...stylex.props(focusStyles.label)}>{label}{active && <kbd {...stylex.props(focusStyles.key)}>Esc</kbd>}</span>
    </ApexButton>
  )
}

function latestReply(messages: TranscriptMessage[], open: boolean) {
  let text = ''
  let error = false
  let prompt: TranscriptMessage | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role === 'user') {
      prompt = message
      break
    }
    if (text || message.role !== 'assistant') continue
    error = Boolean(message.errorMessage)
    text = message.errorMessage || message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim()
    if (text && !open) break
  }
  return { text, error, prompt }
}

export function BrowserFocusBar({ messages, busy, open, send, name }: {
  messages: TranscriptMessage[]
  busy: boolean
  open: boolean
  send: BrowserFocusControls['send']
  name: string
}) {
  const instant = useInstantMotion()
  const { text, error, prompt } = useMemo(() => latestReply(messages, open), [messages, open])
  const summary = open && text ? 'Latest reply' : busy ? name + ' is working…' : text ? text.split('\n', 1)[0] : 'Message ' + name
  return (
    <motion.div {...arrivalMotionProps(instant, true)}>
      <div {...stylex.props(focusStyles.bar)}>
        {text ? <ApexButton compact variant="quiet" aria-label="Latest reply" label="Latest reply"
          aria-expanded={open} xstyle={focusStyles.summary}
          icon={busy ? <Pulse size={17} /> : error ? <WarningCircle size={17} /> : <CheckCircle size={17} />}
          endIcon={<span {...stylex.props(!open && focusStyles.up)}><CaretDown size={14} /></span>}
          onClick={() => send({ type: 'REPLY' })}>
          <span {...stylex.props(focusStyles.statusLine)}>
            <span {...stylex.props(focusStyles.clip)}>{summary}</span>
            {!open && <span {...stylex.props(focusStyles.detail)}>Latest reply</span>}
          </span>
        </ApexButton> : <span {...stylex.props(focusStyles.ready)} role="status">
          {busy ? <Pulse size={17} /> : <ChatCircleText size={17} />}{summary}
        </span>}
        <IconButton label="Minimize composer" onClick={() => send({ type: 'MINIMIZE' })}><Minus size={17} /></IconButton>
      </div>
      <AnimatePresence initial={false}>
        {open && text && <motion.div key="reply" {...collapseMotionProps(instant)}>
          <div {...stylex.props(focusStyles.reply)}>
            <Suspense fallback={text}>
              <RecentExchange prompt={prompt} reply={text} />
            </Suspense>
          </div>
        </motion.div>}
      </AnimatePresence>
    </motion.div>
  )
}

export function RestoreComposer({ restore }: { restore(): void }) {
  const instant = useInstantMotion()
  return (
    <motion.div {...stylex.props(focusStyles.mini)} {...arrivalMotionProps(instant, true)}>
      <ApexButton icon={<ChatCircleText size={18} />} onClick={restore}>Show composer</ApexButton>
    </motion.div>
  )
}
