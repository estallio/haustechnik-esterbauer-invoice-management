import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import type { DocumentResult } from '@/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { editorFor, resetEditors } from '@/features/editor/editorStore'
import { result, storedDocument } from '@/features/editor/fixtures'
import { HOME_TAB_ID, useWorkspace, workspace, workspaceStore } from '@/workspace/store'
import { GroupTabBar, TabDragProvider } from './WorkspaceTabs'

/** The tab bars of all groups (as in the workspace, without the pages). */
function TabBars() {
  const groups = useWorkspace((s) => s.groups)
  return (
    <TabDragProvider>
      {groups.map((group, index) => (
        <GroupTabBar key={group.id} group={group} index={index} count={groups.length} />
      ))}
    </TabDragProvider>
  )
}

const renderTabs = () =>
  render(
    <TooltipProvider>
      <TabBars />
    </TooltipProvider>,
  )

describe('WorkspaceTabs', () => {
  beforeEach(() => {
    workspaceStore.getState().reset()
    resetEditors()
  })

  it('closing a tab with unsaved changes saves first and keeps the tab if that fails', async () => {
    const user = userEvent.setup()
    const tab = workspaceStore.getState().openTab({ page: 'document', id: 'doc-1' }, { title: 'Angebot 2026-010 · Berger' })
    const doc = storedDocument()
    const patch = vi.fn(async (): Promise<DocumentResult> => {
      throw new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar.' })
    })
    const editor = editorFor(result(doc), { patch, load: async () => result(doc), autosaveMs: 60_000 })
    editor.edit((d) => ({ ...d, subject: 'Offline getippt' }))
    renderTabs()
    await user.click(screen.getByRole('button', { name: 'Angebot 2026-010 · Berger schließen' }))
    await vi.waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(editor.state.error?.kind).toBe('failed'))
    expect(workspaceStore.getState().tabs.map((t) => t.id)).toContain(tab)
    expect(editor.state.draft.subject).toBe('Offline getippt')
    // Saved now: the next close goes through.
    patch.mockImplementation(async () => result({ ...doc, subject: 'Offline getippt', version: 2 }))
    await user.click(screen.getByRole('button', { name: 'Angebot 2026-010 · Berger schließen' }))
    await vi.waitFor(() => expect(workspaceStore.getState().tabs.map((t) => t.id)).not.toContain(tab))
  })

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

  it('reaches every tab with the keyboard: arrow keys, Home and End move the focus, Enter shows the tab', async () => {
    const user = userEvent.setup()
    const a = workspaceStore.getState().openTab({ page: 'document', id: 'a' }, { title: 'A' })
    const k = workspaceStore.getState().openTab({ page: 'customer', id: 'k' }, { title: 'K' })
    renderTabs()
    const [home, first, second] = screen.getAllByRole('tab')
    expect([home, first, second].map((t) => t!.tabIndex)).toEqual([-1, -1, 0])
    second!.focus()
    await user.keyboard('{ArrowLeft}')
    expect(first).toHaveFocus()
    expect(workspaceStore.getState().activeTabId).toBe(k)
    await user.keyboard('{Enter}')
    expect(workspaceStore.getState().activeTabId).toBe(a)
    expect(first!.tabIndex).toBe(0)
    await user.keyboard('{Home}')
    expect(home).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(second).toHaveFocus()
    await user.keyboard('{Home}{End}')
    expect(second).toHaveFocus()
    await user.keyboard('{ArrowRight}{ }')
    expect(workspaceStore.getState().activeTabId).toBe(HOME_TAB_ID)
  })

  it('with two groups the shown tab of each group can be reached', () => {
    workspace.openTabs(
      [
        { page: 'document', id: 'x' },
        { page: 'document', id: 'y' },
      ],
      'split',
    )
    renderTabs()
    for (const list of screen.getAllByRole('tablist'))
      expect(
        within(list)
          .getAllByRole('tab')
          .filter((t) => t.tabIndex === 0),
      ).toHaveLength(1)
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
    // Two groups, each with its own tab bar showing its tab
    const left = screen.getByRole('tablist', { name: 'Geöffnete Bereiche – links' })
    const right = screen.getByRole('tablist', { name: 'Geöffnete Bereiche – rechts' })
    const assistantTabs = screen.getAllByRole('tab').filter((t) => t.className.includes('ai'))
    expect(assistantTabs).toHaveLength(2)
    expect(assistantTabs.every((t) => t.getAttribute('aria-selected') === 'true')).toBe(true)
    expect(within(left).getAllByRole('tab')).toHaveLength(2)
    expect(within(right).getAllByRole('tab')).toHaveLength(1)
    expect(left).toHaveAttribute('data-active-group', 'true')
    expect(right).toHaveAttribute('data-active-group', 'false')
    // Clicking a tab of the right group focuses that group
    await user.click(within(right).getByRole('tab'))
    expect(workspaceStore.getState().activeGroupId).toBe(workspaceStore.getState().groups[1]!.id)
    const split = screen.getByRole('button', { name: 'Zwei Tabs nebeneinander' })
    expect(split).toHaveAttribute('aria-pressed', 'true')
    await user.click(split)
    expect(workspaceStore.getState().layout).toBe('single')
    expect(screen.getAllByRole('tablist')).toHaveLength(1)
  })
})
