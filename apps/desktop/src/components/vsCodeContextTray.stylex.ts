import * as stylex from '@stylexjs/stylex'

export const styles = stylex.create({
  row: { display: 'flex', flexShrink: 0, alignItems: 'center', gap: 5 },
  chip: { maxWidth: 350 },
  label: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  muted: { color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
  files: {
    height: 24,
    borderRadius: 'var(--radius-md)',
    backgroundColor: { default: 'var(--surface-subtle)', ':hover': 'var(--surface-hover)' },
    color: 'var(--text-secondary)',
    fontSize: 'var(--fs-meta)',
  },
  panel: {
    maxHeight: 164,
    overflow: 'auto',
    marginInline: 6,
    marginBottom: 6,
    padding: 6,
    backgroundColor: 'var(--surface-subtle)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--text-secondary)',
    fontSize: 'var(--fs-meta)',
  },
  file: { display: 'flex', justifyContent: 'flex-start', width: '100%', fontSize: 'var(--fs-meta)' },
  active: { color: 'var(--apex)', fontWeight: 600 },
})
