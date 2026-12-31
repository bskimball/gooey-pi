import * as stylex from '@stylexjs/stylex'

export const styles = stylex.create({
  layer: { position: 'absolute', inset: 0, width: '100%', height: '100%', touchAction: 'none', cursor: 'crosshair' },
  toolbar: {
    position: 'absolute',
    top: 10,
    left: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    padding: 6,
    borderRadius: 12,
    backgroundColor: 'var(--surface-raised)',
    color: 'var(--text)',
    width: 'max-content',
    maxWidth: 'calc(100% - 24px)',
    boxShadow: '0 3px 16px #0002,0 0 0 1px var(--border)',
    zIndex: 6,
  },
  group: { display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 2, alignItems: 'center' },
  action: {
    paddingLeft: { default: 12, '@container (max-width: 460px)': 5 },
    paddingRight: { default: 12, '@container (max-width: 460px)': 5 },
    fontSize: { default: 'var(--fs-meta)', '@container (max-width: 460px)': 11 },
  },
  swatch: {
    width: { default: 26, '@container (max-width: 320px)': 22 },
    minWidth: 0,
  },
  selected: { backgroundColor: 'var(--surface-selected)', boxShadow: 'inset 0 0 0 1px var(--apex)' },
  dot: { borderRadius: '50%', display: 'block', width: 14, height: 14 },
  editor: { position: 'absolute', width: 240, zIndex: 2 },
  error: { fontSize: 12, maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
})
