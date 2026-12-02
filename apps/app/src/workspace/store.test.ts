import { beforeEach, describe, expect, it } from 'vitest'
import {
  HOME_TAB_ID,
  MAX_TABS,
  MAX_TABS_PER_CALL,
  STORAGE_KEY,
  createWorkspaceStore,
  restoreWorkspace,
  safeStorage,
  selectActiveTab,
  workspace,
  workspaceStore,
} from './store'
import type { AppTarget } from './targets'

const doc = (id: string): AppTarget => ({ page: 'document', id })
const customer = (id: string): AppTarget => ({ page: 'customer', id })

describe('workspace store', () => {
  let store: ReturnType<typeof createWorkspaceStore>
  const ws = () => store.getState()
  beforeEach(() => {
    store = createWorkspaceStore()
  })

  it('starts with the home tab showing the document list', () => {
    expect(ws().tabs).toHaveLength(1)
    expect(selectActiveTab(ws())).toMatchObject({ id: HOME_TAB_ID, target: { page: 'documents' } })
  })

  it('opens detail targets in new tabs and focuses existing ones instead of duplicating', () => {
    const a = ws().openTab(doc('a'), { title: 'Angebot 2026-001' })
    const b = ws().openTab(customer('k1'))
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, b])
    expect(ws().activeTabId).toBe(b)
    expect(ws().openTab(doc('a'))).toBe(a)
    expect(ws().tabs).toHaveLength(3)
    expect(ws().activeTabId).toBe(a)
    expect(ws().tabs.find((t) => t.id === a)?.title).toBe('Angebot 2026-001')
  })

  it('shows list pages in the home tab', () => {
    ws().openTab(doc('a'))
    const id = ws().openTab({ page: 'customers', q: 'huber' })
    expect(id).toBe(HOME_TAB_ID)
    expect(ws().tabs[0]).toMatchObject({ target: { page: 'customers', q: 'huber' }, title: 'Kunden' })
    expect(ws().activeTabId).toBe(HOME_TAB_ID)
  })

  it('inserts new tabs right after the active tab', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    ws().focusTab(a)
    const c = ws().openTab(doc('c'))
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, c, b])
  })

  it('closes tabs, never the home tab, and focuses the most recently used tab', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    const c = ws().openTab(doc('c'))
    ws().focusTab(a)
    ws().focusTab(c)
    expect(ws().closeTab(c)).toBe(true)
    expect(ws().activeTabId).toBe(a)
    expect(ws().closeTab(HOME_TAB_ID)).toBe(false)
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, b])
  })

  it('navigate replaces the active detail tab but never a dirty one or the home tab', () => {
    const a = ws().openTab(doc('a'))
    expect(ws().navigate(doc('b'))).toBe(a)
    expect(ws().tabs.find((t) => t.id === a)?.target).toEqual(doc('b'))
    ws().setDirty(a, true)
    const other = ws().navigate(doc('c'))
    expect(other).not.toBe(a)
    expect(ws().tabs.find((t) => t.id === a)?.target).toEqual(doc('b'))
    ws().focusTab(HOME_TAB_ID)
    const fromHome = ws().navigate(customer('k'))
    expect(fromHome).not.toBe(HOME_TAB_ID)
    expect(ws().tabs[0]?.target.page).toBe('documents')
  })

  it('marks assistant tabs, limits them per call and can undo', () => {
    const before = ws().tabs
    const targets = Array.from({ length: 8 }, (_, i) => doc(`d${i}`))
    const ids = ws().openTabs(targets, { openedBy: 'assistant', layout: 'split' })
    expect(ids).toHaveLength(MAX_TABS_PER_CALL)
    expect(ws().tabs.filter((t) => t.openedBy === 'assistant')).toHaveLength(MAX_TABS_PER_CALL)
    expect(ws().layout).toBe('split')
    expect(ws().splitTabIds).toEqual([ids[0], ids[1]])
    expect(ws().notice?.message).toContain('Assistenten')
    ws().undoNotice()
    expect(ws().tabs).toEqual(before)
    expect(ws().layout).toBe('single')
    expect(ws().notice).toBeNull()
  })

  it('closeTabs for the assistant only closes clean assistant tabs', () => {
    const user = ws().openTab(doc('u'))
    const [agentClean, agentDirty] = ws().openTabs([doc('x'), doc('y')], { openedBy: 'assistant' })
    ws().setDirty(agentDirty!, true)
    expect(ws().closeTabs([user, agentClean!, agentDirty!], { onlyAssistant: true })).toEqual([agentClean])
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, user, agentDirty])
  })

  it('toggles a split with the most recently used other tab; focusing a third tab ends it', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    ws().toggleSplit()
    expect(ws().layout).toBe('split')
    expect(ws().splitTabIds).toEqual([a, b])
    ws().focusTab(a)
    expect(ws().layout).toBe('split')
    ws().focusTab(HOME_TAB_ID)
    expect(ws().layout).toBe('single')
    expect(ws().splitTabIds).toEqual([])
  })

  it('ends the split when one of its tabs is closed', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    ws().setSplit([a, b])
    ws().closeTab(a)
    expect(ws().layout).toBe('single')
    expect(ws().activeTabId).toBe(b)
  })

  it('reorders tabs but keeps the home tab first', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    ws().moveTab(b, 0)
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, b, a])
    ws().moveTab(HOME_TAB_ID, 2)
    expect(ws().tabs[0]?.id).toBe(HOME_TAB_ID)
  })

  it('keeps at most MAX_TABS tabs by closing the least recently used clean ones', () => {
    const first = ws().openTab(doc('first'))
    ws().setDirty(first, true)
    for (let i = 0; i < MAX_TABS + 3; i++) ws().openTab(doc(`d${i}`))
    expect(ws().tabs.length).toBeLessThanOrEqual(MAX_TABS)
    expect(ws().tabs.some((t) => t.id === first)).toBe(true)
    expect(ws().tabs[0]?.id).toBe(HOME_TAB_ID)
  })

  it('updateTarget changes filters in place, not the identity of a tab', () => {
    ws().updateTarget(HOME_TAB_ID, { page: 'documents', filter: { view: 'drafts' } })
    expect(ws().tabs[0]?.target).toEqual({ page: 'documents', filter: { view: 'drafts' } })
    const a = ws().openTab(customer('k1'))
    ws().updateTarget(a, { page: 'customer', id: 'k1', tab: 'files' })
    expect(ws().tabs.find((t) => t.id === a)?.target).toEqual({ page: 'customer', id: 'k1', tab: 'files' })
    ws().updateTarget(a, customer('k2'))
    expect(ws().tabs.find((t) => t.id === a)?.target).toEqual({ page: 'customer', id: 'k1', tab: 'files' })
  })

  it('starts a fresh workspace for another user', () => {
    ws().ensureUser('u1')
    ws().openTab(doc('a'))
    ws().ensureUser('u1')
    expect(ws().tabs).toHaveLength(2)
    ws().ensureUser('u2')
    expect(ws().tabs).toHaveLength(1)
    expect(ws().userId).toBe('u2')
  })
})

