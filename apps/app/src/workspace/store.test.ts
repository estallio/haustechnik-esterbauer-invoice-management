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

  it('opens background tabs without focusing them, in the order they were opened (like a browser)', () => {
    const a = ws().openTab(doc('a'))
    const z = ws().openTab(doc('z'))
    ws().focusTab(a)
    const b = ws().openTab(doc('b'), { background: true })
    const c = ws().openTab(doc('c'), { background: true })
    expect(ws().activeTabId).toBe(a)
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, b, c, z])
    // an open one is not opened twice and stays where it is
    expect(ws().openTab(doc('b'), { background: true })).toBe(b)
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, b, c, z])
    // after focusing another tab, the next background tab goes right after that one again
    ws().focusTab(z)
    ws().focusTab(a)
    const d = ws().openTab(doc('d'), { background: true })
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, d, b, c, z])
    expect(ws().activeTabId).toBe(a)
  })

  it('a list opened in the background is shown in the home tab without switching to it', () => {
    const a = ws().openTab(doc('a'))
    expect(ws().openTab({ page: 'customers' }, { background: true })).toBe(HOME_TAB_ID)
    expect(ws().activeTabId).toBe(a)
    expect(ws().tabs[0]!.target).toEqual({ page: 'customers' })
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

  it('toggles a split: the active tab moves into a second group next to the most recently used tab', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    ws().toggleSplit()
    expect(ws().layout).toBe('split')
    expect(ws().groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, a], [b]])
    expect(ws().splitTabIds).toEqual([a, b])
    expect(ws().activeTabId).toBe(b)
    // Focus follows the clicked tab/group; focusing another tab of a group keeps the split.
    ws().focusTab(a)
    expect(ws().activeGroupId).toBe(ws().groups[0]!.id)
    ws().focusTab(HOME_TAB_ID)
    expect(ws().layout).toBe('split')
    expect(ws().splitTabIds).toEqual([HOME_TAB_ID, b])
    ws().focusGroup(ws().groups[1]!.id)
    expect(ws().activeTabId).toBe(b)
    ws().toggleSplit()
    expect(ws().layout).toBe('single')
    expect(ws().groups).toHaveLength(1)
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, b])
    expect(ws().activeTabId).toBe(b)
  })

  it('merges back to one group when the last tab of a group is closed', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    const c = ws().openTab(doc('c'))
    ws().setSplit([a, b])
    expect(ws().groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, a, c], [b]])
    // closing a tab of the left group keeps the split, the group shows its most recently used tab
    ws().focusTab(c)
    ws().closeTab(c)
    expect(ws().layout).toBe('split')
    expect(ws().groups[0]!.activeTabId).toBe(a)
    ws().closeTab(b)
    expect(ws().layout).toBe('single')
    expect(ws().groups).toHaveLength(1)
    expect(ws().activeTabId).toBe(a)
  })

  it('new tabs open in the active group, or in the other one', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    ws().setSplit([a, b])
    const c = ws().openTab(doc('c'))
    expect(ws().groups[1]!.tabIds).toEqual([b, c])
    const d = ws().openTab(doc('d'), { group: 'other' })
    expect(ws().groups[0]!.tabIds).toEqual([HOME_TAB_ID, a, d])
    expect(ws().activeGroupId).toBe(ws().groups[0]!.id)
    // an open tab requested in the other group moves there
    ws().openTab(doc('a'), { group: 'other' })
    expect(ws().groups.map((g) => g.tabIds)).toEqual([
      [HOME_TAB_ID, d],
      [b, c, a],
    ])
    expect(ws().activeTabId).toBe(a)
    // list pages always use the home tab (left group)
    expect(ws().openTab({ page: 'customers' }, { group: 'other' })).toBe(HOME_TAB_ID)
    expect(ws().groups[0]!.activeTabId).toBe(HOME_TAB_ID)
  })

  it('opens a second group when a tab is opened in the other group of a single one', () => {
    ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'), { group: 'other' })
    expect(ws().layout).toBe('split')
    expect(ws().groups[1]!.tabIds).toEqual([b])
  })

  it('moves tabs between groups (drag & drop) and keeps the home tab first in the left group', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    const c = ws().openTab(doc('c'))
    // to the right edge: new group
    ws().moveTabToGroup(b, 'new')
    expect(ws().groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, a, c], [b]])
    expect(ws().activeTabId).toBe(b)
    // into the right group at a position
    ws().moveTabToGroup(a, ws().groups[1]!.id, 0)
    expect(ws().groups.map((g) => g.tabIds)).toEqual([
      [HOME_TAB_ID, c],
      [a, b],
    ])
    // never before the home tab; the home tab itself stays
    ws().moveTabToGroup(a, ws().groups[0]!.id, 0)
    expect(ws().groups[0]!.tabIds).toEqual([HOME_TAB_ID, a, c])
    ws().moveTabToGroup(HOME_TAB_ID, ws().groups[1]!.id)
    expect(ws().groups[0]!.tabIds[0]).toBe(HOME_TAB_ID)
    // „new“ with two groups: into the right one; moving its last tab away merges back
    ws().moveTabToGroup(c, 'new')
    expect(ws().groups.map((g) => g.tabIds)).toEqual([
      [HOME_TAB_ID, a],
      [b, c],
    ])
    ws().moveTabToGroup(b, ws().groups[0]!.id)
    ws().moveTabToGroup(c, ws().groups[0]!.id)
    expect(ws().groups).toHaveLength(1)
    expect(ws().layout).toBe('single')
    expect(ws().tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, a, b, c])
  })

  it('closeOtherTabs closes only the clean tabs of the same group', () => {
    const a = ws().openTab(doc('a'))
    const b = ws().openTab(doc('b'))
    const c = ws().openTab(doc('c'))
    const d = ws().openTab(doc('d'))
    ws().setSplit([a, d])
    ws().setDirty(b, true)
    ws().closeOtherTabs(a)
    expect(ws().groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, a, b], [d]])
    expect(ws().tabs.some((t) => t.id === c)).toBe(false)
    expect(ws().activeTabId).toBe(a)
  })

  it('keeps unchanged groups and tabs identical (no needless re-renders)', () => {
    const a = ws().openTab(doc('a'))
    const before = ws()
    ws().setTitle(a, 'Neu')
    expect(ws().groups).toBe(before.groups)
    ws().dismissNotice()
    ws().setDirty(a, false)
    expect(ws().tabs).toBe(ws().tabs)
  })

  it('reorders tabs within their group but keeps the home tab first', () => {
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

  it('converts the format before tab groups (a split becomes two groups) and restores groups', () => {
    const tab = (id: string) => ({ id, target: { page: 'document', id }, title: id, dirty: false, openedBy: 'user' })
    const v1 = restoreWorkspace({
      tabs: [
        { id: HOME_TAB_ID, target: { page: 'documents' }, title: 'Belege', dirty: false, openedBy: 'user' },
        tab('a'),
        tab('b'),
        tab('c'),
      ],
      activeTabId: 'b',
      layout: 'split',
      splitTabIds: ['a', 'b'],
      userId: 'u1',
      recent: ['b', 'a'],
    })
    expect(v1.groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, 'a', 'c'], ['b']])
    expect(v1.splitTabIds).toEqual(['a', 'b'])
    expect(v1.activeTabId).toBe('b')

    const v2 = restoreWorkspace({
      tabs: [tab('a'), tab('b'), { id: HOME_TAB_ID, target: { page: 'catalog' }, title: 'Artikel', dirty: false, openedBy: 'user' }],
      groups: [
        { id: 'main', tabIds: ['a', 'gone'], activeTabId: 'gone' },
        { id: 'g2', tabIds: ['b', HOME_TAB_ID], activeTabId: 'b' },
        { id: 'g3', tabIds: [], activeTabId: '' },
      ],
      activeGroupId: 'g2',
      userId: 'u1',
      recent: ['a'],
    })
    // the home tab is first in the left group, unknown ids are dropped, empty groups disappear
    expect(v2.groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, 'a'], ['b']])
    expect(v2.groups[0]!.activeTabId).toBe('a')
    expect(v2.activeTabId).toBe('b')
    expect(v2.tabs.map((t) => t.id)).toEqual([HOME_TAB_ID, 'a', 'b'])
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

  it('describes the groups in the active view', () => {
    const [x, y] = workspace.openTabs([doc('x'), doc('y')], 'split')
    const view = workspace.activeView()
    expect(view.layout).toBe('split')
    expect(view.groups.map((g) => g.tabIds)).toEqual([[HOME_TAB_ID, x], [y]])
    expect(view.activeGroupId).toBe(view.groups[0]!.id)
    expect(view.tabs.find((t) => t.id === y)?.groupId).toBe(view.groups[1]!.id)
    workspace.split(null)
    expect(workspace.activeView().groups).toHaveLength(1)
  })

  it('„Rückgängig“ gives the home tab its list back', () => {
    ws().openTab({ page: 'customers', q: 'huber' })
    workspace.navigate({ page: 'documents', filter: { view: 'open-invoices' } })
    workspace.openTabs([{ page: 'documents', filter: { view: 'drafts' } }])
    ws().undoNotice()
    expect(ws().tabs[0]?.target).toMatchObject({ page: 'documents', filter: { view: 'open-invoices' } })
  })
})
