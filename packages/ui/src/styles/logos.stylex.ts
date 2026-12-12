import * as stylex from '@stylexjs/stylex'

export const styles = stylex.create({
  mark: {
    display: 'block',
    flexShrink: 0,
    color: 'var(--text)',
    pointerEvents: 'none',
  },
  gooeyImage: {
    width: '100%',
    height: '100%',
    display: 'block',
    objectFit: 'contain',
  },
})
