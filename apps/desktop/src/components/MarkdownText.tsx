import * as stylex from '@stylexjs/stylex'
import { motion } from 'motion/react'
import { useInstantMotion } from './ContentMotion'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as markdownStyles } from 'apex-ui/styles/markdown.stylex'
import { Children, cloneElement, createContext, isValidElement, memo, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import type { Components, ExtraProps, UrlTransform } from 'react-markdown'
import { defaultUrlTransform } from 'react-markdown'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { urlAttributes } from 'html-url-attributes'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import { openExternalUrl } from '@/lib/desktop-actions'
import { HtmlFence } from './HtmlFence'
import { MermaidFence } from './MermaidFence'
import { ProjectPreview } from './ProjectPreview'
import { parseProjectPreview } from 'apex-core/interactive-preview'
import { WorkspaceImage } from './WorkspaceImage'
import { markdownImageGalleries } from './markdown-image-galleries'
import { splitStreamingMarkdownBlocks } from './markdown-blocks'
import { ImageCarousel } from './transcript/ImageCarousel'
import { parseRichWidget, RichWidget, StreamingWidgetSkeleton } from 'apex-ui/RichWidgets'
import { useInteractiveChat } from './InteractiveChatContext'

interface MarkdownTextProps {
  text: string
  /** Actively streaming text throttles Markdown re-parses to a coherent committed snapshot. */
  streaming?: boolean
  variant?: 'body' | 'reasoning' | 'note' | 'compact' | 'muted' | 'workOrder' | 'prompt' | 'report'
}

export const MarkdownScopeContext = createContext<'default' | 'specialist' | 'specialist-assistant'>('default')

const MarkdownRenderContext = createContext<{ streaming: boolean; streamed?: boolean; instant?: boolean; revealFrom?: number; unclosedFenceStartLine: number | null; variant: NonNullable<MarkdownTextProps['variant']>; specialist: boolean; assistant: boolean }>({ streaming: false, unclosedFenceStartLine: null, variant: 'body', specialist: false, assistant: false })

async function openMarkdownLink(event: MouseEvent<HTMLAnchorElement>, href: string): Promise<string | null> {
  event.preventDefault()
  if (href.startsWith('#')) {
    try { document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: 'start' }) } catch { /* malformed fragment */ }
    return null
  }
  if (window.apex) return openExternalUrl(window.apex.app, href)
  if (/^file:/i.test(href)) return 'Open this file from the desktop app.'
  window.open(href, '_blank', 'noopener,noreferrer')
  return null
}

function MarkdownLink({ href, children, ...props }: ComponentProps<'a'>) {
  const [failure, setFailure] = useState<string | null>(null)
  if (!href || !/^(https?:|mailto:|file:|#)/i.test(href)) {
    return <span className={`markdown-link-unsupported ${stylex.props(transcriptStyles.markdownLinkUnsupported).className ?? ""}`} title={href ? `Project-relative link: ${href}` : undefined}>{children}</span>
  }
  return <>
    <a {...props} className={[props.className, stylex.props(markdownStyles.link).className].filter(Boolean).join(' ')} href={href} rel="noreferrer" onClick={(event) => { void openMarkdownLink(event, href).then(setFailure) }}><bdi {...stylex.props(markdownStyles.linkText)}>{children}</bdi></a>
    {failure ? <span role="alert"> {failure}</span> : null}
  </>
}

const markdownUrlTransform: UrlTransform = (url, key, node) => {
  if (/^file:/i.test(url)) return url
  if (node.tagName === 'img' && key === 'src') {
    // remark encodes Windows separators before the URL transform runs.
    if (/^[a-z]:(?:[\\/]|%5c)/i.test(url)) return url.replace(/%5c|\\/gi, '/')
    if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(url)) return url
  }
  return defaultUrlTransform(url)
}

/**
 * Each block resolves its own base direction from its first strong character.
 * The browser skips descendants that carry their own `dir`, so a paragraph
 * opening with LTR code still lays out RTL prose correctly.
 */
