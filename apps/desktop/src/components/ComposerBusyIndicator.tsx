import * as stylex from '@stylexjs/stylex'
import { styles } from './composer.stylex'

export function ComposerBusyIndicator() {
  return <span aria-hidden="true" {...stylex.props(styles.busyEdge)} />
}