describe('persistence', () => {
  it('restores valid data and drops broken, duplicate or unknown entries', () => {
    const restored = restoreWorkspace({
      tabs: [
        { id: 'x', target: { page: 'document', id: 'a' }, title: 'A', dirty: true, openedBy: 'assistant' },
        { id: 'y', target: { page: 'document', id: 'a' }, title: 'A again', dirty: false, openedBy: 'user' },
        { id: HOME_TAB_ID, target: { page: 'catalog', q: 'kugelhahn' }, title: 'Artikel', dirty: false, openedBy: 'user' },
      ],
      activeTabId: 'gone',
      layout: 'split',
      splitTabIds: ['x', 'gone'],
      userId: 'u1',
      recent: ['x', 'gone'],
    })
    expect(restored.tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, 'x'])
    expect(restored.tabs[1]?.dirty).toBe(false)
    expect(restored.activeTabId).toBe(HOME_TAB_ID)
    expect(restored.layout).toBe('single')
    expect(restored.recent).toEqual(['x'])
  })

  it('falls back to a fresh workspace for garbage', () => {
    expect(restoreWorkspace({ tabs: 'nope' }).tabs).toHaveLength(1)
    expect(restoreWorkspace(null).activeTabId).toBe(HOME_TAB_ID)
    expect(restoreWorkspace({ tabs: [{ id: 'x', target: { page: 'nowhere' }, title: '' }], activeTabId: 'x' }).tabs).toHaveLength(1)
  })

  it('persists to localStorage and survives storage errors', async () => {
    const store = createWorkspaceStore({ persist: true })
    store.getState().openTab(doc('a'), { title: 'Angebot' })
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { state?: { tabs?: unknown[] } }
    expect(saved.state?.tabs).toHaveLength(2)

    const original = Storage.prototype.setItem
    Storage.prototype.setItem = () => {
      throw new Error('QuotaExceededError')
    }
    try {
      expect(() => store.getState().openTab(doc('b'))).not.toThrow()
      expect(() => safeStorage.setItem('k', 'v')).not.toThrow()
    } finally {
      Storage.prototype.setItem = original
    }
  })
})