function fenceSource(children: ReactNode, languages: readonly string[]): string | undefined {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return undefined
  const language = /language-([\w-]+)/.exec(children.props.className ?? '')?.[1]
  if (!language || !languages.includes(language)) return undefined
  const body = children.props.children
  return typeof body === 'string' ? body : undefined
}

type MarkdownAstNode = { type: string; tagName?: string; value?: string; data?: Record<string, unknown>; children?: MarkdownAstNode[] }

const COMPACT_TABLE_COLUMN_MAX_CHARS = 18

function markdownNodeTextLength(node: MarkdownAstNode): number {
  let text = ''
  const walk = (current: MarkdownAstNode) => {
    if (current.type === 'text' && typeof current.value === 'string') {
      text += current.value
      return
    }
    if (!current.children) return
    for (const child of current.children) walk(child)
  }
  walk(node)
  return text.replace(/\s+/g, ' ').trim().length
}

function collectTableRows(table: MarkdownAstNode): MarkdownAstNode[] {
  const rows: MarkdownAstNode[] = []
  for (const child of table.children ?? []) {
    if (child.type !== 'element') continue
    if (child.tagName === 'tr') rows.push(child)
    else if (child.tagName === 'thead' || child.tagName === 'tbody' || child.tagName === 'tfoot') {
      for (const row of child.children ?? []) {
        if (row.type === 'element' && row.tagName === 'tr') rows.push(row)
      }
    }
  }
  return rows
}

function annotateTableColumns(node: MarkdownAstNode): void {
  if (node.type === 'element' && node.tagName === 'table') {
    const rows = collectTableRows(node)
    const rowCells = rows.map((row) =>
      (row.children ?? []).filter((cell) => cell.type === 'element' && (cell.tagName === 'th' || cell.tagName === 'td')),
    )
    const maxLengths: number[] = []
    for (const cells of rowCells) {
      for (let i = 0; i < cells.length; i += 1) {
        const length = markdownNodeTextLength(cells[i])
        if (length > (maxLengths[i] ?? 0)) maxLengths[i] = length
      }
    }
    for (const cells of rowCells) {
      for (let i = 0; i < cells.length; i += 1) {
        const maxLength = maxLengths[i] ?? 0
        if (maxLength === 0) continue
        const tableColSize = maxLength <= COMPACT_TABLE_COLUMN_MAX_CHARS ? 'compact' : 'wide'
        cells[i].data = { ...cells[i].data, tableColSize }
      }
    }
    return
  }
  for (const child of node.children ?? []) annotateTableColumns(child)
}

function markdownTableColumns() {
  return (tree: { children: MarkdownAstNode[] }) => {
    for (const child of tree.children) annotateTableColumns(child)
  }
}

function createMarkdownEdges(isFirst: boolean, isLast: boolean) {
  return function markdownEdges() {
    return (tree: { children: MarkdownAstNode[] }) => {
      const blocks = tree.children.filter((node) => node.type === 'element')
      if (isFirst) {
        const first = blocks[0]
        if (first) first.data = { ...first.data, proseFirst: true }
      }
      if (!isLast) return
      const last = blocks.at(-1)
      if (!last) return
      last.data = { ...last.data, proseLast: true }
      let cursor: MarkdownAstNode | undefined = last
      if (last.tagName === 'ul' || last.tagName === 'ol') cursor = last.children?.filter((node) => node.tagName === 'li').at(-1)
      else if (['pre', 'table', 'hr'].includes(last.tagName ?? '')) cursor = undefined
      if (cursor) cursor.data = { ...cursor.data, proseCursor: true }
    }
  }
}

function createMarkdownProcessor(first: boolean, last: boolean) {
  return unified()
    .data('fromMarkdownExtensions', [{
      exit: {
        resourceDestinationString(token) {
          const decoded = this.resume()
          const node = this.stack.at(-1)
          if (node?.type !== 'image' && node?.type !== 'link') return
          // Read the original token before Markdown escapes consume separators like "\.".
          const raw = this.sliceSerialize(token)
          node.url = node.type === 'image' && /^[a-z]:\\/i.test(raw) ? raw.replaceAll('\\', '/') : decoded
        },
      },
    }])
    .use(remarkParse)
    .use(remarkGfm)
    // Keep raw nodes through gallery grouping as react-markdown does, then drop them before JSX.
    .use(remarkRehype, { allowDangerousHtml: true })
    .use([markdownImageGalleries, markdownTableColumns, createMarkdownEdges(first, last)])
    .freeze()
}

