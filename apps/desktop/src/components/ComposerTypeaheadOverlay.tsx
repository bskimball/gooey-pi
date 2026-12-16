import * as stylex from '@stylexjs/stylex'
import { useLayoutEffect, type RefObject } from 'react'
import { styles } from './composer.stylex'

interface OverlayProps {
  value: string
  ghostText: string | null
  mirrorRef: RefObject<HTMLDivElement | null>
  textareaRef: RefObject<HTMLTextAreaElement | null>
}

export function ComposerTypeaheadOverlay({ value, ghostText, mirrorRef, textareaRef }: OverlayProps) {
  useLayoutEffect(() => {
    if (!ghostText || !mirrorRef.current || !textareaRef.current) return
    if (mirrorRef.current.scrollTop !== textareaRef.current.scrollTop) {
      mirrorRef.current.scrollTop = textareaRef.current.scrollTop
    }
  }, [value, ghostText, mirrorRef, textareaRef])

  if (!ghostText) return null
  return (
    <div ref={mirrorRef} aria-hidden="true" {...stylex.props(styles.inputLayer, styles.typeaheadMirror)}>
      <span {...stylex.props(styles.typeaheadTyped)}>{value}</span><span {...stylex.props(styles.typeaheadGhost)} data-composer-ghost-text="true">{ghostText}</span>{ghostText.endsWith('\n') && '\u200b'}
    </div>
  )
}
