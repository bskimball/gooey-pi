import * as stylex from '@stylexjs/stylex'
import { styles as contextStyles } from 'apex-ui/styles/browser-references-context.stylex'
import { styles as browserReferencesStyles } from 'apex-ui/styles/browser-references.stylex'
import type { DesignPin } from '@/types/api'
import { Palette, PushPin, X } from './icons'
import { ApexButton, IconButton } from './ui'

export function DesignPinTray({
  pins,
  onRemove,
  onClear,
  onFocusPin,
}: {
  pins: DesignPin[]
  onRemove(id: string): void
  onClear(): void
  onFocusPin?(pin: DesignPin): void
}) {
  if (!pins.length) return null
  return (
    <section
      className={`design-pin-tray ${stylex.props(browserReferencesStyles.browserSelectionTray).className ?? ''}`}
      aria-label="Pinned design annotations"
    >
      <header className={`design-pin-tray__heading ${stylex.props(browserReferencesStyles.browserSelectionTrayHeading).className ?? ''}`}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Palette size={13} />
          {pins.length} design pin{pins.length === 1 ? '' : 's'}
        </span>
        <ApexButton compact variant="quiet" xstyle={contextStyles.trayHeadingButton} aria-label="Clear design pins" onClick={onClear}>
          Clear
        </ApexButton>
      </header>
      <div className={`design-pin-tray__items ${stylex.props(browserReferencesStyles.browserSelectionTrayItems).className ?? ''}`}>
        {pins.map((pin, index) => (
          <article className={`design-pin-card ${stylex.props(browserReferencesStyles.browserSelectionCard).className ?? ''}`} key={pin.id}>
            <header {...stylex.props(contextStyles.cardHeader)}>
              <button
                type="button"
                className={`design-pin-card__target ${stylex.props(onFocusPin ? contextStyles.targetEnabled : contextStyles.targetDisabled, contextStyles.headerTarget).className ?? ''}`}
                title={`Reveal ${pin.selector} in Design`}
                onClick={() => onFocusPin?.(pin)}
                disabled={!onFocusPin}
              >
                <PushPin {...stylex.props(contextStyles.targetIcon)} size={12} />
                <span {...stylex.props(contextStyles.targetLabel)}>#{index + 1} {pin.tag}</span>
              </button>
              <IconButton size="small" xstyle={contextStyles.headerLastButton} label={`Remove design pin ${index + 1}`} onClick={() => onRemove(pin.id)}>
                <X size={13} />
              </IconButton>
            </header>
            <small {...stylex.props(contextStyles.referenceSmall)} title={`${pin.workspace}/${pin.file}`}>
              {pin.file}{pin.lines ? ` · L${pin.lines.start}` : ''}
            </small>
            <p {...stylex.props(contextStyles.cardDetailText)} style={{ margin: 0 }}>{pin.note}</p>
            <code {...stylex.props(contextStyles.cardDetailText)}>{pin.selector}</code>
          </article>
        ))}
      </div>
    </section>
  )
}
