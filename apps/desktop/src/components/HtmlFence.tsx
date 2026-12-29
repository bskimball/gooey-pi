import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { TextArea } from '@astryxdesign/core/TextArea'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as markdownStyles } from 'apex-ui/styles/markdown.stylex'
import { useEffect, useRef } from 'react'
import { useMachine } from '@xstate/react'
import { htmlFenceMachine } from './htmlFenceMachine'
import { PushPin } from './icons'
import { ApexButton } from './ui'
import { interactivePreviewUrl } from 'apex-core/interactive-preview'
import { useInteractiveChat, type InteractiveChatContextValue } from './InteractiveChatContext'

const PREVIEW_LIMIT = 100_000
const PREVIEW_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'">`

const cardStyles = stylex.create({
  controls: { display: 'flex', gap: 8, padding: 8, flexWrap: 'wrap' },
  pinError: { paddingTop: 0, paddingRight: 8, paddingBottom: 8, paddingLeft: 8 },
  feedback: { display: 'flex', flexDirection: 'column', gap: 8, padding: 8 },
  textarea: { display: 'block', width: '100%', minHeight: 64, boxSizing: 'border-box', color: 'inherit', backgroundColor: 'transparent', border: '1px solid var(--border)', borderRadius: 6, padding: 8, resize: 'vertical' },
  submit: { alignSelf: 'flex-start' },
  frameShell: {
    width: '100%',
    height: 320,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--surface-subtle)',
    overflow: 'hidden',
  },
  frameInShell: {
    height: '100%',
    borderWidth: 0,
    borderRadius: 0,
    transition: {
      default: 'opacity 140ms ease-out',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
  },
  frameLoading: {
    opacity: 0,
  },
  enlarged: { height: 640 },
})

export function htmlPreviewDocument(source: string): string {
  return `<!doctype html><html><head>${PREVIEW_POLICY}</head><body>${source}</body></html>`
}

function extractHtmlTitle(source: string): string {
  const titleMatch = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(source)
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim()
  const headingMatch = /<h1[^>]*>([^<]{1,120})<\/h1>/i.exec(source)
  if (headingMatch?.[1]?.trim()) return headingMatch[1].trim()
  return 'Pinned Widget'
}

type Props = { source: string; xstyle?: stylex.StyleXStyles; sourceXstyle?: stylex.StyleXStyles }

export function HtmlFence(props: Props) {
  const chat = useInteractiveChat()
  return <HtmlFenceCard key={JSON.stringify([chat?.sessionKey, props.source])} {...props} chat={chat} />
}

