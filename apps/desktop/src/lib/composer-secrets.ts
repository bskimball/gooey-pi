import { useEffect, useRef, useState } from 'react'
import type { SecretAttachment } from '@/types/api'

export function forgetSecret({ id }: SecretAttachment) {
  void window.apex?.secrets?.deleteEphemeral(id).catch(() => undefined)
}

export function appendSecrets(prompt: string, attachments: readonly SecretAttachment[]) {
  return [prompt, ...attachments.map(({ label, id }) => `${label}: [[apex-secret:${id}]]`)].join('\n')
}

export function useComposerSecrets(scope?: string) {
  const [open, setOpen] = useState(false)
  const [attachments, setAttachments] = useState<SecretAttachment[]>([])
  const previousScope = useRef(scope)
  const owned = useRef(new Map<string, SecretAttachment>())
  useEffect(() => {
    const pending = owned.current
    const previous = previousScope.current
    previousScope.current = scope
    if (!previous || previous === scope || (previous.endsWith(':new') && scope?.startsWith(previous.slice(0, -3)))) return
    pending.forEach(forgetSecret)
    pending.clear()
    setOpen(false)
    setAttachments([])
  }, [scope])
  useEffect(() => {
    const pending = owned.current
    return () => {
      pending.forEach(forgetSecret)
      pending.clear()
    }
  }, [])

  function attach(secret: SecretAttachment) {
    owned.current.set(secret.id, secret)
    setAttachments((current) => [...current, secret])
    setOpen(false)
  }

  function remove(secret: SecretAttachment) {
    owned.current.delete(secret.id)
    forgetSecret(secret)
    setAttachments((current) => current.filter((item) => item.id !== secret.id))
  }

  // Submitted tokens must remain valid for queued delivery and redaction.
  function release() {
    if (!attachments.length) return
    for (const secret of attachments) owned.current.delete(secret.id)
    setAttachments((current) => current.filter((item) => !attachments.includes(item)))
  }

  function restore() {
    if (!attachments.length) return
    for (const secret of attachments) owned.current.set(secret.id, secret)
    setAttachments((current) => [...attachments, ...current])
  }

  return { open, setOpen, attachments, attach, remove, release, restore }
}
