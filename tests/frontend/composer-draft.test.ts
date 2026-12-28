// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import {
  clearComposerDraft,
  composerDraftStorageKey,
  readComposerDraft,
  restoreComposerDraft,
  saveComposerDraft,
  takeComposerDraft,
} from '../../apps/desktop/src/lib/composer-draft'

afterEach(() => {
  window.sessionStorage.clear()
  window.localStorage.clear()
})

describe('composer draft storage', () => {
  it('isolates chief drafts from the normal crash snapshot in both directions', () => {
    saveComposerDraft('normal', { text: 'normal draft' })
    expect(readComposerDraft('chief', true)).toBeNull()
    saveComposerDraft('chief', { text: 'chief draft' }, true)
    expect(readComposerDraft('chief', true)?.text).toBe('chief draft')
    expect(readComposerDraft('other')?.text).toBe('normal draft')
    clearComposerDraft('chief', true)
    restoreComposerDraft('chief', { text: 'retry chief' }, true)
    expect(readComposerDraft('chief', true)?.text).toBe('retry chief')
    expect(readComposerDraft('other')?.text).toBe('normal draft')
  })
  it('restores a failed submission only when its scoped slot has no newer draft', () => {
    saveComposerDraft('project:new', { text: 'Newer prompt B' })
    restoreComposerDraft('project:new', { text: 'Failed older prompt A' })
    expect(readComposerDraft('project:new')?.text).toBe('Newer prompt B')
    clearComposerDraft('project:new')
    saveComposerDraft('other:new', { text: 'Unrelated legacy fallback' })
    restoreComposerDraft('project:new', { text: 'Failed older prompt A' })
    expect(readComposerDraft('project:new')?.text).toBe('Failed older prompt A')
  })

  it('round-trips text and model selection for a workspace scope', () => {
    saveComposerDraft('project:new', { text: 'Ship the sidebar', model: 'openai:gpt-5.2', effort: 'high', fast: true })
    expect(readComposerDraft('project:new')).toEqual({
      text: 'Ship the sidebar',
      model: 'openai:gpt-5.2',
      effort: 'high',
      fast: true,
    })
    expect(window.sessionStorage.getItem(composerDraftStorageKey('other'))).toBeNull()
  })

  it('clears a sent draft without leaking another workspace', () => {
    saveComposerDraft('project:new', { text: 'keep me', model: 'openai:gpt-5.2' })
    saveComposerDraft('project:session', { text: 'other' })
    clearComposerDraft('project:new')
    expect(readComposerDraft('project:new')).toBeNull()
    expect(readComposerDraft('project:session')).toEqual({ text: 'other' })
  })

  it('falls back to the crash snapshot when a scoped draft is missing', () => {
    window.sessionStorage.setItem('prime-work.composer-draft', 'recovered after crash')
    expect(readComposerDraft('project:new')).toEqual({ text: 'recovered after crash' })
    expect(takeComposerDraft()).toBe('recovered after crash')
    expect(takeComposerDraft()).toBe('')
  })
})