function HtmlFenceCard({ source, xstyle, sourceXstyle, chat }: Props & { chat: InteractiveChatContextValue | null }) {
  const desktopPreview = typeof window !== 'undefined' && Boolean(window.apex)
  const draftKey = chat ? `interactive-html-feedback:${JSON.stringify([chat.sessionKey, source])}` : null
  const [state, send] = useMachine(htmlFenceMachine, { input: { draftKey } })
  const { showSource, expanded, revision, enlarged, frameLoaded, draft, pinError } = state.context
  const status = state.value.feedback
  const pinStatus = state.value.pin
  const frameRef = useRef<HTMLIFrameElement>(null)
  const feedbackEnabled = desktopPreview && Boolean(chat && !chat.disabled)
  const frameVisible = expanded && !showSource
  useEffect(() => {
    if (!frameVisible || frameLoaded) return
    const timer = window.setTimeout(() => send({ type: 'FRAME_LOADED' }), 350)
    return () => window.clearTimeout(timer)
  }, [frameVisible, frameLoaded, revision, send])
  useEffect(() => {
    if (!feedbackEnabled) return
    const receive = (event: MessageEvent<unknown>) => {
      const frameWindow = frameRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      const data = event.data
      if (!data || typeof data !== 'object' || !('type' in data) || data.type !== 'apex:feedback'
        || !('text' in data) || typeof data.text !== 'string' || !data.text.trim() || data.text.length > 4000) return
      send({ type: 'PREPARE', text: data.text })
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [feedbackEnabled, send])
  if (source.length > PREVIEW_LIMIT) {
    return <pre className={`html-preview__source ${stylex.props(transcriptStyles.htmlPreviewSource, sourceXstyle, xstyle).className ?? ''}`} dir="ltr"><code {...stylex.props(markdownStyles.code, markdownStyles.blockCode)}>{source}</code></pre>
  }
  function sendFeedback() {
    if (chat && !chat.disabled) send({ type: 'SUBMIT', deliver: chat.onSendFeedback })
  }
  return <figure className={`html-preview ${stylex.props(transcriptStyles.htmlPreview, xstyle).className ?? ''}`}>
    <div {...stylex.props(cardStyles.controls)}>
      <ApexButton onClick={() => send({ type: 'TOGGLE_EXPANDED' })} aria-expanded={expanded}>{expanded ? 'Collapse' : 'Expand'}</ApexButton>
      <ApexButton onClick={() => send({ type: 'TOGGLE_SOURCE' })}>{showSource ? 'Preview' : 'Source'}</ApexButton>
      <ApexButton onClick={() => send({ type: 'TOGGLE_SIZE' })} aria-pressed={enlarged}>{enlarged ? 'Fit in chat' : 'Enlarge'}</ApexButton>
      <ApexButton onClick={() => send({ type: 'RESET_FRAME' })}>Reset preview</ApexButton>
      {chat?.onPinWidget ? (
        <ApexButton
          icon={<PushPin size={13} />}
          disabled={pinStatus === 'pinning'}
          onClick={() => send({ type: 'PIN', pin: chat.onPinWidget!, title: extractHtmlTitle(source), html: source })}
        >
          {pinStatus === 'pinning' ? 'Pinning…' : pinStatus === 'pinned' ? 'Pinned' : 'Pin as Widget'}
        </ApexButton>
      ) : null}
    </div>
    {pinStatus === 'failed' ? (
      <div {...stylex.props(cardStyles.pinError)}>
        <Banner status="error" role="alert" title={pinError ?? 'Could not pin widget. Try again.'} />
      </div>
    ) : null}
    {frameVisible ? <div {...stylex.props(cardStyles.frameShell, enlarged && cardStyles.enlarged)}><iframe
      ref={frameRef}
      key={revision}
      className={`html-preview__frame ${stylex.props(transcriptStyles.htmlPreviewFrame, cardStyles.frameInShell, !frameLoaded && cardStyles.frameLoading).className ?? ''}`}
      sandbox={desktopPreview ? 'allow-scripts' : ''}
      referrerPolicy="no-referrer"
      src={desktopPreview ? interactivePreviewUrl(source) : undefined}
      srcDoc={desktopPreview ? undefined : htmlPreviewDocument(source)}
      onLoad={() => send({ type: 'FRAME_LOADED' })}
      title="Interactive HTML preview"
    /></div> : null}
    {expanded && showSource ? <pre className={`html-preview__source ${stylex.props(transcriptStyles.htmlPreviewSource, sourceXstyle).className ?? ''}`} dir="ltr"><code {...stylex.props(markdownStyles.code, markdownStyles.blockCode)}>{source}</code></pre> : null}
    {chat ? <div {...stylex.props(cardStyles.feedback)}>
      <TextArea
        label="Feedback"
        controlXstyle={cardStyles.textarea}
        value={draft}
        maxLength={4000}
        isDisabled={status === 'sending'}
        onChange={(text) => send({ type: 'EDIT', text })}
        placeholder="Describe your choice or changes"
      />
      <ApexButton xstyle={cardStyles.submit} disabled={chat.disabled || status === 'sending' || !draft.trim()} onClick={sendFeedback}>{status === 'sending' ? 'Sending…' : 'Send feedback'}</ApexButton>
      {status === 'prepared' ? <span role="status">Preview choice prepared. Review it before sending.</span> : null}
      {status === 'sent' ? <span role="status">Sent to this conversation</span> : null}
      {status === 'failed' ? <Banner status="error" role="alert" title="Could not send feedback. Try again." /> : null}
    </div> : null}
  </figure>
}
