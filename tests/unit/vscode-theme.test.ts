import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { palettes } from '../../packages/ui/src/tokens.mjs'
import { createTheme } from '../../packages/vscode-theme/build.mjs'

const base = readFileSync(new URL('../../apps/desktop/src/styles/base.css', import.meta.url), 'utf8')
const hex = /^#[\da-f]{6}(?:[\da-f]{2})?$/i

function desktopColors(mode: keyof typeof palettes) {
  const selector = mode === 'dark' ? ':root[data-theme="dark"]' : ':root'
  const block = base.split(`${selector} {`)[1].split('}')[0]
  return Object.fromEntries(Array.from(block.matchAll(/--([\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value]))
}

function rgbaHex(value: string) {
  const [r, g, b, a] = value.slice(5, -1).split(',').map(Number)
  return '#' + [r, g, b, Math.round(a * 255)].map((n) => n.toString(16).padStart(2, '0')).join('')
}

function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const c = parseInt(color.slice(index, index + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function expectContrast(foreground: string, background: string) {
  const a = luminance(foreground)
  const b = luminance(background)
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5)
}

for (const mode of ['dark', 'light'] as const) {
  const p = palettes[mode]
  const theme = createTheme(mode)
  const { colors } = theme
  const syntax = [...theme.tokenColors.map(({ settings }) => settings.foreground), ...Object.values(theme.semanticTokenColors).map((token) => (typeof token === 'string' ? token : token.foreground))]

  describe(`Pi Desktop ${mode}`, () => {
    it('mirrors Desktop surfaces, text, borders, interaction and status colors', () => {
      const css = desktopColors(mode)
      expect(css.focus).toBe('var(--interaction-accent)')
      expect(p).toMatchObject({
        canvas: css.canvas,
        sidebar: css.sidebar,
        surface: css.surface,
        surfaceSubtle: css['surface-subtle'],
        hover: css['surface-hover'],
        selected: css['surface-selected'],
        raised: css['surface-raised'],
        text: css.text,
        textPrimary: css['text-primary'],
        text2: css['text-secondary'],
        text3: css['text-tertiary'],
        border: css.border,
        borderSubtle: css['border-subtle'],
        borderStrong: css['border-strong'],
        edge: rgbaHex(css.edge),
        edgeHighlight: rgbaHex(css['edge-highlight']),
        transcriptHeader: rgbaHex(css['transcript-header']),
        interactionAccent: css['interaction-accent'],
        focus: css['interaction-accent'],
        apex: css.apex,
        apexSoft: css['apex-soft'],
        accent: css.accent,
        annotation: css.annotation,
        primaryFill: css['primary-fill'],
        primaryInk: css['primary-ink'],
        success: css.success,
        successSoft: css['success-soft'],
        warning: css.warning,
        warningSoft: css['warning-soft'],
        danger: css.danger,
        dangerSoft: css['danger-soft'],
        diffAdd: css['diff-add'],
        diffAddLine: css['diff-add-line'],
        diffRemove: css['diff-remove'],
        diffRemoveLine: css['diff-remove-line'],
      })
      expect(css['surface-user']).toBe(`color-mix(in srgb, var(--surface-hover) ${mode === 'dark' ? 70 : 82}%, var(--surface-selected))`)
      expect(p.surfaceUser).toBe(mode === 'dark' ? '#151c2c' : '#e2ecf4')
    })

    it('keeps the terminal controls, selection and all 16 ANSI colors independent of editor colors', () => {
      const css = desktopColors(mode)
      expect(p).toMatchObject({
        termBg: css['terminal-bg'],
        termText: css['terminal-text'],
        termSelection: css['terminal-selection'],
        termToolbarBg: css['terminal-toolbar-bg'],
        termBorder: css['terminal-border'],
        termControl: css['terminal-control'],
        termControlActive: css['terminal-control-active'],
        termControlBg: css['terminal-control-bg'],
        termControlHover: css['terminal-control-hover'],
        termResize: css['terminal-resize'],
      })
      expect(Object.keys(p.ansi)).toHaveLength(16)
      for (const [key, color] of Object.entries(p.ansi)) {
        expect(color).toBe(css[`terminal-${key.replace(/[A-Z]/g, '-$&').toLowerCase()}`])
        expect(colors).toHaveProperty([`terminal.ansi${key[0].toUpperCase()}${key.slice(1)}`], color)
      }
      expect(colors).toMatchObject({ 'terminal.background': p.termBg, 'terminal.foreground': p.termText, 'terminal.selectionBackground': p.termSelection, 'terminal.border': p.termBorder })
    })

    it('ships the generator output with only six- or eight-digit hex colors', () => {
      const file = new URL(`../../packages/vscode-theme/themes/pi-desktop-${mode}-color-theme.json`, import.meta.url)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toStrictEqual(theme)
      expect(theme.name).toBe(mode === 'dark' ? 'Pi Desktop Dark' : 'Pi Desktop Light')
      expect(theme.type).toBe(mode)
      for (const [key, color] of Object.entries(colors)) expect(color, key).toMatch(hex)
      for (const color of syntax) expect(color).toMatch(hex)
    })

    it('distinguishes interaction states from informational accents and panel seams', () => {
      expect(colors).toMatchObject({
        focusBorder: p.focus,
        'list.focusOutline': p.focus,
        'tab.activeBorderTop': p.interactionAccent,
        'panelTitle.activeBorder': p.interactionAccent,
        'activityBar.activeBorder': p.interactionAccent,
        'activityBarTop.activeBorder': p.interactionAccent,
        'inputOption.activeBorder': p.interactionAccent,
        'button.background': p.interactionAccent,
        'button.foreground': p.primaryInk,
        'button.hoverBackground': mode === 'dark' ? '#bdb2e2' : '#564985',
        'button.border': '#00000000',
        'button.secondaryBackground': p.hover,
        'button.secondaryHoverBackground': p.selected,
        'textLink.foreground': p.apex,
        'badge.foreground': p.apex,
        'gitDecoration.modifiedResourceForeground': p.apex,
        'sideBar.border': p.edge,
        'titleBar.border': p.edge,
        'panel.border': p.edge,
        'editorGroup.border': p.edge,
        'statusBar.border': p.edge,
        'editorGroupHeader.tabsBorder': p.edge,
        'tab.border': p.borderSubtle,
        'sideBarSectionHeader.border': p.borderSubtle,
        'input.border': p.border,
        'checkbox.border': p.borderStrong,
        'chat.requestBackground': p.surfaceUser,
        'inlineChatInput.focusBorder': p.focus,
      })
    })

    it('keeps editor syntax, controls and active tabs at 4.5:1 or better', () => {
      for (const color of new Set([colors['editor.foreground'], ...syntax])) expectContrast(color, colors['editor.background'])
      expectContrast(colors['button.foreground'], colors['button.background'])
      expectContrast(colors['button.foreground'], colors['button.hoverBackground'])
      expectContrast(colors['button.secondaryForeground'], colors['button.secondaryBackground'])
      expectContrast(colors['button.secondaryForeground'], colors['button.secondaryHoverBackground'])
      expectContrast(colors['tab.activeForeground'], colors['tab.activeBackground'])
      expectContrast(colors['panelTitle.activeForeground'], colors['panel.background'])
      expectContrast(colors['badge.foreground'], colors['badge.background'])
      expectContrast(colors['input.placeholderForeground'], colors['input.background'])
    })
  })
}