const fullProcessor = createMarkdownProcessor(true, true)
const frozenFirstProcessor = createMarkdownProcessor(true, false)
const frozenMiddleProcessor = createMarkdownProcessor(false, false)
const activeTailProcessor = createMarkdownProcessor(false, true)

function renderMarkdown(text: string, processor: typeof fullProcessor) {
  const tree = processor.runSync(processor.parse(text))
  // Match react-markdown's skipHtml and URL policy for every supported HTML attribute.
  visit(tree, (node, index, parent) => {
    if (node.type === 'raw' && parent && index !== undefined) {
      parent.children.splice(index, 1)
      return index
    }
    if (node.type !== 'element') return
    for (const key of Object.keys(node.properties)) {
      if (!Object.hasOwn(urlAttributes, key)) continue
      const tags = urlAttributes[key]
      if (tags === null || tags?.includes(node.tagName)) {
        node.properties[key] = markdownUrlTransform(String(node.properties[key] || ''), key, node)
      }
    }
  })
  return toJsxRuntime(tree, {
    Fragment, jsx, jsxs, components: markdownComponents, ignoreInvalidStyle: true, passKeys: true, passNode: true,
  })
}

type MarkdownBlockTag = 'p' | 'blockquote' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6' | 'ul' | 'ol' | 'li' | 'pre' | 'table' | 'td' | 'th' | 'hr' | 'strong'

function useMarkdownStyles(Tag: MarkdownBlockTag, node?: ExtraProps['node']): stylex.StyleXStyles {
  const rendering = useContext(MarkdownRenderContext)
  const block = ['p', 'ul', 'ol', 'blockquote', 'pre', 'table'].includes(Tag)
  const heading = ['h1', 'h2', 'h3', 'h4'].includes(Tag)
  const anyHeading = heading || Tag === 'h5' || Tag === 'h6'
  const reasoning = rendering.variant === 'reasoning'
  const workOrder = rendering.variant === 'workOrder'
  return [
    block && markdownStyles.block,
    Tag === 'p' && markdownStyles.paragraph,
    heading && markdownStyles.heading,
    Tag === 'h1' && markdownStyles.h1,
    Tag === 'h2' && markdownStyles.h2,
    (Tag === 'h3' || Tag === 'h4') && markdownStyles.h3,
    (Tag === 'ul' || Tag === 'ol') && markdownStyles.list,
    Tag === 'li' && markdownStyles.item,
    Tag === 'blockquote' && markdownStyles.quote,
    Tag === 'pre' && markdownStyles.pre,
    Tag === 'table' && markdownStyles.tableWrap,
    (Tag === 'td' || Tag === 'th') && markdownStyles.cell,
    (Tag === 'td' || Tag === 'th') && node?.data && 'tableColSize' in node.data && node.data.tableColSize === 'compact' && markdownStyles.compactCell,
    (Tag === 'td' || Tag === 'th') && node?.data && 'tableColSize' in node.data && node.data.tableColSize === 'wide' && markdownStyles.wideCell,
    Tag === 'th' && markdownStyles.headerCell,
    Tag === 'hr' && markdownStyles.rule,
    rendering.streamed && (Tag === 'p' || heading) && markdownStyles.streamingText,
    reasoning && block && Tag !== 'table' && markdownStyles.reasoningBlock,
    reasoning && anyHeading && markdownStyles.reasoningHeading,
    reasoning && Tag === 'strong' && markdownStyles.reasoningStrong,
    rendering.assistant && block && markdownStyles.specialistBlock,
    workOrder && block && markdownStyles.specialistUserBlock,
    workOrder && heading && markdownStyles.specialistUserHeading,
    workOrder && Tag === 'pre' && markdownStyles.specialistUserPre,
    rendering.specialist && (Tag === 'pre' || Tag === 'table') && markdownStyles.specialistScroll,
    node?.data && 'proseFirst' in node.data && node.data.proseFirst === true && markdownStyles.firstBlock,
    node?.data && 'proseLast' in node.data && node.data.proseLast === true && markdownStyles.lastBlock,
    rendering.streaming && rendering.variant === 'body' && node?.data && 'proseCursor' in node.data && node.data.proseCursor === true && [markdownStyles.cursor, !rendering.instant && markdownStyles.cursorMotion],
  ]
}

