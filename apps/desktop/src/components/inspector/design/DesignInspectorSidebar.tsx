import * as stylex from '@stylexjs/stylex'
import { useEffect, useMemo, useState } from 'react'
import {
  extractTokens,
  getNodeEditableText,
  parseHtmlSource,
  type DesignPin,
  type DesignSelection,
  type HtmlNode,
} from 'apex-core/design'
import { ArrowDown, ArrowUp, Copy, PushPin, Trash } from '../../icons'
import { designStyles } from './design.stylex'

export type DesignSidebarTab = 'style' | 'tokens' | 'layers' | 'pins'

function toHexColor(raw: string | undefined): string {
  if (!raw) return '#000000'
  const trimmed = raw.trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed)
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('')
    return `#${hex}`
  }
  return '#000000'
}

function isColorLike(val: string): boolean {
  return /^(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\(|oklch\()/i.test(val.trim())
}

export interface DesignInspectorSidebarProps {
  width: number
  activeTab: DesignSidebarTab
  onTabChange(tab: DesignSidebarTab): void
  activeFile: string | null
  html?: string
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
  onPinSelected(): void
  onUpdatePinNote(id: string, note: string): void
  onRemovePin(id: string): void
  onClearPins(): void
  onSendPinsToChat(): void
}

export function DesignInspectorSidebar({
  width,
  activeTab,
  onTabChange,
  activeFile,
  html,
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
  onPinSelected,
  onUpdatePinNote,
  onRemovePin,
  onClearPins,
  onSendPinsToChat,
}: DesignInspectorSidebarProps) {
  const tokens = useMemo(() => (html ? extractTokens(html) : []), [html])
  const parsed = useMemo(() => (html ? parseHtmlSource(html) : null), [html])

  const canMutateNode = Boolean(selection && selection.nodeId && !selection.dynamic)
  const nodeId = selection?.nodeId ?? ''

  // Leaf-only full-text lookup from HTML source (never truncated preview text or non-leaf markup).
  const leafText = useMemo(
    () => (canMutateNode && html && nodeId ? getNodeEditableText(html, nodeId) : { editable: false, text: '' }),
    [canMutateNode, html, nodeId],
  )
  const [textDraft, setTextDraft] = useState(leafText.text)
  useEffect(() => { setTextDraft(leafText.text) }, [nodeId, selection?.file, leafText.text])

  const bodyLayers = useMemo(() => {
    if (!parsed) return [] as Array<{ node: HtmlNode; depth: number }>
    const body = parsed.nodes.find((n) => n.tag === 'body')
    const startIds = body ? body.children : parsed.roots
    const flat: Array<{ node: HtmlNode; depth: number }> = []
    const walk = (ids: string[], depth: number) => {
      for (const id of ids) {
        const node = parsed.byId[id]
        if (!node || node.tag === 'script' || node.tag === 'style') continue
        flat.push({ node, depth })
        if (flat.length >= 250) return
        walk(node.children, depth + 1)
      }
    }
    walk(startIds, 0)
    return flat
  }, [parsed])

  const styleVal = (prop: string) => selection?.styles?.[prop] ?? ''
  const attrVal = (name: string) => selection?.attrs?.[name] ?? ''

  const StyleInput = ({ label, prop, placeholder }: { label: string; prop: string; placeholder?: string }) => {
    const [val, setVal] = useState(styleVal(prop))
    useEffect(() => { setVal(styleVal(prop)) }, [nodeId, selection?.styles?.[prop]])
    return (
      <label {...stylex.props(designStyles.fieldRow)}>
        <span {...stylex.props(designStyles.fieldLabel)}>{label}</span>
        <input
          type="text"
          value={val}
          disabled={!canMutateNode}
          placeholder={placeholder}
          {...stylex.props(designStyles.fieldInput)}
          onChange={(e) => {
            setVal(e.target.value)
            if (canMutateNode) onLiveStyle(nodeId, { [prop]: e.target.value })
          }}
          onBlur={() => { if (canMutateNode) onCommitStyle(nodeId, { [prop]: val }) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && canMutateNode) onCommitStyle(nodeId, { [prop]: val }) }}
        />
      </label>
    )
  }

  const ColorInput = ({ label, prop }: { label: string; prop: string }) => {
    const [val, setVal] = useState(styleVal(prop))
    useEffect(() => { setVal(styleVal(prop)) }, [nodeId, selection?.styles?.[prop]])
    return (
      <label {...stylex.props(designStyles.fieldRow)}>
        <span {...stylex.props(designStyles.fieldLabel)}>{label}</span>
        <div {...stylex.props(designStyles.colorRow)}>
          <input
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
          <input
            type="text"
            value={val}
            disabled={!canMutateNode}
            {...stylex.props(designStyles.fieldInput)}
            onChange={(e) => {
              setVal(e.target.value)
              if (canMutateNode) onLiveStyle(nodeId, { [prop]: e.target.value })
            }}
            onBlur={() => { if (canMutateNode) onCommitStyle(nodeId, { [prop]: val }) }}
            onKeyDown={(e) => { if (e.key === 'Enter' && canMutateNode) onCommitStyle(nodeId, { [prop]: val }) }}
          />
        </div>
      </label>
    )
  }

  const AttrInput = ({ label, name }: { label: string; name: string }) => {
    const [val, setVal] = useState(attrVal(name))
    useEffect(() => { setVal(attrVal(name)) }, [nodeId, selection?.attrs?.[name]])
    return (
      <label {...stylex.props(designStyles.fieldRow)}>
        <span {...stylex.props(designStyles.fieldLabel)}>{label}</span>
        <input
          type="text"
          value={val}
          disabled={!canMutateNode}
          {...stylex.props(designStyles.fieldInput)}
          onChange={(e) => setVal(e.target.value)}
          onBlur={() => { if (canMutateNode) onCommitAttr(nodeId, { [name]: val }) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && canMutateNode) onCommitAttr(nodeId, { [name]: val }) }}
        />
      </label>
    )
  }

  return (
    <aside {...stylex.props(designStyles.sidebar)} style={{ width }} aria-label="Design inspector">
      <div {...stylex.props(designStyles.sidebarTabs)} role="tablist">
        {([
          ['style', 'Style'],
          ['tokens', `Tokens${tokens.length ? ` (${tokens.length})` : ''}`],
          ['layers', 'Layers'],
          ['pins', `Pins${pins.length ? ` (${pins.length})` : ''}`],
        ] as Array<[DesignSidebarTab, string]>).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            {...stylex.props(designStyles.sidebarTab, activeTab === id && designStyles.sidebarTabActive)}
            onClick={() => onTabChange(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div {...stylex.props(designStyles.sidebarScroll)}>
        {activeTab === 'style' ? (
          selection ? (
            <>
              <div {...stylex.props(designStyles.section)}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <code style={{ fontFamily: 'var(--font-family-code)', fontSize: 12, fontWeight: 600, color: 'var(--apex)' }}>
                    &lt;{selection.tag}&gt;{selection.lines ? ` L${selection.lines.start}` : ''}
                  </code>
                  <div style={{ display: 'flex', gap: 2 }}>
                    <button type="button" title="Pin note on element" {...stylex.props(designStyles.toolBtn)} style={{ height: 22, padding: '0 5px' }} onClick={onPinSelected}><PushPin size={12} /></button>
                    {canMutateNode ? (
                      <>
                        <button type="button" title="Move up" {...stylex.props(designStyles.toolBtn)} style={{ height: 22, padding: '0 4px' }} onClick={() => onReorderNode(nodeId, -1)}><ArrowUp size={12} /></button>
                        <button type="button" title="Move down" {...stylex.props(designStyles.toolBtn)} style={{ height: 22, padding: '0 4px' }} onClick={() => onReorderNode(nodeId, 1)}><ArrowDown size={12} /></button>
                        <button type="button" title="Duplicate element" {...stylex.props(designStyles.toolBtn)} style={{ height: 22, padding: '0 4px' }} onClick={() => onDuplicateNode(nodeId)}><Copy size={12} /></button>
                        <button type="button" title="Delete element" {...stylex.props(designStyles.toolBtn, designStyles.menuItemDanger)} style={{ height: 22, padding: '0 4px' }} onClick={() => onDeleteNode(nodeId)}><Trash size={12} /></button>
                      </>
                    ) : null}
                  </div>
                </div>
                <div style={{ fontSize: 10, fontFamily: 'var(--font-family-code)', color: 'var(--text-tertiary)', wordBreak: 'break-all' }}>
                  {selection.selector}
                </div>
                {selection.dynamic ? (
                  <div style={{ fontSize: 11, color: 'var(--warning)' }}>
                    JS-rendered element (inspect &amp; pin to ask agent to edit its script).
                  </div>
                ) : null}
              </div>

              {leafText.editable ? (
                <div {...stylex.props(designStyles.section)}>
                  <div {...stylex.props(designStyles.sectionTitle)}>Text</div>
                  <textarea
                    value={textDraft}
                    rows={2}
                    {...stylex.props(designStyles.pinTextarea)}
                    style={{ minHeight: 46 }}
                    onChange={(e) => {
                      setTextDraft(e.target.value)
                      onLiveText(nodeId, e.target.value)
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
                  <StyleInput label="Width" prop="width" />
                  <StyleInput label="Height" prop="height" />
                  <StyleInput label="Display" prop="display" />
                  <StyleInput label="Gap" prop="gap" />
                  <StyleInput label="Padding" prop="padding" />
                  <StyleInput label="Margin" prop="margin" />
                </div>
              </div>

              <div {...stylex.props(designStyles.section)}>
                <div {...stylex.props(designStyles.sectionTitle)}>Typography</div>
                <div {...stylex.props(designStyles.fieldGrid)}>
                  <StyleInput label="Size" prop="font-size" />
                  <StyleInput label="Weight" prop="font-weight" />
                  <StyleInput label="Line height" prop="line-height" />
                  <StyleInput label="Align" prop="text-align" />
                </div>
                <StyleInput label="Font family" prop="font-family" />
              </div>

              <div {...stylex.props(designStyles.section)}>
                <div {...stylex.props(designStyles.sectionTitle)}>Appearance</div>
                <ColorInput label="Text color" prop="color" />
                <ColorInput label="Background" prop="background-color" />
                <div {...stylex.props(designStyles.fieldGrid)}>
                  <StyleInput label="Radius" prop="border-radius" />
                  <StyleInput label="Opacity" prop="opacity" />
                </div>
                <StyleInput label="Border" prop="border" />
              </div>

              <div {...stylex.props(designStyles.section)}>
                <div {...stylex.props(designStyles.sectionTitle)}>Attributes</div>
                <AttrInput label="class" name="class" />
                <AttrInput label="id" name="id" />
                {selection.tag === 'img' || selection.attrs?.src !== undefined ? <AttrInput label="src" name="src" /> : null}
                {selection.tag === 'img' || selection.attrs?.alt !== undefined ? <AttrInput label="alt" name="alt" /> : null}
                {selection.tag === 'a' || selection.attrs?.href !== undefined ? <AttrInput label="href" name="href" /> : null}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '16px 4px', lineHeight: 1.5 }}>
              Click any element on an HTML artboard to inspect and edit its text, styles, and attributes. Double-click text on the canvas for inline editing.
            </div>
          )
        ) : null}

        {activeTab === 'tokens' ? (
          tokens.length ? (
            <div {...stylex.props(designStyles.section)}>
              <div {...stylex.props(designStyles.sectionTitle)}>:root CSS Custom Properties</div>
              {tokens.map((tok) => (
                <div key={tok.name} {...stylex.props(designStyles.fieldRow)}>
                  <span {...stylex.props(designStyles.fieldLabel)} style={{ fontFamily: 'var(--font-family-code)' }}>
                    {tok.name}
                  </span>
                  <div {...stylex.props(designStyles.colorRow)}>
                    {isColorLike(tok.value) ? (
                      <input
                        type="color"
                        value={toHexColor(tok.value)}
                        {...stylex.props(designStyles.colorSwatch)}
                        onChange={(e) => onPatchToken(tok.name, e.target.value)}
                      />
                    ) : null}
                    <input
                      type="text"
                      defaultValue={tok.value}
                      key={`${tok.name}:${tok.value}`}
                      {...stylex.props(designStyles.fieldInput)}
                      onBlur={(e) => {
                        if (e.target.value.trim() && e.target.value !== tok.value) {
                          onPatchToken(tok.name, e.target.value)
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const v = (e.target as HTMLInputElement).value
                          if (v.trim() && v !== tok.value) onPatchToken(tok.name, v)
                        }
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '16px 4px', lineHeight: 1.5 }}>
              No <code>:root</code> CSS variables found in {activeFile || 'this artboard'}. Add <code>:root {'{ --accent: #3b5bdb; }'}</code> to edit theme tokens live here.
            </div>
          )
        ) : null}

        {activeTab === 'layers' ? (
          bodyLayers.length ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {bodyLayers.map(({ node, depth }) => {
                const idAttr = node.attrs.find((a) => a.name === 'id')?.value
                const clsAttr = node.attrs.find((a) => a.name === 'class')?.value
                const firstCls = clsAttr ? `.${clsAttr.trim().split(/\s+/)[0]}` : ''
                const isSelected = selection?.nodeId === node.nodeId && selection?.file === activeFile
                return (
                  <button
                    key={node.nodeId}
                    type="button"
                    {...stylex.props(designStyles.layerItem, isSelected && designStyles.layerItemActive)}
                    style={{ paddingLeft: 6 + Math.min(depth, 8) * 12 }}
                    onClick={() => onSelectLayer(node.nodeId)}
                  >
                    <span>&lt;{node.tag}&gt;</span>
                    {idAttr ? <span style={{ color: 'var(--apex)' }}>#{idAttr}</span> : null}
                    {firstCls ? <span style={{ color: 'var(--text-tertiary)' }}>{firstCls}</span> : null}
                  </button>
                )
              })}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '16px 4px' }}>
              Select an HTML artboard to inspect its DOM layers.
            </div>
          )
        ) : null}

        {activeTab === 'pins' ? (
          pins.length ? (
            <div {...stylex.props(designStyles.section)}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span {...stylex.props(designStyles.sectionTitle)}>{pins.length} Pinned Note{pins.length === 1 ? '' : 's'}</span>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="button" {...stylex.props(designStyles.toolBtn)} style={{ height: 22 }} onClick={onClearPins}>Clear</button>
                  <button type="button" {...stylex.props(designStyles.toolBtn, designStyles.toolBtnActive)} style={{ height: 22 }} onClick={onSendPinsToChat}>Send to chat</button>
                </div>
              </div>
              {pins.map((pin, idx) => (
                <div key={pin.id} {...stylex.props(designStyles.pinCard)}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--apex)' }}>
                      #{idx + 1} {pin.tag} · {pin.file}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove pin ${idx + 1}`}
                      {...stylex.props(designStyles.toolBtn)}
                      style={{ height: 20, padding: '0 4px' }}
                      onClick={() => onRemovePin(pin.id)}
                    >
                      <Trash size={12} />
                    </button>
                  </div>
                  <code style={{ fontSize: 10, color: 'var(--text-tertiary)', wordBreak: 'break-all' }}>{pin.selector}</code>
                  <textarea
                    value={pin.note}
                    rows={2}
                    {...stylex.props(designStyles.pinTextarea)}
                    style={{ minHeight: 42 }}
                    onChange={(e) => onUpdatePinNote(pin.id, e.target.value)}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '16px 4px', lineHeight: 1.5 }}>
              Switch to <strong>Annotate</strong> mode in the toolbar and click any element to pin design feedback directly into your next chat message.
            </div>
          )
        ) : null}
      </div>
    </aside>
  )
}