describe('assistant facade', () => {
  const ws = () => workspaceStore.getState()
  beforeEach(() => ws().reset())

  it('validates targets from the model (invalid ones throw, nothing changes)', () => {
    expect(() => workspace.openTab({ page: 'document' } as unknown as AppTarget)).toThrow()
    expect(() => workspace.openTab({ page: 'nonsense', id: 'x' } as unknown as AppTarget)).toThrow()
    expect(() => workspace.openTabs([doc('a'), { page: 'customer' } as unknown as AppTarget])).toThrow()
    expect(() => workspace.navigate({ page: 'documents', filter: { view: 'bogus' } } as unknown as AppTarget)).toThrow()
    expect(ws().tabs).toHaveLength(1)
    expect(workspace.openTab(doc('a'))).not.toBe(HOME_TAB_ID)
  })

  it('closes only tabs the assistant opened, never ones with unsaved changes', () => {
    const user = ws().openTab(doc('u'))
    const [clean, dirty] = workspace.openTabs([doc('x'), doc('y')])
    ws().setDirty(dirty!, true)
    expect(workspace.closeTab(user)).toBe(false)
    expect(workspace.closeTab(dirty!)).toBe(false)
    expect(workspace.closeTab(clean!)).toBe(true)
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, user, dirty])
  })

  it('„Rückgängig“ undoes only the assistant’s change, not what the user did meanwhile', () => {
    const a = ws().openTab(doc('a'), { title: 'Angebot A' })
    workspace.openTabs([doc('x'), doc('y'), doc('z')], 'split')
    const [x, y, z] = ws()
      .tabs.filter((t) => t.openedBy === 'assistant')
      .map((t) => t.id)
    // Meanwhile the user renames a tab, opens another one and starts editing one of the assistant's tabs.
    ws().setTitle(a, 'Angebot A (geändert)')
    const b = ws().openTab(doc('b'), { background: true })
    ws().setDirty(z!, true)
    ws().undoNotice()
    expect(
      ws()
        .tabs.map((t) => t.id)
        .sort(),
    ).toEqual([HOME_TAB_ID, a, z, b].sort())
    expect(ws().tabs.find((t) => t.id === a)?.title).toBe('Angebot A (geändert)')
    expect(ws().activeTabId).toBe(a)
    expect(ws().layout).toBe('single')
    expect([x, y].some((id) => ws().tabs.some((t) => t.id === id))).toBe(false)
    expect(ws().notice).toBeNull()
  })

  it('„Rückgängig“ gives the home tab its list back', () => {
    ws().openTab({ page: 'customers', q: 'huber' })
    workspace.navigate({ page: 'documents', filter: { view: 'open-invoices' } })
    workspace.openTabs([{ page: 'documents', filter: { view: 'drafts' } }])
    ws().undoNotice()
    expect(ws().tabs[0]?.target).toMatchObject({ page: 'documents', filter: { view: 'open-invoices' } })
  })
})