const graphemes = new Intl.Segmenter()

// Keep the already-rendered prefix and Markdown elements in place. Only plain text
// at the current parse boundary gets a transient span, never one span per token.
function revealAppend(children: ReactNode, node: ExtraProps['node'], from: number) {
  const reveal = (child: ReactNode, index: number) => {
    if (typeof child !== 'string') return child
    const leaf = node?.children[index]
    const start = leaf?.position?.start.offset
    const end = leaf?.position?.end.offset
    if (leaf?.type !== 'text' || start == null || end == null || end <= from || end - start !== child.length || leaf.value !== child) return child
    const cut = Math.max(0, from - start)
    const suffix = child.slice(cut)
    // Leave joined glyphs intact when a chunk begins inside a grapheme.
    if (!suffix.trim() || (cut > 0 && graphemes.segment(child).containing(cut)?.index !== cut)) return child
    return (
      <Fragment key={index}>
        {child.slice(0, cut)}
        <motion.span
          key={from}
          initial={{ opacity: 0.24 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
        >{suffix}</motion.span>
      </Fragment>
    )
  }
  return Array.isArray(children) ? children.map(reveal) : reveal(children, 0)
}

function MarkdownBlock({ as: Tag, node, className, children, ...props }: HTMLAttributes<HTMLElement> & ExtraProps & { as: MarkdownBlockTag }) {
  const applied = stylex.props(useMarkdownStyles(Tag, node))
  const { revealFrom } = useContext(MarkdownRenderContext)
  const direction = Tag === 'pre' ? 'ltr' : 'auto'
  const preserveDirection = Tag === 'table' || Tag === 'hr' || Tag === 'strong'
  return <Tag {...props} className={[className, applied.className].filter(Boolean).join(' ')} dir={preserveDirection ? undefined : direction}>
    {revealFrom !== undefined && (Tag === 'p' || Tag === 'li' || Tag === 'strong' || /^h[1-6]$/.test(Tag))
      ? revealAppend(children, node, revealFrom) : children}
  </Tag>
}

function MarkdownTable({ node, className, ...props }: ComponentProps<'table'> & ExtraProps) {
  const wrapApplied = stylex.props(useMarkdownStyles('table', node))
  const tableApplied = stylex.props(markdownStyles.table)
  return (
    <div className={wrapApplied.className}>
      <table {...props} className={[className, tableApplied.className].filter(Boolean).join(' ')} />
    </div>
  )
}

function MarkdownCode({ node: _node, block = false, className, ...props }: ComponentProps<'code'> & ExtraProps & { block?: boolean }) {
  return <code {...props} className={[className, stylex.props(markdownStyles.code, block && markdownStyles.blockCode).className].filter(Boolean).join(' ')} dir="ltr" />
}

function MarkdownPre({ node, children, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const rendering = useContext(MarkdownRenderContext)
  const chat = useInteractiveChat()
  const sourceXstyle = useMarkdownStyles('pre')
  const source = fenceSource(children, ['html', 'htm'])
  const mermaidSource = fenceSource(children, ['mermaid'])
  const projectSource = fenceSource(children, ['apex-preview'])
  const widgetSource = fenceSource(children, ['apex-ui', 'apex-widget'])
  const project = projectSource === undefined ? null : parseProjectPreview(projectSource)
  if (project) return <ProjectPreview key={project.url} preview={project} />
  if (widgetSource !== undefined) {
    const widget = parseRichWidget(widgetSource)
    if (widget) return <RichWidget widget={widget} onAction={chat?.onSendFeedback} actionsDisabled={chat?.disabled} />
    if (rendering.streaming) return <StreamingWidgetSkeleton />
  }
  const startLine = node?.position?.start?.line
  const isUnclosedStreamingFence =
    rendering.streaming &&
    rendering.unclosedFenceStartLine !== null &&
    (startLine === rendering.unclosedFenceStartLine ||
      (startLine === undefined && Boolean(node?.data && 'proseLast' in node.data && node.data.proseLast === true)))
  const edgeXstyle = [
    node?.data && 'proseFirst' in node.data && node.data.proseFirst === true && markdownStyles.firstBlock,
    node?.data && 'proseLast' in node.data && node.data.proseLast === true && markdownStyles.lastBlock,
  ]
  if (mermaidSource !== undefined) {
    if (isUnclosedStreamingFence) return <StreamingWidgetSkeleton label="Rendering diagram…" />
    return <MermaidFence source={mermaidSource} sourceXstyle={sourceXstyle} xstyle={edgeXstyle} />
  }
  if (source !== undefined) {
    if (isUnclosedStreamingFence) return <StreamingWidgetSkeleton label="Rendering HTML preview…" />
    return <HtmlFence source={source} sourceXstyle={sourceXstyle} xstyle={edgeXstyle} />
  }
  return <MarkdownBlock {...props} node={node} as="pre">{isValidElement<{ block?: boolean }>(children) ? cloneElement(children, { block: true }) : children}</MarkdownBlock>
}

const markdownComponents: Components = {
  figure: ({ children }) => <ImageCarousel>{Children.toArray(children)}</ImageCarousel>,
  a: ({ node: _node, ...props }) => <MarkdownLink {...props} />,
  blockquote: (props) => <MarkdownBlock {...props} as="blockquote" />,
  code: MarkdownCode,
  h1: (props) => <MarkdownBlock {...props} as="h1" />,
  h2: (props) => <MarkdownBlock {...props} as="h2" />,
  h3: (props) => <MarkdownBlock {...props} as="h3" />,
  h4: (props) => <MarkdownBlock {...props} as="h4" />,
  h5: (props) => <MarkdownBlock {...props} as="h5" />,
  h6: (props) => <MarkdownBlock {...props} as="h6" />,
  img: ({ node: _node, ...props }) => <WorkspaceImage {...props} />,
  li: (props) => <MarkdownBlock {...props} as="li" />,
  ol: (props) => <MarkdownBlock {...props} as="ol" />,
  p: (props) => <MarkdownBlock {...props} as="p" />,
  pre: MarkdownPre,
  table: MarkdownTable,
  td: (props) => <MarkdownBlock {...props} as="td" />,
  th: (props) => <MarkdownBlock {...props} as="th" />,
  ul: (props) => <MarkdownBlock {...props} as="ul" />,
  hr: (props) => <MarkdownBlock {...props} as="hr" />,
  strong: (props) => <MarkdownBlock {...props} as="strong" />,
}

export const STREAMING_PARSE_INTERVAL_MS = 100

const INCOMPLETE_BLOCK_MARKER_LINE =
  /[ \t]*(?:(?:[-=*+_][ \t]*)+|(?:\d+[.)]|#{1,6}|(?:>[ \t]*)+)[ \t]*|`{3}[ \t]*[^\n`]*|`{1,2}[ \t]*|~{3}[ \t]*[^\n~]*|~{1,2}[ \t]*)[ \t]*\r?\n?$/
const INCOMPLETE_TRAILING_BLOCK_LINE = new RegExp(`(?:\\r?\\n${INCOMPLETE_BLOCK_MARKER_LINE.source})+$`)
const INCOMPLETE_INITIAL_BLOCK_LINE = new RegExp(`^${INCOMPLETE_BLOCK_MARKER_LINE.source}`)

const OPEN_FENCE_LINE = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+][ \t]+|\d+[.)][ \t]+)?(`{3,}|~{3,})(.*)$/
const CLOSE_FENCE_LINE = /^(?:[ \t]*>[ \t]?)*[ \t]*(`{3,}|~{3,})[ \t]*$/

/**
 * Returns the 1-based start line of an unclosed fenced code block at the end of `text`,
 * or `null` when every fence is closed. Used to avoid mounting/reloading live HTML
 * preview iframes while a fence is still streaming in.
 */
export function unclosedTrailingFenceStartLine(text: string): number | null {
  if (!text.includes('```') && !text.includes('~~~')) return null
  const lines = text.split(/\r?\n/)
  let open: { char: string; len: number; startLine: number } | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!open) {
      const match = OPEN_FENCE_LINE.exec(line)
      if (!match) continue
      const marker = match[1]
      const info = match[2]
      if (marker[0] === '`' && info.includes('`')) continue
      open = { char: marker[0], len: marker.length, startLine: i + 1 }
    } else {
      const match = CLOSE_FENCE_LINE.exec(line)
      if (match && match[1][0] === open.char && match[1].length >= open.len) {
        open = null
      }
    }
  }
  return open?.startLine ?? null
}

