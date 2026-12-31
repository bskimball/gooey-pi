import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { Button } from '@astryxdesign/core/Button'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useId, useMemo, useState } from 'react'
import { designPinGeometry, extractTokens, getNodeEditableText, parseHtmlSource, type DesignPin, type DesignSelection, type HtmlNode } from 'apex-core/design'
import { IconButton } from '@/components/ui'
import { ArrowDown, ArrowUp, Copy, PushPin, Trash } from '../../icons'
import { designStyles } from './design.stylex'

export type DesignSidebarTab = 'style' | 'tokens' | 'layers' | 'pins'

const styles = stylex.create({
  row: { flexWrap: 'wrap', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  element: { fontFamily: 'var(--font-family-code)', fontSize: 12, fontWeight: 600, color: 'var(--apex)' },
  actions: { display: 'flex', gap: 2 },
  selector: { fontSize: 10, fontFamily: 'var(--font-family-code)', color: 'var(--text-tertiary)', wordBreak: 'break-all' },
  warning: { fontSize: 11, color: 'var(--warning)' },
  hint: { fontSize: 12, color: 'var(--text-secondary)', padding: '6px 4px', lineHeight: 1.5 },
  layers: { display: 'flex', flexDirection: 'column', gap: 1 },
  accent: { color: 'var(--apex)' },
  muted: { color: 'var(--text-tertiary)' },
  pinTitle: { overflowWrap: 'anywhere', fontSize: 11, fontWeight: 600, color: 'var(--apex)' },
  pinSelector: { fontSize: 10, color: 'var(--text-tertiary)', wordBreak: 'break-all' },
  field: {
    minWidth: 0,
    '--text-label-size': '11px',
    '--text-label-leading': 'normal',
    '--font-weight-medium': '400',
  },
  input: {
    minWidth: 0,
    '--font-family-body': 'var(--font-family-code)',
    '--text-body-size': '12px',
    ':focus-within': { borderColor: 'var(--apex)' },
  },
  textarea: {
    '--text-body-size': '12px',
    padding: 0,
    resize: 'none',
    minHeight: 46,
  },
  pinAction: { height: 22, paddingInline: 5, fontSize: 11 },
  token: { fontFamily: 'var(--font-family-code)', overflowWrap: 'anywhere' },
  tab: { paddingInline: 0, minWidth: 0 },
  layer: { justifyContent: 'flex-start', height: 'auto', fontWeight: 400 },
  layerLabel: { display: 'flex', alignItems: 'center', gap: 6 },
  nodeAction: { width: 22, height: 22, padding: 0 },
})

function TokenInput({ name, value, onPatchToken }: { name: string; value: string; onPatchToken: DesignInspectorSidebarProps['onPatchToken'] }) {
  const [draft, setDraft] = useState(value)
  const commit = () => {
    if (draft.trim() && draft !== value) onPatchToken(name, draft)
  }
  return (
    <TextInput
      label={name}
      isLabelHidden
      width="100%"
      size="sm"
      value={draft}
      controlXstyle={[designStyles.fieldInput, styles.input]}
      onChange={setDraft}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
    />
  )
}

function toHexColor(raw: string | undefined): string {
  if (!raw) return '#000000'
  const trimmed = raw.trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed)
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]]
      .map((n) =>
        Math.max(0, Math.min(255, Number(n)))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
    return `#${hex}`
  }
  return '#000000'
}

