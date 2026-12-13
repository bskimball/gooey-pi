// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PetsSettings } from '../../apps/desktop/src/pages/settings/PetsSettings'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import type { PetDefinition, ApexApi } from '../../apps/desktop/src/types/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const rocky: PetDefinition = { id: 'codex/rocky', petId: 'rocky', displayName: 'Rocky', description: 'A steady rock.', source: 'codex', kind: 'spritesheet' }

describe('PetsSettings', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => { act(() => root.unmount()); container.remove() })

  it('shows bundled and Codex pets and persists a selected companion', async () => {
    const update = vi.fn()
    const pets = {
      list: vi.fn(async () => [
        { id: 'orb', petId: 'orb', displayName: 'Orb', description: 'Orb.', source: 'built-in', kind: 'orb' } as PetDefinition,
        { id: 'gooey-pi', petId: 'gooey-pi', displayName: 'Apex', description: 'Gooey.', source: 'built-in', kind: 'spritesheet' } as PetDefinition,
        rocky,
      ]),
      sprite: vi.fn(async () => 'data:image/webp;base64,UklGRgQAAABXRUJQ'),
    } satisfies ApexApi['pets']
    await act(async () => {
      root.render(<PetsSettings settings={DEFAULT_SETTINGS} onUpdate={update} pets={pets} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(container.textContent).toContain('Apex')
    expect(container.textContent).toContain('Rocky')
    expect(container.textContent).toContain('1 Codex pet found')
    expect(container.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')?.textContent).toContain('Orb')

    const rockyChoice = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes('Rocky'))
    expect(rockyChoice).toBeDefined()
    act(() => rockyChoice!.click())
    expect(update).toHaveBeenCalledWith({ petId: 'codex/rocky', petEnabled: true })

    const size = container.querySelector('#pet-size[role="slider"]')!
    expect(document.getElementById(size.getAttribute('aria-labelledby')!)?.textContent).toBe('Pet size')
    expect(size.getAttribute('aria-valuenow')).toBe('75')
    expect(size.getAttribute('aria-valuemin')).toBe('50')
    expect(size.getAttribute('aria-valuemax')).toBe('125')
    act(() => { size.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })) })
    expect(update).toHaveBeenCalledWith({ petSize: 70 })
  })
})