/**
 * Holds back an incomplete trailing block-syntax line (such as a bare `-` Setext
 * underline / list marker, `### ` heading prefix, or half-typed code fence)
 * while streaming so CommonMark does not briefly promote the previous paragraph
 * into an `<h2>`, flash an `<hr>`, or add/remove a phantom code-fence line.
 */
export function stabilizeStreamingMarkdown(text: string): string {
  if (!text) return text
  const trimmed = text.replace(INCOMPLETE_TRAILING_BLOCK_LINE, '')
  if (trimmed !== text) return trimmed
  return INCOMPLETE_INITIAL_BLOCK_LINE.test(text) ? '' : text
}

export interface StreamingParseState {
  /** How much of the text is committed to the Markdown parser. */
  boundary: number
  lastParseAt: number
}

/**
 * Decides how much of a streaming message to hand to the Markdown parser: the
 * boundary advances at most every STREAMING_PARSE_INTERVAL_MS, including for
 * newline-heavy code and lists. Keep the previous coherent snapshot visible
 * between parses. Shrinking/replacing text and the final render can flush immediately.
 */
export function advanceStreamingParse(
  state: StreamingParseState,
  textLength: number,
  now: number,
): { state: StreamingParseState; delayMs?: number } {
  if (state.boundary >= textLength) {
    return state.boundary === textLength ? { state } : { state: { boundary: textLength, lastParseAt: now } }
  }
  const elapsed = now - state.lastParseAt
  if (elapsed >= STREAMING_PARSE_INTERVAL_MS) {
    return { state: { boundary: textLength, lastParseAt: now } }
  }
  return { state, delayMs: STREAMING_PARSE_INTERVAL_MS - elapsed }
}

