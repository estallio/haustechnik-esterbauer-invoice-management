import { beforeEach, describe, expect, it } from 'vitest'
import { workspaceStore } from '@/workspace/store'
import { buildActiveView } from './activeView'
import { runUiTool } from './uiTools'

const tabs = () => workspaceStore.getState().tabs

describe('UI tools', () => {
  beforeEach(() => workspaceStore.getState().reset())

  it('navigate shows a list in the home tab, marked as opened by the assistant', () => {
    const result = runUiTool('navigate', { target: { page: 'documents', filter: { type: 'INVOICE', view: 'open-invoices', customerId: 'c1' } } })
    expect(result).toMatchObject({ ok: true })
    expect(tabs()[0]!.target).toEqual({ page: 'documents', filter: { type: 'INVOICE', view: 'open-invoices', customerId: 'c1' } })
    expect(tabs()[0]!.openedBy).toBe('assistant')
  })

  it('open_tabs with split opens two assistant tabs side by side and shows the notice', () => {
    const result = runUiTool('open_tabs', { targets: [{ page: 'customer', id: 'a' }, { page: 'customer', id: 'b' }], layout: 'split' })
    expect(result).toMatchObject({ ok: true })
    const state = workspaceStore.getState()
    expect(state.layout).toBe('split')
    expect(state.splitTabIds).toHaveLength(2)
    expect(state.tabs.filter((t) => t.openedBy === 'assistant')).toHaveLength(2)
    expect(state.notice?.message).toContain('2 Tabs nebeneinander')
  })

  it('focus_tab works for open tabs and fails cleanly for unknown ones', () => {
    const a = workspaceStore.getState().openTab({ page: 'document', id: 'd1' })
    workspaceStore.getState().openTab({ page: 'document', id: 'd2' })
    expect(runUiTool('focus_tab', { tabId: a })).toEqual({ ok: true, tabId: a })
    expect(workspaceStore.getState().activeTabId).toBe(a)
    expect(runUiTool('focus_tab', { tabId: 'nope' })).toMatchObject({ ok: false })
  })

  it('highlight opens the document with the position', () => {
    runUiTool('highlight', { target: { page: 'document', id: 'd1', positionId: 'p9' } })
    const tab = tabs().find((t) => t.target.page === 'document')
    expect(tab?.target).toEqual({ page: 'document', id: 'd1', positionId: 'p9' })
  })

  it('rejects free URLs and unknown pages without touching the workspace', () => {
    const before = JSON.stringify(workspaceStore.getState().tabs)
    expect(runUiTool('navigate', { target: { page: 'url', href: 'https://evil.example' } })).toMatchObject({ ok: false })
    expect(runUiTool('navigate', { url: 'https://evil.example' })).toMatchObject({ ok: false })
    expect(runUiTool('open_tabs', { targets: Array.from({ length: 7 }, (_, i) => ({ page: 'customer', id: `c${i}` })) })).toMatchObject({ ok: false })
    expect(JSON.stringify(workspaceStore.getState().tabs)).toBe(before)
  })

  it('close_tabs closes the user\'s tabs too (like the ×); all: true keeps only the home tab', async () => {
    const a = workspaceStore.getState().openTab({ page: 'customer', id: 'k1' })
    workspaceStore.getState().openTab({ page: 'customer', id: 'k2' })
    workspaceStore.getState().openTab({ page: 'customer', id: 'k3' })
    expect(await runUiTool('close_tabs', { tabIds: [a] })).toEqual({ ok: true, closed: [a] })
    expect(await runUiTool('close_tabs', { all: true })).toMatchObject({ ok: true, closed: expect.arrayContaining([expect.any(String)]) })
    expect(tabs().map((t) => t.id)).toEqual(['home'])
    expect(await runUiTool('close_tabs', { all: true })).toMatchObject({ ok: false })
    expect(runUiTool('close_tabs', {})).toMatchObject({ ok: false })
  })

  it('active view carries the active tab and open tabs', () => {
    const id = workspaceStore.getState().openTab({ page: 'customer', id: 'k1' }, { title: 'Kunde · Berger' })
    const view = buildActiveView()
    expect(view.activeTabId).toBe(id)
    expect(view.tabs.map((t) => t.title)).toContain('Kunde · Berger')
  })
})
