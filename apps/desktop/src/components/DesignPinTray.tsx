import { AnimatePresence, motion } from 'motion/react'
import { Reveal, TrayItem, useInstantMotion } from './ContentMotion'
import * as stylex from '@stylexjs/stylex'
import { styles as contextStyles } from 'apex-ui/styles/browser-references-context.stylex'
import { styles as browserReferencesStyles } from 'apex-ui/styles/browser-references.stylex'
import { designPinGeometry, type DesignPin } from 'apex-core/design'
import { pinImage } from './inspector/design/imageAnnotations'
import { Palette, PushPin, X } from './icons'
import { ApexButton, IconButton } from './ui'

export function DesignPinTray({
  pins,
  imageInputSupported,
  onRemove,
  onClear,
  onFocusPin,
}: {
  pins: DesignPin[]
  imageInputSupported?: boolean
  onRemove(id: string): void
  onClear(): void
  onFocusPin?(pin: DesignPin): void
}) {
  const instant = useInstantMotion()
  return (
    <Reveal instant={instant}>
      {pins.length ? (
        <section
          className={`design-pin-tray ${stylex.props(browserReferencesStyles.browserSelectionTray).className ?? ''}`}
          aria-label="Pinned design annotations"
        >
          <header className={`design-pin-tray__heading ${stylex.props(browserReferencesStyles.browserSelectionTrayHeading).className ?? ''}`}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Palette size={13} />
              {pins.length} design pin{pins.length === 1 ? '' : 's'}
              {pins.some(pin => pinImage in pin) && (imageInputSupported ? ' · Includes annotated images' : ' · Text only')}
            </span>
            <ApexButton compact variant="quiet" xstyle={contextStyles.trayHeadingButton} aria-label="Clear design pins" onClick={onClear}>
              Clear
            </ApexButton>
          </header>
          <motion.div layoutScroll className={`design-pin-tray__items ${stylex.props(browserReferencesStyles.browserSelectionTrayItems).className ?? ''}`}>
            <AnimatePresence initial={false} mode="popLayout">
              {pins.map((pin, index) => (
                <TrayItem article index={index} className={`design-pin-card ${stylex.props(browserReferencesStyles.browserSelectionCard).className ?? ''}`} key={pin.id}>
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
                  {designPinGeometry(pin).map((line) => <small key={line} {...stylex.props(contextStyles.referenceSmall)} title={line}>{line}</small>)}
                  <code {...stylex.props(contextStyles.cardDetailText)}>{pin.selector}</code>
                </TrayItem>
              ))}
            </AnimatePresence>
          </motion.div>
        </section>
      ) : null}
    </Reveal>
  )
}
