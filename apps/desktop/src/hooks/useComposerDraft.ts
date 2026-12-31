import { useEffect, useRef, type RefObject } from 'react'
import type { ApexThinkingLevel } from '@/types/api'
import { clearComposerDraft, readComposerDraft, saveComposerDraft, subscribeComposerDrafts } from '@/lib/composer-draft'

export function isAdoptedDraft(previous: string | undefined, current: string | undefined): boolean {
  return Boolean(previous?.endsWith(':new') && current !== previous && current?.startsWith(previous.slice(0, -3)))
}

interface DraftOptions {
  draftKey?: string
  textareaRef: RefObject<HTMLTextAreaElement | null>
  value: string
  replace(text: string): void
  model: string
  effort: ApexThinkingLevel
  fast: boolean
  onModelChange(model: string): void
  onEffortChange(effort: ApexThinkingLevel): void
  onFastChange(fast: boolean): void
}

export function useComposerDraft({ draftKey, textareaRef, value, replace, model, effort, fast, onModelChange, onEffortChange, onFastChange }: DraftOptions) {
  const current = useRef(draftKey)
  const restored = useRef(false)

  useEffect(
    () =>
      subscribeComposerDrafts((discarded) => {
        if (draftKey && discarded === draftKey) replace('')
      }),
    [draftKey, replace],
  )

  useEffect(() => {
    if (!draftKey || restored.current) return
    restored.current = true
    const draft = readComposerDraft(draftKey, true)
    if (!draft) return
    textareaRef.current?.setSelectionRange(draft.text.length, draft.text.length)
    if (draft.model && draft.model !== model) onModelChange(draft.model)
    if (draft.effort && draft.effort !== effort) onEffortChange(draft.effort as ApexThinkingLevel)
    if (draft.fast !== undefined && draft.fast !== fast) onFastChange(draft.fast)
  }, [draftKey, effort, fast, model, onEffortChange, onFastChange, onModelChange, textareaRef])

  useEffect(() => {
    // A new session acquires its permanent id without remounting the composer.
    const previous = current.current
    current.current = draftKey
    if (previous && isAdoptedDraft(previous, draftKey)) {
      clearComposerDraft(previous, true)
    }
    if (draftKey) saveComposerDraft(draftKey, { text: value, model, effort, fast }, true)
  }, [draftKey, effort, fast, model, value])

  return current
}
