import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { mcpIntegrations, type McpIntegrationId } from 'apex-core/mcp-integrations'
import { useIsPresent } from 'motion/react'
import { useState, type FormEvent } from 'react'
import { ApexButton } from '@/components/ui'
import type { McpIntegrationInput } from '@/types/api'

const styles = stylex.create({
  form: { display: 'grid', gap: 10, paddingBlockStart: 10, maxWidth: 480 },
  actions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  hint: { margin: 0, color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', lineHeight: 1.45 },
})

interface McpIntegrationFormProps {
  id: McpIntegrationId
  replacing: boolean
  busy: boolean
  onConnect: (input: McpIntegrationInput) => void
  onCancel: () => void
}

export function McpIntegrationForm({ id, replacing, busy, onConnect, onCancel }: McpIntegrationFormProps) {
  const present = useIsPresent()
  const [credential, setCredential] = useState('')
  const [useToken, setUseToken] = useState(false)
  const [allowWrites, setAllowWrites] = useState(false)
  const deviceFlow = id === 'github' && !useToken
  const secret = credential.trim()
  const canSubmit = present && !busy && (deviceFlow || id === 'context7' || Boolean(secret))
  const { name } = mcpIntegrations[id]

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return
    setCredential('')
    switch (id) {
      case 'exa':
        return onConnect({ id, apiKey: secret })
      case 'context7':
        return onConnect(secret ? { id, apiKey: secret } : { id })
      case 'github':
        return onConnect(deviceFlow ? { id, allowWrites } : { id, token: secret, allowWrites })
    }
  }

  return (
    <form aria-label={`Connect ${name}`} inert={!present} {...stylex.props(styles.form)} onSubmit={handleSubmit}>
      {deviceFlow ? (
        <p {...stylex.props(styles.hint)}>Sign in with the device code shown in the next dialog.</p>
      ) : (
        <TextInput
          label={id === 'github' ? 'Personal access token' : `${name} API key`}
          type="password"
          autoComplete="off"
          hasAutoFocus
          hasSpellCheck={false}
          isRequired={id !== 'context7'}
          isOptional={id === 'context7'}
          isDisabled={busy}
          value={credential}
          onChange={setCredential}
        />
      )}
      {id === 'context7' && replacing ? <p {...stylex.props(styles.hint)}>Leave blank to reconnect without a saved key.</p> : null}
      {id === 'github' ? (
        <CheckboxInput
          label="Allow writes"
          description="Read-only by default. Allow agents to make changes with your GitHub permissions."
          value={allowWrites}
          isDisabled={busy}
          onChange={setAllowWrites}
        />
      ) : null}
      <div {...stylex.props(styles.actions)}>
        <ApexButton compact variant="primary" type="submit" disabled={!canSubmit}>
          {deviceFlow ? 'Sign in with GitHub' : replacing ? 'Replace & test' : 'Connect & test'}
        </ApexButton>
        {id === 'github' ? (
          <ApexButton
            compact
            variant="quiet"
            type="button"
            disabled={busy}
            onClick={() => {
              setCredential('')
              setUseToken(!useToken)
            }}
          >
            {useToken ? 'Use device sign-in' : 'Use a personal access token'}
          </ApexButton>
        ) : null}
        <ApexButton
          compact
          variant="quiet"
          type="button"
          disabled={busy}
          onClick={() => {
            setCredential('')
            onCancel()
          }}
        >
          Cancel
        </ApexButton>
      </div>
    </form>
  )
}
