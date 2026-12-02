import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { HOME_TAB_ID, workspace, workspaceStore } from '@/workspace/store'
import { WorkspaceTabs } from './WorkspaceTabs'

const renderTabs = () =>
  render(
    <TooltipProvider>
      <WorkspaceTabs />
    </TooltipProvider>,
  )

describe('WorkspaceTabs', () => {
  beforeEach(() => workspaceStore.getState().reset())

  it('shows the home tab and open tabs, focuses and closes them', async () => {
    const user = userEvent.setup()
    const a = workspaceStore.getState().openTab({ page: 'document', id: 'a' }, { title: 'Angebot 2026-001 · Berger' })
    workspaceStore.getState().openTab({ page: 'customer', id: 'k' }, { title: 'Kunde · Huber' })
    renderTabs()
    const tablist = screen.getByRole('tablist', { name: 'Geöffnete Bereiche' })
    const tabs = within(tablist).getAllByRole('tab')
    expect(tabs.map((t) => t.textContent)).toEqual(['Angebote & Rechnungen', 'Angebot 2026-001 · Berger', 'Kunde · Huber'])
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true')
    // the home tab can't be closed
    expect(within(tabs[0]!).queryByRole('button')).toBeNull()

    await user.click(tabs[1]!)
    expect(workspaceStore.getState().activeTabId).toBe(a)

    await user.click(screen.getByRole('button', { name: 'Kunde · Huber schließen' }))
    expect(within(tablist).getAllByRole('tab')).toHaveLength(2)
    expect(workspaceStore.getState().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a])
  })

  it('marks tabs opened by the assistant and offers the split view', async () => {
    const user = userEvent.setup()
    workspace.openTabs(
      [
        { page: 'document', id: 'x' },
        { page: 'document', id: 'y' },
      ],
      'split',
    )
    renderTabs()
    const assistantTabs = screen.getAllByRole('tab').filter((t) => t.className.includes('ai'))
    expect(assistantTabs).toHaveLength(2)
    expect(assistantTabs.every((t) => t.getAttribute('aria-selected') === 'true')).toBe(true)
    const split = screen.getByRole('button', { name: 'Zwei Tabs nebeneinander' })
    expect(split).toHaveAttribute('aria-pressed', 'true')
    await user.click(split)
    expect(workspaceStore.getState().layout).toBe('single')
  })
})
