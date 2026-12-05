import { useId } from 'react'
import { ApexToggle } from '@/components/ui'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import * as stylex from '@stylexjs/stylex'

interface SettingsToggleProps {
  checked: boolean
  onChange(value: boolean): void
  label: string
  description?: string
  disabled?: boolean
}

export function SettingsToggle({ checked, onChange, label, description, disabled }: SettingsToggleProps) {
  const descriptionId = useId()
  return (
    <div className={`settings-row settings-toggle ${stylex.props(settingsStyles.settingsRow).className ?? ''}`}>
      <span>
        <strong>{label}</strong>
        {description ? <small id={descriptionId}>{description}</small> : null}
      </span>
      <ApexToggle
        aria-label={label}
        aria-describedby={description ? descriptionId : undefined}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  )
}
