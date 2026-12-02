import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { qk } from '@/api/queries'
import { HOME_TAB_ID, workspaceStore } from '@/workspace/store'
import { uiStore } from '@/workspace/ui'
import { CommandPalette } from './CommandPalette'

const ws = () => workspaceStore.getState()
// jsdom has no scrolling (cmdk scrolls the selected item into view).
Element.prototype.scrollIntoView ??= () => {}

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(qk.me, { id: 'u1', name: 'Test', email: 't@example.at', role: 'user' })
  const doc = ws().openTab({ page: 'document', id: 'a' }, { title: 'Angebot A' })
  render(
    <QueryClientProvider client={client}>
      <CommandPalette />
    </QueryClientProvider>,
  )
  act(() => uiStore.getState().setPaletteOpen(true))
  return { doc }
}

const item = (name: string) => screen.getByRole('option', { name })

describe('CommandPalette', () => {
  beforeEach(() => {
    ws().reset()
    uiStore.getState().setPaletteOpen(false)
  })

  it('Enter shows the page and closes the palette', () => {
    setup()
    fireEvent.pointerMove(item('Kunden'))
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' })
    expect(ws().activeTabId).toBe(HOME_TAB_ID)
    expect(ws().tabs[0]!.target).toEqual({ page: 'customers' })
    expect(uiStore.getState().paletteOpen).toBe(false)
  })

  it('Ctrl/⌘ Enter opens in the background and keeps the palette open', () => {
    const { doc } = setup()
    fireEvent.pointerMove(item('Ansicht: Entwürfe'))
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter', ctrlKey: true })
    expect(ws().activeTabId).toBe(doc)
    expect(ws().tabs[0]!.target).toEqual({ page: 'documents', filter: { view: 'drafts' } })
    expect(uiStore.getState().paletteOpen).toBe(true)
  })

  it('Ctrl/⌘ click and middle click open in the background too', () => {
    const { doc } = setup()
    fireEvent.click(item('Artikel & Kataloge'), { metaKey: true })
    expect(ws().activeTabId).toBe(doc)
    expect(ws().tabs[0]!.target).toEqual({ page: 'catalog' })
    expect(fireEvent.mouseDown(item('Kunden'), { button: 1 })).toBe(false)
    fireEvent(item('Kunden'), new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    expect(ws().activeTabId).toBe(doc)
    expect(ws().tabs[0]!.target).toEqual({ page: 'customers' })
    expect(uiStore.getState().paletteOpen).toBe(true)
    // a plain click afterwards is a normal selection again (the modifiers are not remembered)
    fireEvent.click(item('Kunden'))
    expect(ws().activeTabId).toBe(HOME_TAB_ID)
    expect(uiStore.getState().paletteOpen).toBe(false)
  })
})