const FrozenMarkdownBlock = memo(function FrozenMarkdownBlock({ block, isFirst }: { block: string; isFirst: boolean }) {
  return renderMarkdown(block, isFirst ? frozenFirstProcessor : frozenMiddleProcessor)
})

/** Render model-authored Markdown without enabling raw HTML or remote images. */
export const MarkdownText = memo(function MarkdownText({ text, streaming = false, variant = 'body' }: MarkdownTextProps) {
  const parseStateRef = useRef<StreamingParseState | null>(null)
  const [commit, setCommit] = useState<{ source: string; from?: number }>({ source: text })
  const [wasStreaming, setWasStreaming] = useState(streaming)

  useEffect(() => {
    if (streaming) setWasStreaming(true)
    const current = parseStateRef.current
    // The initial render already parsed the full text. Count it toward the throttle.
    if (!streaming || !current) {
      parseStateRef.current = { boundary: text.length, lastParseAt: Date.now() }
      setCommit(previous => previous.source === text && previous.from === undefined ? previous : { source: text })
      return
    }
    const decide = (): number | undefined => {
      const result = advanceStreamingParse(current, text.length, Date.now())
      if (result.state !== current) {
        parseStateRef.current = result.state
        setCommit(({ source }) => ({
          source: text,
          from: text.length > source.length && text.startsWith(source) ? source.length : undefined,
        }))
      }
      return result.delayMs
    }
    const delayMs = decide()
    if (delayMs === undefined) return
    const timer = window.setTimeout(() => { decide() }, delayMs)
    return () => window.clearTimeout(timer)
  }, [streaming, text])

  const boundary = streaming ? Math.min(commit.source.length, text.length) : text.length
  const committedText = boundary === text.length ? text : text.slice(0, boundary)
  return <CommittedMarkdown text={committedText} streaming={streaming} variant={variant} wasStreaming={wasStreaming} revealFrom={streaming && committedText === commit.source ? commit.from : undefined} />
})