function isColorLike(val: string): boolean {
  return /^(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\()/i.test(val.trim())
}

export interface DesignInspectorSidebarProps {
  activeTab: DesignSidebarTab
  onTabChange(tab: DesignSidebarTab): void
  activeFile: string | null
  html?: string
  snapshot?: boolean
  selection: DesignSelection | null
  pins: DesignPin[]
  onLiveText(nodeId: string, text: string): void
  onCommitText(nodeId: string, text: string): void
  onLiveStyle(nodeId: string, styles: Record<string, string | null>): void
  onCommitStyle(nodeId: string, styles: Record<string, string | null>): void
  onCommitAttr(nodeId: string, attrs: Record<string, string | null>): void
  onPatchToken(name: string, value: string): void
  onSelectLayer(nodeId: string): void
  onDuplicateNode(nodeId: string): void
  onDeleteNode(nodeId: string): void
  onReorderNode(nodeId: string, dir: -1 | 1): void
  onClickPin(pin: DesignPin): void
  onPinSelected(): void
  onUpdatePinNote(id: string, note: string): void
  onRemovePin(id: string): void
  onClearPins(): void
  onSendPinsToChat(): void
}

function layerMatches(node: HtmlNode, html: string, query: string) {
  const id = node.attrs.find((a) => a.name === 'id')?.value ?? ''
  const classes =
    node.attrs
      .find((a) => a.name === 'class')
      ?.value?.split(/\s+/)
      .join(' .') ?? ''
  const label = node.attrs.find((a) => a.name === 'data-apex-label')?.value ?? ''
  const snippet = html.slice(node.openEnd, Math.min(node.end, node.openEnd + 160)).split('<', 1)[0]
  return `<${node.tag}> #${id} .${classes} ${label} ${snippet}`.toLowerCase().includes(query)
}

interface FieldProps {
  selection: DesignSelection
  nodeId: string
  canMutateNode: boolean
  syncDisabled(input: HTMLInputElement | null): void
  label: string
}
type StyleProps = FieldProps & Pick<DesignInspectorSidebarProps, 'onLiveStyle' | 'onCommitStyle'> & { prop: string }

function StyleInput({ label, prop, selection, nodeId, canMutateNode, syncDisabled, onLiveStyle, onCommitStyle }: StyleProps) {
  const [val, setVal] = useState(selection.styles?.[prop] ?? '')
  useEffect(() => {
    setVal(selection.styles?.[prop] ?? '')
  }, [selection.file, nodeId, selection.styles?.[prop]])
  return (
    <TextInput
      label={label}
      size="sm"
      value={val}
      isDisabled={!canMutateNode}
      ref={syncDisabled}
      containerXstyle={[designStyles.fieldRow, styles.field]}
      controlXstyle={[designStyles.fieldInput, styles.input]}
      onChange={(next) => {
        setVal(next)
        if (canMutateNode) onLiveStyle(nodeId, { [prop]: next })
      }}
      onBlur={() => {
        if (canMutateNode) onCommitStyle(nodeId, { [prop]: val })
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && canMutateNode) onCommitStyle(nodeId, { [prop]: val })
      }}
    />
  )
}

function ColorInput({ label, prop, selection, nodeId, canMutateNode, syncDisabled, onLiveStyle, onCommitStyle }: StyleProps) {
  const swatchId = useId()
  const [val, setVal] = useState(selection.styles?.[prop] ?? '')
  useEffect(() => {
    setVal(selection.styles?.[prop] ?? '')
  }, [selection.file, nodeId, selection.styles?.[prop]])
  return (
    <div {...stylex.props(designStyles.fieldRow)}>
      <label htmlFor={swatchId} {...stylex.props(designStyles.fieldLabel)}>
        {label}
      </label>
      <div {...stylex.props(designStyles.colorRow)}>
        {/* Keep the platform color picker alongside the editable CSS value. */}
        <input
          id={swatchId}
          type="color"
          value={toHexColor(val)}
          disabled={!canMutateNode}
          {...stylex.props(designStyles.colorSwatch)}
          onChange={(e) => {
            setVal(e.target.value)
            if (canMutateNode) {
              onLiveStyle(nodeId, { [prop]: e.target.value })
              onCommitStyle(nodeId, { [prop]: e.target.value })
            }
          }}
        />
        <TextInput
          label={label}
          isLabelHidden
          size="sm"
          value={val}
          isDisabled={!canMutateNode}
          ref={syncDisabled}
          width="100%"
          controlXstyle={[designStyles.fieldInput, styles.input]}
          onChange={(next) => {
            setVal(next)
            if (canMutateNode) onLiveStyle(nodeId, { [prop]: next })
          }}
          onBlur={() => {
            if (canMutateNode) onCommitStyle(nodeId, { [prop]: val })
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && canMutateNode) onCommitStyle(nodeId, { [prop]: val })
          }}
        />
      </div>
    </div>
  )
}

