import * as stylex from '@stylexjs/stylex'

export const styles = stylex.create({
  rail: {
    display: 'flex', flexDirection: 'column', flexShrink: 0,
    width: 50, height: '100%', minHeight: 0, boxSizing: 'border-box',
    paddingTop: 8, paddingBottom: 8, overflowY: 'auto', scrollbarWidth: 'none', alignItems: 'center', gap: 14,
    borderRightWidth: 1, borderRightStyle: 'solid', borderRightColor: 'var(--edge)',
    backgroundColor: 'transparent',
    boxShadow: 'inset -1px 0 var(--edge-highlight)',
  },
  macRail: { paddingTop: 52 },
  group: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, flexShrink: 0 },
  bottom: { marginTop: 'auto' },
  button: { position: 'relative', width: 38, height: 38, borderRadius: 10, flexShrink: 0 },
  destination: {
    color: 'var(--interaction-accent, var(--apex))',
    isolation: 'isolate',
    backgroundColor: 'transparent',
  },
  indicator: {
    position: 'absolute', inset: 0, borderRadius: 10, zIndex: -1, pointerEvents: 'none',
    backgroundColor: 'var(--surface-selected)',
    '::before': {
      content: '""', position: 'absolute', left: -6, top: 9, bottom: 9, width: 3,
      backgroundColor: 'var(--interaction-accent, var(--apex))', borderRadius: '0 2px 2px 0',
    },
  },
  current: {
    color: 'var(--interaction-accent, var(--apex))',
    backgroundColor: 'var(--surface-selected)',
    '::before': {
      content: '""', position: 'absolute', left: -6, top: 9, bottom: 9, width: 3,
      backgroundColor: 'currentColor', borderRadius: '0 2px 2px 0',
    },
  },
  badge: {
    position: 'absolute', right: 5, top: 6, width: 7, height: 7, borderRadius: '50%',
    backgroundColor: 'var(--apex)', boxShadow: '0 0 0 2px var(--canvas)',
  },
  urgent: { backgroundColor: 'var(--warning)' },
})