// Between parses, skip both the Markdown transforms and reconciliation of all frozen blocks.
const CommittedMarkdown = memo(function CommittedMarkdown({ text, streaming, variant, wasStreaming, revealFrom }: Required<MarkdownTextProps> & { wasStreaming: boolean; revealFrom?: number }) {
  const scope = useContext(MarkdownScopeContext)
  const instant = useInstantMotion()
  const parsedText = streaming ? stabilizeStreamingMarkdown(text) : text
  const splitBlocks = useMemo(
    () => (streaming || wasStreaming ? splitStreamingMarkdownBlocks(parsedText) : null),
    [streaming, wasStreaming, parsedText],
  )
  const hasFrozenBlocks = Boolean(splitBlocks && splitBlocks.frozen.length > 0)
  const activeText = hasFrozenBlocks ? splitBlocks!.active : parsedText
  const unclosedFenceStartLine = streaming ? unclosedTrailingFenceStartLine(activeText) : null
  // A completed paragraph keeps its wrapping when the stream finishes. Only the
  // active block subscribes to the cursor and the latest batch of text.
  const frozenRendering = useMemo(
    () => ({ streaming: false, streamed: wasStreaming, unclosedFenceStartLine: null, variant, specialist: scope !== 'default', assistant: scope === 'specialist-assistant' }),
    [wasStreaming, variant, scope],
  )
  const localStart = instant || revealFrom === undefined ? undefined : Math.max(0, revealFrom - (parsedText.length - activeText.length))
  const rendering = useMemo(
    () => streaming ? { ...frozenRendering, streaming, instant, unclosedFenceStartLine, revealFrom: localStart } : frozenRendering,
    [frozenRendering, streaming, instant, unclosedFenceStartLine, localStart],
  )
  // Keep the committed Markdown subtree intact between parses. Rendering the
  // unparsed suffix as a sibling block makes punctuation and partial words
  // jump onto separate lines while tokens are still arriving.
  const activeMarkdown = useMemo(
    () => renderMarkdown(activeText, hasFrozenBlocks ? activeTailProcessor : fullProcessor),
    [activeText, hasFrozenBlocks],
  )
  const applied = stylex.props(
    transcriptStyles.prose,
    streaming && markdownStyles.tightRoot,
    variant === 'reasoning' && markdownStyles.reasoningRoot,
    variant === 'compact' && markdownStyles.compactRoot,
    variant === 'note' && markdownStyles.noteRoot,
    variant === 'muted' && markdownStyles.mutedRoot,
    rendering.assistant && markdownStyles.specialistRoot,
    variant === 'workOrder' && markdownStyles.specialistUserRoot,
    variant === 'prompt' && markdownStyles.promptRoot,
    variant === 'report' && markdownStyles.reportRoot,
    rendering.specialist && variant === 'note' && markdownStyles.specialistNoteRoot,
    rendering.specialist && variant === 'reasoning' && markdownStyles.specialistReasoningRoot,
  )
  return (
    <div className={[streaming ? 'prose is-streaming' : 'prose', applied.className].filter(Boolean).join(' ')}>
      {hasFrozenBlocks ? (
        <MarkdownRenderContext.Provider value={frozenRendering}>
          {splitBlocks!.frozen.map((block, index) => (
            <FrozenMarkdownBlock key={index} block={block} isFirst={index === 0} />
          ))}
        </MarkdownRenderContext.Provider>
      ) : null}
      <MarkdownRenderContext.Provider value={rendering}>
        {activeMarkdown}
      </MarkdownRenderContext.Provider>
    </div>
  )
})
