import * as stylex from '@stylexjs/stylex'

const compact = '@container (max-width: 735px)'
const medium = '@container (485px < width <= 735px)'
const narrow = '@container (max-width: 485px)'

export const styles = stylex.create({
  page: { containerType: 'inline-size', scrollbarGutter: 'stable' },
  inner: {
    width: 'min(100%, 1080px)', marginInline: 'auto', paddingBottom: 72,
    paddingTop: { default: 40, [compact]: 24 },
    paddingInline: { default: 36, [medium]: 20, [narrow]: 12 },
  },
  line: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 },
  header: { marginBottom: 24, rowGap: 16 },
  title: { margin: 0, fontSize: 26, lineHeight: 1.2, letterSpacing: '-0.03em', fontWeight: 600 },
  count: {
    display: 'inline-flex', alignItems: 'center', paddingInline: 8, minHeight: 22, borderRadius: 12,
    backgroundColor: 'var(--surface-hover)', color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums',
    fontSize: 'var(--fs-meta)', fontWeight: 550, marginRight: 'auto',
  },
  actions: { flexBasis: { default: 'auto', [narrow]: '100%' }, gap: 8 },
  headerButton: { paddingLeft: { default: 12, [narrow]: 8 }, paddingRight: { default: 12, [narrow]: 8 } },
  tools: { marginBottom: 16, gap: 8 },
  search: { minWidth: 0, width: { default: 'min(360px, 100%)', [narrow]: '100%' }, flexBasis: { default: 220, [narrow]: '100%' }, maxWidth: { default: 360, [narrow]: '100%' }, flexGrow: 1, marginRight: 'auto' },
  filter: { height: 32 },
  active: { backgroundColor: 'var(--surface-selected)', color: 'var(--interaction-accent)' },
  library: {
    position: 'relative', borderRadius: 14, borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--border)',
    backgroundColor: 'var(--surface-raised)', overflow: 'clip',
  },
  grid: {
    display: 'grid', alignItems: 'center', columnGap: 12,
    gridTemplateColumns: { default: 'minmax(0, 1fr) minmax(0, .52fr) 68px 91px 174px', [compact]: 'minmax(0, 1fr) auto auto' },
    paddingInline: { default: 18, [compact]: 12 }, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)',
  },
  columns: { display: { default: 'grid', [compact]: 'none' }, minHeight: 37, fontWeight: 550, backgroundColor: 'var(--surface-subtle)' },
  project: {
    borderTopWidth: { default: 1, ':first-of-type': { default: 1, [compact]: 0 } }, borderTopStyle: 'solid', borderTopColor: 'var(--border-subtle)',
    backgroundColor: { default: null, ':hover': 'var(--surface-subtle)', ':focus-within': 'var(--surface-subtle)' },
    transition: 'background-color 150ms cubic-bezier(.23,1,.32,1)',
  },
  details: {
    paddingBlock: { default: 10, [compact]: 13 }, rowGap: 8, fontVariantNumeric: 'tabular-nums',
  },
  open: {
    gridColumn: { default: 'auto', [medium]: '1 / 3', [narrow]: '1 / -1' },
    display: 'flex', justifyContent: 'flex-start', textAlign: 'left', paddingLeft: 0, paddingRight: 0, paddingBlock: 0, height: 'auto',
    minWidth: 0, width: '100%', minHeight: { default: 54, [compact]: 42 }, gap: 12, color: 'var(--text-primary)',
    backgroundColor: { default: 'transparent', ':hover': 'transparent' },
  },
  identity: { display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 },
  folder: { flexShrink: 0, display: 'block' },
  violet: { color: 'var(--interaction-accent)' },
  blue: { color: 'var(--apex)' },
  teal: { color: 'var(--success)' },
  gold: { color: 'color-mix(in srgb, var(--warning) 65%, #fac665)' },
  rose: { color: 'color-mix(in srgb, var(--danger) 60%, #e685ce)' },
  truncate: { minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  name: { display: 'block', fontSize: 14, fontWeight: 600, lineHeight: 1.5, letterSpacing: '-.01em' },
  path: { display: 'block', fontFamily: 'Consolas, Menlo, monospace', fontSize: 11, lineHeight: 1.5, color: 'var(--text-tertiary)', fontWeight: 400, marginTop: 2 },
  metric: { display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, whiteSpace: 'nowrap' },
  smallIcon: { display: { default: 'none', [compact]: 'inline-flex' } },
  controls: {
    display: 'flex', gap: 2, alignItems: 'center', justifyContent: 'flex-end',
    gridColumn: { default: 'auto', [medium]: '3', [narrow]: '1 / -1' }, gridRow: { default: 'auto', [medium]: '1' },
  },
  toggle: { marginRight: 'auto', minWidth: 95, paddingLeft: 8, paddingRight: 8, backgroundColor: 'var(--surface-subtle)' },
  pin: { color: 'var(--interaction-accent)' },
  destructive: { color: { default: 'var(--text-tertiary)', ':hover': 'var(--danger)', ':focus-visible': 'var(--danger)' } },
  inset: { paddingLeft: { default: 66, [compact]: 12 }, paddingRight: { default: 18, [compact]: 12 }, paddingBottom: 14 },
  folders: {
    backgroundColor: 'color-mix(in srgb, var(--surface-subtle) 70%, var(--surface-raised))',
    borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--border-subtle)', borderRadius: 'var(--radius-lg)',
    paddingInline: { default: 14, [narrow]: 9 }, paddingBlock: 9, fontSize: 'var(--fs-meta)', color: 'var(--text-secondary)',
  },
  folderHeading: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6, marginBottom: 4 },
  folderRow: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 33, paddingBlock: 2 },
  folderLabel: { minWidth: 0, flexGrow: 1, display: 'flex', alignItems: { default: 'center', [narrow]: 'stretch' }, gap: { default: 12, [narrow]: 1 }, flexDirection: { default: 'row', [narrow]: 'column' } },
  folderPath: { flexGrow: 1, overflowWrap: 'anywhere', lineHeight: 1.45, minWidth: 0 },
  folderBranch: { color: 'var(--text-tertiary)', maxWidth: { default: '38%', [narrow]: '100%' }, flexShrink: 0 },
  folderAction: { flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', minWidth: 66 },
})