function AttrInput({ label, name, selection, nodeId, canMutateNode, syncDisabled, onCommitAttr }: FieldProps & Pick<DesignInspectorSidebarProps, 'onCommitAttr'> & { name: string }) {
  const [val, setVal] = useState(selection.attrs?.[name] ?? '')
  useEffect(() => {
    setVal(selection.attrs?.[name] ?? '')
  }, [selection.file, nodeId, selection.attrs?.[name]])
  return (
    <TextInput
      label={label}
      size="sm"
      value={val}
      isDisabled={!canMutateNode}
      ref={syncDisabled}
      containerXstyle={[designStyles.fieldRow, styles.field]}
      controlXstyle={[designStyles.fieldInput, styles.input]}
      onChange={setVal}
      onBlur={() => {
        if (canMutateNode) onCommitAttr(nodeId, { [name]: val })
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && canMutateNode) onCommitAttr(nodeId, { [name]: val })
      }}
    />
  )
}

export function DesignInspectorSidebar({
  activeTab,
  onTabChange,
  activeFile,
  html,
  snapshot,
  selection,
  pins,
  onLiveText,
  onCommitText,
  onLiveStyle,
  onCommitStyle,
  onCommitAttr,
  onPatchToken,
  onSelectLayer,
  onDuplicateNode,
  onDeleteNode,
  onReorderNode,
  onClickPin,
  onPinSelected,
  onUpdatePinNote,
  onRemovePin,
  onClearPins,
  onSendPinsToChat,
}: DesignInspectorSidebarProps) {
  const tokens = useMemo(() => (html ? extractTokens(html) : []), [html])
  const parsed = useMemo(() => (html ? parseHtmlSource(html) : null), [html])

  const canMutateNode = Boolean(selection && selection.nodeId && !selection.dynamic && !snapshot)
  const nodeId = selection?.nodeId ?? ''

  // Leaf-only full-text lookup from HTML source (never truncated preview text or non-leaf markup).
  const leafText = useMemo(() => (canMutateNode && html && nodeId ? getNodeEditableText(html, nodeId) : { editable: false, text: '' }), [canMutateNode, html, nodeId])
  const [textDraft, setTextDraft] = useState(leafText.text)
  useEffect(() => {
    setTextDraft(leafText.text)
  }, [nodeId, selection?.file, leafText.text])

  const [thisFrame, setThisFrame] = useState(false)
  const [layerQuery, setLayerQuery] = useState('')
  const visiblePins = useMemo(() => pins.map((pin, idx) => ({ pin, idx })).filter(({ pin }) => !thisFrame || pin.file === activeFile), [pins, thisFrame, activeFile])
  const bodyLayers = useMemo(() => {
    if (!parsed) return [] as Array<{ node: HtmlNode; depth: number }>
    const query = layerQuery.trim().toLowerCase()
    const body = parsed.nodes.find((n) => n.tag === 'body')
    const startIds = body ? body.children : parsed.roots
    const flat: Array<{ node: HtmlNode; depth: number }> = []
    const walk = (ids: string[], depth: number) => {
      for (const id of ids) {
        const node = parsed.byId[id]
        if (!node || node.tag === 'script' || node.tag === 'style') continue
        if (flat.length >= 250) return
        if (!query || layerMatches(node, html ?? '', query)) flat.push({ node, depth })
        if (flat.length >= 250) return
        walk(node.children, depth + 1)
      }
    }
    walk(startIds, 0)
    return flat
  }, [parsed, html, layerQuery])

  // Astryx uses aria-disabled and readOnly. Keep non-editable nodes out of native focus and pointer interactions too.
  const syncDisabled = (input: HTMLInputElement | null) => {
    if (input) input.disabled = !canMutateNode
  }
  const fields = { nodeId, canMutateNode, syncDisabled }
  const styleFields = { ...fields, onLiveStyle, onCommitStyle }

  return (
    <aside {...stylex.props(designStyles.sidebar)} aria-label="Design inspector">
      <div {...stylex.props(designStyles.sidebarTabs)} role="tablist">
        {(
          [
            ['style', 'Style'],
            ['tokens', 'Tokens'],
            ['layers', 'Layers'],
            ['pins', 'Pins'],
          ] as const
        ).map(([id, label]) => (
          <Button
            key={id}
            variant="ghost"
            size="sm"
            label={label}
            role="tab"
            aria-selected={activeTab === id}
            xstyle={[designStyles.sidebarTab, styles.tab, activeTab === id && designStyles.sidebarTabActive]}
            onClick={() => onTabChange(id)}
          />
        ))}
      </div>

      <div {...stylex.props(designStyles.sidebarScroll)}>
        {activeTab === 'style' ? (
          selection ? (
            <>
              <div {...stylex.props(designStyles.section)}>
                <div {...stylex.props(styles.row)}>
                  <code {...stylex.props(styles.element)}>
                    &lt;{selection.tag}&gt;{selection.lines ? ` L${selection.lines.start}` : ''}
                  </code>
                  <div {...stylex.props(styles.actions)}>
                    <IconButton size="small" label="Pin note on element" xstyle={[designStyles.toolBtn, styles.nodeAction]} onClick={onPinSelected}>
                      <PushPin size={12} />
                    </IconButton>
                    {canMutateNode ? (
                      <>
                        <IconButton size="small" label="Move up" xstyle={[designStyles.toolBtn, styles.nodeAction]} onClick={() => onReorderNode(nodeId, -1)}>
                          <ArrowUp size={12} />
                        </IconButton>
                        <IconButton size="small" label="Move down" xstyle={[designStyles.toolBtn, styles.nodeAction]} onClick={() => onReorderNode(nodeId, 1)}>
                          <ArrowDown size={12} />
                        </IconButton>
                        <IconButton size="small" label="Duplicate element" xstyle={[designStyles.toolBtn, styles.nodeAction]} onClick={() => onDuplicateNode(nodeId)}>
                          <Copy size={12} />
                        </IconButton>
                        <IconButton size="small" label="Delete element" xstyle={[designStyles.toolBtn, styles.nodeAction, designStyles.menuItemDanger]} onClick={() => onDeleteNode(nodeId)}>
                          <Trash size={12} />
                        </IconButton>
                      </>
                    ) : null}
                  </div>
                </div>
                {snapshot && <div {...stylex.props(styles.hint)}>Snapshot · {selection.text || selection.attrs?.['aria-label'] || selection.tag}</div>}
                <div {...stylex.props(styles.selector)}>{selection.selector}</div>
                {selection.dynamic ? <div {...stylex.props(styles.warning)}>JS-rendered element (inspect &amp; pin to ask agent to edit its script).</div> : null}
              </div>

              {snapshot ? (
                <div {...stylex.props(designStyles.section)}>
                  {selection.rect && <div {...stylex.props(styles.selector)}>
                    ({Math.round(selection.rect.x)}, {Math.round(selection.rect.y)}) · {Math.round(selection.rect.width)}×{Math.round(selection.rect.height)} px
                  </div>}
                  <div {...stylex.props(styles.hint)}>Pin a note to request a change to this control in Apex.</div>
                </div>
              ) : (
                <>
                  {leafText.editable ? (
                    <div {...stylex.props(designStyles.section)}>
                      <div {...stylex.props(designStyles.sectionTitle)}>Text</div>
                      <TextArea
                        label="Text"
                        isLabelHidden
                        size="sm"
                        value={textDraft}
                        rows={2}
                        controlXstyle={[designStyles.pinTextarea, styles.textarea]}
                        onChange={(next) => {
                          setTextDraft(next)
                          onLiveText(nodeId, next)
                        }}
                        onBlur={() => {
                          if (textDraft !== leafText.text) onCommitText(nodeId, textDraft)
                        }}
                      />
                    </div>
                  ) : null}

                  <div {...stylex.props(designStyles.section)}>
                    <div {...stylex.props(designStyles.sectionTitle)}>Layout &amp; Size</div>
                    <div {...stylex.props(designStyles.fieldGrid)}>
                      <StyleInput {...styleFields} selection={selection} label="Width" prop="width" />
                      <StyleInput {...styleFields} selection={selection} label="Height" prop="height" />
                      <StyleInput {...styleFields} selection={selection} label="Display" prop="display" />
                      <StyleInput {...styleFields} selection={selection} label="Gap" prop="gap" />
                      <StyleInput {...styleFields} selection={selection} label="Padding" prop="padding" />
                      <StyleInput {...styleFields} selection={selection} label="Margin" prop="margin" />
                    </div>
                  </div>

                  <div {...stylex.props(designStyles.section)}>
                    <div {...stylex.props(designStyles.sectionTitle)}>Typography</div>
                    <div {...stylex.props(designStyles.fieldGrid)}>
                      <StyleInput {...styleFields} selection={selection} label="Size" prop="font-size" />
                      <StyleInput {...styleFields} selection={selection} label="Weight" prop="font-weight" />
                      <StyleInput {...styleFields} selection={selection} label="Line height" prop="line-height" />
                      <StyleInput {...styleFields} selection={selection} label="Align" prop="text-align" />
                    </div>
                    <StyleInput {...styleFields} selection={selection} label="Font family" prop="font-family" />
                  </div>

                  <div {...stylex.props(designStyles.section)}>
                    <div {...stylex.props(designStyles.sectionTitle)}>Appearance</div>
                    <ColorInput {...styleFields} selection={selection} label="Text color" prop="color" />
                    <ColorInput {...styleFields} selection={selection} label="Background" prop="background-color" />
                    <div {...stylex.props(designStyles.fieldGrid)}>
                      <StyleInput {...styleFields} selection={selection} label="Radius" prop="border-radius" />
                      <StyleInput {...styleFields} selection={selection} label="Opacity" prop="opacity" />
                    </div>
                    <StyleInput {...styleFields} selection={selection} label="Border" prop="border" />
                  </div>

                  <div {...stylex.props(designStyles.section)}>
                    <div {...stylex.props(designStyles.sectionTitle)}>Attributes</div>
                    <AttrInput {...fields} selection={selection} onCommitAttr={onCommitAttr} label="class" name="class" />
                    <AttrInput {...fields} selection={selection} onCommitAttr={onCommitAttr} label="id" name="id" />
                    {selection.tag === 'img' || selection.attrs?.src !== undefined ? <AttrInput {...fields} selection={selection} onCommitAttr={onCommitAttr} label="src" name="src" /> : null}
                    {selection.tag === 'img' || selection.attrs?.alt !== undefined ? <AttrInput {...fields} selection={selection} onCommitAttr={onCommitAttr} label="alt" name="alt" /> : null}
                    {selection.tag === 'a' || selection.attrs?.href !== undefined ? <AttrInput {...fields} selection={selection} onCommitAttr={onCommitAttr} label="href" name="href" /> : null}
                  </div>
                </>
              )}
            </>
          ) : (
            <div {...stylex.props(styles.hint)}>{snapshot ? 'Select a captured control to inspect or pin it.' : 'Select an element to inspect its styles. Double-click text to edit it on the canvas.'}</div>
          )
        ) : null}

        {activeTab === 'tokens' ? (
          snapshot ? <div {...stylex.props(styles.hint)}>Snapshots preserve the original pixels. Select a control to pin feedback.</div> : tokens.length ? (
            <div {...stylex.props(designStyles.section)}>
              <div {...stylex.props(designStyles.sectionTitle)}>:root CSS Custom Properties</div>
              {tokens.map((tok) => (
                <div key={tok.name} {...stylex.props(designStyles.fieldRow)}>
                  <span {...stylex.props(designStyles.fieldLabel, styles.token)}>{tok.name}</span>
                  <div {...stylex.props(designStyles.colorRow)}>
                    {isColorLike(tok.value) ? (
                      <input
                        type="color"
                        aria-label={`${tok.name} color`}
                        value={toHexColor(tok.value)}
                        {...stylex.props(designStyles.colorSwatch)}
                        onChange={(e) => onPatchToken(tok.name, e.target.value)}
                      />
                    ) : null}
                    <TokenInput key={`${tok.name}:${tok.value}`} name={tok.name} value={tok.value} onPatchToken={onPatchToken} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div {...stylex.props(styles.hint)}>
              No <code>:root</code> CSS variables found in {activeFile || 'this artboard'}. Add <code>:root {'{ --accent: #3b5bdb; }'}</code> to edit theme tokens live here.
            </div>
          )
        ) : null}

        {activeTab === 'layers' ? (
          <>
            <TextInput label="Filter layers" isLabelHidden placeholder="Filter layers" size="sm" width="100%" value={layerQuery} onChange={setLayerQuery} />
            {bodyLayers.length ? (
              <div {...stylex.props(styles.layers)}>
                {bodyLayers.map(({ node, depth }) => {
                  const idAttr = node.attrs.find((a) => a.name === 'id')?.value
                  const label = node.attrs.find((a) => a.name === 'data-apex-label')?.value
                  const clsAttr = node.attrs.find((a) => a.name === 'class')?.value
                  const firstCls = clsAttr ? `.${clsAttr.trim().split(/\s+/)[0]}` : ''
                  const isSelected = selection?.nodeId === node.nodeId && selection?.file === activeFile
                  return (
                    <Button
                      key={node.nodeId}
                      variant="ghost"
                      size="sm"
                      label={label || [`<${node.tag}>`, idAttr && `#${idAttr}`, firstCls].filter(Boolean).join(' ')}
                      xstyle={[designStyles.layerItem, styles.layer, isSelected && designStyles.layerItemActive]}
                      style={{ paddingLeft: 6 + Math.min(depth, 8) * 12 }}
                      onClick={() => onSelectLayer(node.nodeId)}
                    >
                      <span {...stylex.props(styles.layerLabel)}>
                        <span>{label || `<${node.tag}>`}</span>
                        {idAttr ? <span {...stylex.props(styles.accent)}>#{idAttr}</span> : null}
                        {firstCls ? <span {...stylex.props(styles.muted)}>{firstCls}</span> : null}
                      </span>
                    </Button>
                  )
                })}
              </div>
            ) : (
              <div {...stylex.props(styles.hint)}>{layerQuery.trim() ? 'No matching layers.' : 'Select an HTML artboard to inspect its DOM layers.'}</div>
            )}
          </>
        ) : null}

        {activeTab === 'pins' ? (
          <>
            <SegmentedControl label="Pin scope" size="sm" layout="fill" value={thisFrame ? 'frame' : 'all'} onChange={(value) => setThisFrame(value === 'frame')}>
              <SegmentedControlItem value="all" label="All frames" />
              <SegmentedControlItem value="frame" label="This frame" />
            </SegmentedControl>
            {visiblePins.length ? (
              <div {...stylex.props(designStyles.section)}>
                <div {...stylex.props(styles.row)}>
                  <span {...stylex.props(designStyles.sectionTitle)}>
                    {visiblePins.length} Pinned Note{visiblePins.length === 1 ? '' : 's'}
                  </span>
                  <div {...stylex.props(styles.actions)}>
                    <Button variant="ghost" size="sm" label={thisFrame ? 'Clear all' : 'Clear'} xstyle={[designStyles.toolBtn, styles.pinAction]} onClick={() => onClearPins()} />
                    <Button
                      variant="ghost"
                      size="sm"
                      label={thisFrame ? 'Send all to chat' : 'Send to chat'}
                      xstyle={[designStyles.toolBtn, designStyles.toolBtnActive, styles.pinAction]}
                      onClick={onSendPinsToChat}
                    />
                  </div>
                </div>
                {visiblePins.map(({ pin, idx }) => (
                  <div key={pin.id} {...stylex.props(designStyles.pinCard)}>
                    <div {...stylex.props(styles.row)}>
                      <Button variant="ghost" size="sm" label={`Jump to pin ${idx + 1}`} xstyle={[styles.pinTitle, styles.pinAction]} onClick={() => onClickPin(pin)}>
                        #{idx + 1} {pin.tag} · {pin.file}
                      </Button>
                      <IconButton size="small" label={`Remove pin ${idx + 1}`} xstyle={[designStyles.toolBtn, styles.nodeAction]} onClick={() => onRemovePin(pin.id)}>
                        <Trash size={12} />
                      </IconButton>
                    </div>
                    <code {...stylex.props(styles.pinSelector)}>{pin.selector}</code>
                    {designPinGeometry(pin).map(line => <div key={line} {...stylex.props(styles.pinSelector)}>{line}</div>)}
                    <TextArea
                      label={`Pin ${idx + 1} note`}
                      isLabelHidden
                      size="sm"
                      value={pin.note}
                      rows={2}
                      controlXstyle={[designStyles.pinTextarea, styles.textarea]}
                      onChange={(next) => onUpdatePinNote(pin.id, next)}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div {...stylex.props(styles.hint)}>
                Choose <strong>Annotate</strong> and click an element to pin feedback for your next message.
              </div>
            )}
          </>
        ) : null}
      </div>
    </aside>
  )
}
