// Workspace: open tabs in up to two tab groups side by side (like editor groups in VS Code), active group and tab
// (docs/AGENT-KONZEPT.md § 4). A plain zustand store (no React needed), so the assistant's UI tools can call
// `workspace.openTab(…)` etc. directly. Persisted per user in localStorage.
//
// Model: `tabs` holds every tab (in display order: first group, then second group); `groups` says which tabs belong
// to which group, in which order, and which tab each group shows. The first group always starts with the home tab
// (list pages). A group without tabs disappears (closing the last tab of the right group merges back to one group).
// `activeTabId`, `layout` and `splitTabIds` are derived (kept for the assistant and existing callers).
import { useStore } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { StateStorage } from 'zustand/middleware'
import { createStore } from 'zustand/vanilla'
import { z } from 'zod'
import { AppTargetSchema, defaultTitle, isListTarget, sameTarget, targetKey } from './targets'
import type { AppTarget } from './targets'

export type OpenedBy = 'user' | 'assistant'

export interface WorkspaceTab {
  id: string
  target: AppTarget
  /** „Angebot 2026-018 · Berger“ */
  title: string
  /** Unsaved changes (editor, phase 2). Dirty tabs are never closed or replaced by the assistant. */
  dirty: boolean
  openedBy: OpenedBy
}

/** Tabs shown in one pane, with their own tab bar. */
export interface TabGroup {
  id: string
  /** Order of the tabs in the group's tab bar (the first group starts with the home tab). */
  tabIds: string[]
  /** The tab the group shows. */
  activeTabId: string
}

export type WorkspaceLayout = 'single' | 'split'

/** Where a tab opens: in the active group (default), the other group (split view, created if needed) or a group id. */
export type GroupTarget = 'active' | 'other' | (string & {})

/** Banner after the assistant changed the view (with undo). */
export interface WorkspaceNotice {
  message: string
  tabIds: string[]
  undo: AssistantChange | null
}

/** What „Rückgängig“ undoes: only the assistant's own change, not what the user did in the tabs meanwhile. */
export interface AssistantChange {
  /** Tabs the assistant opened (closed again if they have no unsaved changes). */
  created: string[]
  /** The home tab before, if the assistant showed a list in it. */
  home: WorkspaceTab | null
  /** Groups and the active group before. */
  groups: TabGroup[]
  activeGroupId: string
}

export interface WorkspaceState {
  tabs: WorkspaceTab[]
  /** One group, or two side by side (left, right). */
  groups: TabGroup[]
  activeGroupId: string
  /** Derived: the active group's tab. */
  activeTabId: string
  /** Derived: `split` with two groups. */
  layout: WorkspaceLayout
  /** Derived: the tabs shown side by side (each group's tab), empty without split. */
  splitTabIds: string[]
  /** Owner of the persisted workspace; another user starts with a fresh workspace. */
  userId: string | null
  /** Most recently used tab ids, newest first (focus after closing, split partner). */
  recent: string[]
  notice: WorkspaceNotice | null
  /**
   * The tab opened last in the background from a group's tab (middle click, Ctrl/⌘ click): the next one opens after it,
   * like in a browser (several links in a row keep their order). Reset by focusing a tab; not persisted.
   */
  backgroundChain: { groupId: string; openerId: string; tabId: string } | null
}

export interface OpenOptions {
  openedBy?: OpenedBy
  title?: string
  /**
   * Open without focusing (middle click / Ctrl/⌘ click on a link). Several in a row open one after the other, after the
   * group's tab – like background tabs in a browser.
   */
  background?: boolean
  /** Group to open the tab in (list pages always use the home tab). An open tab is moved there. */
  group?: GroupTarget
}

export interface WorkspaceActions {
  /** Opens (or focuses) the target. List pages go to the home tab; a document/customer that is open is focused. */
  openTab(target: AppTarget, options?: OpenOptions): string
  /**
   * Several tabs at once, optionally side by side (the first in the left group, the others in the right group;
   * assistant: max. {@link MAX_TABS_PER_CALL} per call). Assistant calls show a notice with undo.
   */
  openTabs(targets: AppTarget[], options?: { openedBy?: OpenedBy; layout?: WorkspaceLayout }): string[]
  /**
   * Shows the target in the active tab (list pages: home tab). If the active tab has unsaved changes or is the home
   * tab, the target opens in a new tab instead – nothing is ever discarded.
   */
  navigate(target: AppTarget, options?: OpenOptions): string
  /** Shows the tab in its group and makes that group active. */
  focusTab(id: string): void
  /** Makes the group active (focus follows the clicked pane). */
  focusGroup(groupId: string): void
  /** Closes a tab (not the home tab). Returns false if it can't be closed. */
  closeTab(id: string): boolean
  /** Closes several tabs; `onlyAssistant` (assistant tool) only closes clean tabs the assistant opened. */
  closeTabs(ids: string[], options?: { onlyAssistant?: boolean }): string[]
  /** Closes the other clean tabs of the tab's group. */
  closeOtherTabs(id: string): void
  /** Moves a tab within its group (the home tab stays first). */
  moveTab(id: string, toIndex: number): void
  /**
   * Moves a tab to a group (`'new'`: a new group on the right, i.e. split; with two groups the right one) at an index
   * (default: after the group's tab) and focuses it. The home tab stays in the first group.
   */
  moveTabToGroup(id: string, groupId: string | 'new', index?: number): void
  /** Changes the target of a tab in place (filters of a list, sub tab of a customer). */
  updateTarget(id: string, target: AppTarget): void
  setTitle(id: string, title: string): void
  setDirty(id: string, dirty: boolean): void
  /** Two tabs side by side: the first in the left group, the second in the right group (`null` merges the groups). */
  setSplit(ids: [string, string] | null): void
  /** Moves the active tab next to the most recently used other tab (or merges the groups). */
  toggleSplit(): void
  undoNotice(): void
  dismissNotice(): void
  /** Starts a fresh workspace for this user if the persisted one belongs to someone else. */
  ensureUser(userId: string): void
  reset(): void
}

export type Workspace = WorkspaceState & WorkspaceActions

export const HOME_TAB_ID = 'home'
export const MAIN_GROUP_ID = 'main'
export const MAX_GROUPS = 2
export const MAX_TABS = 12
export const MAX_TABS_PER_CALL = 6
export const STORAGE_KEY = 'hte.workspace.v1'

const homeTab = (target: AppTarget = { page: 'documents' }): WorkspaceTab => ({
  id: HOME_TAB_ID,
  target,
  title: defaultTitle(target),
  dirty: false,
  openedBy: 'user',
})

const initialState = (): WorkspaceState => ({
  tabs: [homeTab()],
  groups: [{ id: MAIN_GROUP_ID, tabIds: [HOME_TAB_ID], activeTabId: HOME_TAB_ID }],
  activeGroupId: MAIN_GROUP_ID,
  activeTabId: HOME_TAB_ID,
  layout: 'single',
  splitTabIds: [],
  userId: null,
  recent: [HOME_TAB_ID],
  notice: null,
  backgroundChain: null,
})

let counter = 0
function newId(prefix: string): string {
  counter += 1
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)
  return `${prefix}-${random}-${counter}`
}

const touch = (recent: string[], id: string) => [id, ...recent.filter((r) => r !== id)]
const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i])

/** The parts of the state the layout is built from. */
type Base = Pick<WorkspaceState, 'tabs' | 'groups' | 'activeGroupId' | 'recent'>
type Derived = Pick<WorkspaceState, 'tabs' | 'groups' | 'activeGroupId' | 'activeTabId' | 'layout' | 'splitTabIds'>

/**
 * Brings groups and tabs into a consistent shape: every tab in exactly one group, the home tab first in the first
 * group, no empty groups (merge back), at most {@link MAX_GROUPS}, a valid tab per group and active group; derives
 * `activeTabId`/`layout`/`splitTabIds` and the tab order. Unchanged parts keep their identity (fewer re-renders).
 */
export function settle(state: Base, previous?: Pick<WorkspaceState, 'tabs' | 'groups'>): Derived {
  const byId = new Map(state.tabs.map((t) => [t.id, t]))
  const seen = new Set<string>()
  let groups = state.groups.map((g) => ({
    ...g,
    tabIds: g.tabIds.filter((id) => {
      if (!byId.has(id) || seen.has(id) || id === HOME_TAB_ID) return false
      seen.add(id)
      return true
    }),
  }))
  if (groups.length === 0) groups = [{ id: MAIN_GROUP_ID, tabIds: [], activeTabId: HOME_TAB_ID }]
  // Too many groups (restored data): the extra ones join the last allowed group.
  while (groups.length > MAX_GROUPS) {
    const extra = groups.pop()!
    groups[groups.length - 1]!.tabIds.push(...extra.tabIds)
  }
  // Tabs in no group: into the active group.
  const orphans = state.tabs.filter((t) => t.id !== HOME_TAB_ID && !seen.has(t.id)).map((t) => t.id)
  if (orphans.length > 0) (groups.find((g) => g.id === state.activeGroupId) ?? groups[0]!).tabIds.push(...orphans)
  groups[0]!.tabIds.unshift(HOME_TAB_ID)
  groups = groups.filter((g) => g.tabIds.length > 0)
  groups = groups.map((g) => {
    const activeTabId = g.tabIds.includes(g.activeTabId)
      ? g.activeTabId
      : (state.recent.find((id) => g.tabIds.includes(id)) ?? g.tabIds[0]!)
    const old = previous?.groups.find((p) => p.id === g.id)
    return old && old.activeTabId === activeTabId && sameIds(old.tabIds, g.tabIds) ? old : { ...g, activeTabId }
  })
  if (previous && groups.length === previous.groups.length && groups.every((g, i) => g === previous.groups[i])) groups = previous.groups
  const activeGroup = groups.find((g) => g.id === state.activeGroupId) ?? groups[0]!
  const ordered = groups.flatMap((g) => g.tabIds.map((id) => byId.get(id)!))
  const tabs = ordered.length === state.tabs.length && ordered.every((t, i) => t === state.tabs[i]) ? state.tabs : ordered
  const split = groups.length === 2
  return {
    tabs,
    groups,
    activeGroupId: activeGroup.id,
    activeTabId: activeGroup.activeTabId,
    layout: split ? 'split' : 'single',
    splitTabIds: split ? groups.map((g) => g.activeTabId) : [],
  }
}

/** The group a tab belongs to. */
export const groupOf = (state: Pick<WorkspaceState, 'groups'>, tabId: string): TabGroup | undefined =>
  state.groups.find((g) => g.tabIds.includes(tabId))

/** Removes the tab from its group and inserts it into another one (index: position in the group's tab bar). */
function insertInto(groups: TabGroup[], id: string, groupId: string, index?: number): TabGroup[] {
  const without = groups.map((g) => (g.tabIds.includes(id) ? { ...g, tabIds: g.tabIds.filter((t) => t !== id) } : g))
  return without.map((g) => {
    if (g.id !== groupId) return g
    const tabIds = [...g.tabIds]
    const after = tabIds.indexOf(g.activeTabId)
    let at = index ?? (after < 0 ? tabIds.length : after + 1)
    // The home tab stays first.
    if (tabIds[0] === HOME_TAB_ID) at = Math.max(1, at)
    tabIds.splice(Math.max(0, Math.min(at, tabIds.length)), 0, id)
    return { ...g, tabIds }
  })
}

/** Resolves a group target; `other` creates the right group if there is only one (returned in `groups`). */
function resolveGroup(state: Base, target: GroupTarget | undefined): { groups: TabGroup[]; groupId: string } {
  const active = state.groups.find((g) => g.id === state.activeGroupId) ?? state.groups[0]!
  if (!target || target === 'active') return { groups: state.groups, groupId: active.id }
  if (target === 'other') {
    const other = state.groups.find((g) => g.id !== active.id)
    if (other) return { groups: state.groups, groupId: other.id }
    const created: TabGroup = { id: newId('g'), tabIds: [], activeTabId: '' }
    return { groups: [...state.groups, created], groupId: created.id }
  }
  return state.groups.some((g) => g.id === target)
    ? { groups: state.groups, groupId: target }
    : { groups: state.groups, groupId: active.id }
}

/** localStorage that never throws (private mode, quota, disabled storage). */
export const safeStorage: StateStorage = {
  getItem: (name) => {
    try {
      return globalThis.localStorage?.getItem(name) ?? null
    } catch {
      return null
    }
  },
  setItem: (name, value) => {
    try {
      globalThis.localStorage?.setItem(name, value)
    } catch {
      // storage full or unavailable – the workspace just isn't remembered
    }
  },
  removeItem: (name) => {
    try {
      globalThis.localStorage?.removeItem(name)
    } catch {
      // ignore
    }
  },
}

const PersistedSchema = z.object({
  tabs: z
    .array(
      z.object({
        id: z.string().min(1),
        target: AppTargetSchema,
        title: z.string(),
        dirty: z.boolean().catch(false),
        openedBy: z.enum(['user', 'assistant']).catch('user'),
      }),
    )
    .min(1),
  groups: z
    .array(z.object({ id: z.string().min(1), tabIds: z.array(z.string()), activeTabId: z.string() }))
    .optional()
    .catch(undefined),
  activeGroupId: z.string().optional().catch(undefined),
  // version 1 (before tab groups)
  activeTabId: z.string().optional().catch(undefined),
  layout: z.enum(['single', 'split']).catch('single'),
  splitTabIds: z.array(z.string()).catch([]),
  userId: z.string().nullable().catch(null),
  recent: z.array(z.string()).catch([]),
})

/** Validates persisted data (also the format before tab groups); anything broken falls back to a fresh workspace. */
export function restoreWorkspace(persisted: unknown): WorkspaceState {
  const parsed = PersistedSchema.safeParse(persisted)
  if (!parsed.success) return initialState()
  const data = parsed.data
  const tabs: WorkspaceTab[] = []
  const seen = new Set<string>()
  for (const tab of data.tabs) {
    const key = tab.id === HOME_TAB_ID ? HOME_TAB_ID : targetKey(tab.target)
    if (seen.has(key) || seen.has(tab.id)) continue
    seen.add(key)
    seen.add(tab.id)
    // Unsaved changes are not persisted (the editor state is gone after a reload).
    tabs.push({ ...tab, dirty: false })
  }
  if (!tabs.some((t) => t.id === HOME_TAB_ID)) tabs.unshift(homeTab())
  const home = tabs.findIndex((t) => t.id === HOME_TAB_ID)
  if (!isListTarget(tabs[home]!.target)) tabs[home] = homeTab()
  const ids = new Set(tabs.map((t) => t.id))
  const recent = data.recent.filter((id) => ids.has(id))
  let groups: TabGroup[]
  let activeGroupId: string
  if (data.groups && data.groups.length > 0) {
    groups = data.groups
    activeGroupId = data.activeGroupId ?? groups[0]!.id
  } else {
    // Version 1: one list of tabs, optionally two of them side by side.
    const split = data.layout === 'split' && data.splitTabIds.length === 2 && data.splitTabIds.every((id) => ids.has(id))
    const right = split ? [data.splitTabIds[1]!, data.splitTabIds[0]!].find((id) => id !== HOME_TAB_ID) : undefined
    const active = data.activeTabId && ids.has(data.activeTabId) ? data.activeTabId : HOME_TAB_ID
    const left = split ? data.splitTabIds.find((id) => id !== right)! : active
    groups = [{ id: MAIN_GROUP_ID, tabIds: tabs.map((t) => t.id).filter((id) => id !== right), activeTabId: left }]
    if (right) groups.push({ id: 'right', tabIds: [right], activeTabId: right })
    activeGroupId = right && active === right ? 'right' : MAIN_GROUP_ID
  }
  const derived = settle({ tabs, groups, activeGroupId, recent })
  return { ...derived, userId: data.userId, recent, notice: null, backgroundChain: null }
}

export function createWorkspaceStore(options: { persist?: boolean } = {}) {
  const creator = (set: (fn: (s: Workspace) => Partial<Workspace>) => void, get: () => Workspace): Workspace => {
    /** Applies a change and settles the layout. */
    const commit = (fn: (state: Workspace) => Partial<WorkspaceState> | null) =>
      set((state) => {
        const patch = fn(state)
        if (!patch) return {}
        const next = { ...state, ...patch }
        return { ...patch, ...settle(next, state) }
      })

    /** Focus a tab: its group becomes active and shows it. */
    const focusPatch = (state: Base, id: string): Partial<WorkspaceState> => {
      const group = groupOf(state, id)
      if (!group) return {}
      return {
        groups: state.groups.map((g) => (g.id === group.id && g.activeTabId !== id ? { ...g, activeTabId: id } : g)),
        activeGroupId: group.id,
        recent: touch(state.recent, id),
        backgroundChain: null,
      }
    }

    /** Adds a tab (or reuses one) without focusing; returns the changed tabs/groups and the id. */
    const place = (
      state: Workspace | (Base & Workspace),
      target: AppTarget,
      opts: OpenOptions,
    ): Pick<WorkspaceState, 'tabs' | 'groups'> & { id: string; chain?: WorkspaceState['backgroundChain'] } => {
      if (isListTarget(target)) {
        const tabs = state.tabs.map((t) =>
          t.id === HOME_TAB_ID ? { ...t, target, title: opts.title ?? defaultTitle(target), openedBy: opts.openedBy ?? 'user' } : t,
        )
        return { tabs, groups: state.groups, id: HOME_TAB_ID }
      }
      const key = targetKey(target)
      const existing = state.tabs.find((t) => t.id !== HOME_TAB_ID && targetKey(t.target) === key)
      if (existing) {
        const tabs = state.tabs.map((t) =>
          t.id === existing.id ? { ...t, target: { ...target }, ...(opts.title ? { title: opts.title } : {}) } : t,
        )
        let groups = state.groups
        if (opts.group && opts.group !== 'active') {
          const resolved = resolveGroup(state, opts.group)
          if (groupOf(state, existing.id)?.id !== resolved.groupId) groups = insertInto(resolved.groups, existing.id, resolved.groupId)
        }
        return { tabs, groups, id: existing.id }
      }
      const tab: WorkspaceTab = {
        id: newId('t'),
        target,
        title: opts.title ?? defaultTitle(target),
        dirty: false,
        openedBy: opts.openedBy ?? 'user',
      }
      // New tabs go right after the group's tab (like a browser); background tabs after the ones opened before them.
      const resolved = resolveGroup(state, opts.group)
      const group = resolved.groups.find((g) => g.id === resolved.groupId)
      const chain = state.backgroundChain
      const previous =
        opts.background && group && chain && chain.groupId === group.id && chain.openerId === group.activeTabId
          ? group.tabIds.indexOf(chain.tabId)
          : -1
      const groups = insertInto(resolved.groups, tab.id, resolved.groupId, previous >= 0 ? previous + 1 : undefined)
      const tabs = evict([...state.tabs, tab], { ...state, groups }, tab.id)
      const opener = group?.activeTabId
      return {
        tabs,
        groups,
        id: tab.id,
        chain: opts.background && opener ? { groupId: resolved.groupId, openerId: opener, tabId: tab.id } : undefined,
      }
    }

    /** Keeps at most MAX_TABS: closes the least recently used clean tabs that are not shown. */
    const evict = (tabs: WorkspaceTab[], state: Pick<WorkspaceState, 'groups' | 'recent'>, keepId: string): WorkspaceTab[] => {
      let result = tabs
      while (result.length > MAX_TABS) {
        const shown = new Set([HOME_TAB_ID, keepId, ...state.groups.map((g) => g.activeTabId)])
        const candidates = result.filter((t) => !shown.has(t.id) && !t.dirty)
        if (candidates.length === 0) break
        const rank = (id: string) => {
          const index = state.recent.indexOf(id)
          return index < 0 ? Number.MAX_SAFE_INTEGER : index
        }
        const victim = candidates.reduce((a, b) => (rank(b.id) > rank(a.id) ? b : a))
        result = result.filter((t) => t.id !== victim.id)
      }
      return result
    }

    const withoutTabs = (state: Base, ids: Set<string>): Partial<WorkspaceState> => {
      const recent = state.recent.filter((id) => !ids.has(id))
      return {
        tabs: state.tabs.filter((t) => !ids.has(t.id)),
        recent,
        // settle() picks the most recently used tab of a group whose tab was closed and drops empty groups
        groups: state.groups.map((g) => (g.tabIds.some((id) => ids.has(id)) ? { ...g, tabIds: g.tabIds.filter((id) => !ids.has(id)) } : g)),
      }
    }

    return {
      ...initialState(),

      openTab(target, opts = {}) {
        let id = HOME_TAB_ID
        commit((state) => {
          const placed = place(state, target, opts)
          id = placed.id
          if (opts.background)
            return { tabs: placed.tabs, groups: placed.groups, ...(placed.chain ? { backgroundChain: placed.chain } : {}) }
          return { tabs: placed.tabs, ...focusPatch({ ...state, tabs: placed.tabs, groups: placed.groups }, placed.id) }
        })
        return id
      },

      openTabs(targets, opts = {}) {
        const openedBy = opts.openedBy ?? 'user'
        const list = openedBy === 'assistant' ? targets.slice(0, MAX_TABS_PER_CALL) : targets
        const before = get()
        const existing = new Set(before.tabs.map((t) => t.id))
        const ids: string[] = []
        commit((state) => {
          let current: Base & Workspace = state
          for (const target of list) {
            const placed = place(current, target, { openedBy })
            ids.push(placed.id)
            const base = { ...current, tabs: placed.tabs, groups: placed.groups }
            current = { ...base, ...focusPatch(base, placed.id) } as Base & Workspace
          }
          const detailIds = ids.filter((id) => id !== HOME_TAB_ID)
          const split = opts.layout === 'split' && detailIds.length >= 2
          const patch: Partial<WorkspaceState> = {
            tabs: current.tabs,
            groups: current.groups,
            activeGroupId: current.activeGroupId,
            recent: current.recent,
          }
          if (split) {
            // First target left, the others right; each group shows its first one, the left group is active.
            const left = current.groups[0]!
            const right = current.groups[1] ?? { id: newId('g'), tabIds: [], activeTabId: '' }
            let groups = current.groups[1] ? current.groups : [...current.groups, right]
            if (groupOf({ groups }, detailIds[0]!)?.id !== left.id) groups = insertInto(groups, detailIds[0]!, left.id)
            for (const id of detailIds.slice(1)) {
              if (groupOf({ groups }, id)?.id !== right.id) groups = insertInto(groups, id, right.id, Number.MAX_SAFE_INTEGER)
            }
            patch.groups = groups.map((g) =>
              g.id === left.id ? { ...g, activeTabId: detailIds[0]! } : g.id === right.id ? { ...g, activeTabId: detailIds[1]! } : g,
            )
            patch.activeGroupId = left.id
            patch.recent = touch(current.recent, detailIds[0]!)
          }
          if (openedBy === 'assistant' && ids.length > 0) {
            const count = detailIds.length
            patch.notice = {
              message: split
                ? `Vom Assistenten geöffnet: ${count} Tabs nebeneinander`
                : `Vom Assistenten geöffnet: ${count === 1 ? '1 Tab' : `${count} Tabs`}`,
              tabIds: ids,
              undo: {
                created: ids.filter((id) => !existing.has(id)),
                home: ids.includes(HOME_TAB_ID) ? (before.tabs.find((t) => t.id === HOME_TAB_ID) ?? null) : null,
                groups: before.groups,
                activeGroupId: before.activeGroupId,
              },
            }
          }
          return patch
        })
        return ids
      },

      navigate(target, opts = {}) {
        const state = get()
        const active = state.tabs.find((t) => t.id === state.activeTabId)
        if (isListTarget(target) || !active || active.id === HOME_TAB_ID || active.dirty) return get().openTab(target, opts)
        const key = targetKey(target)
        const other = state.tabs.find((t) => t.id !== active.id && t.id !== HOME_TAB_ID && targetKey(t.target) === key)
        if (other) return get().openTab(target, opts)
        commit((s) => ({
          tabs: s.tabs.map((t) =>
            t.id === active.id
              ? {
                  ...t,
                  target,
                  title: targetKey(t.target) === key ? t.title : (opts.title ?? defaultTitle(target)),
                  openedBy: opts.openedBy ?? t.openedBy,
                }
              : t,
          ),
        }))
        return active.id
      },

      focusTab(id) {
        commit((state) => (state.tabs.some((t) => t.id === id) ? focusPatch(state, id) : null))
      },

      focusGroup(groupId) {
        const group = get().groups.find((g) => g.id === groupId)
        if (group && get().activeGroupId !== groupId) get().focusTab(group.activeTabId)
      },

      closeTab(id) {
        if (id === HOME_TAB_ID) return false
        const exists = get().tabs.some((t) => t.id === id)
        if (!exists) return false
        commit((state) => withoutTabs(state, new Set([id])))
        return true
      },

      closeTabs(ids, opts = {}) {
        const closable = get()
          .tabs.filter((t) => ids.includes(t.id) && t.id !== HOME_TAB_ID)
          .filter((t) => !opts.onlyAssistant || (t.openedBy === 'assistant' && !t.dirty))
          .map((t) => t.id)
        if (closable.length > 0) commit((state) => withoutTabs(state, new Set(closable)))
        return closable
      },

      closeOtherTabs(id) {
        const state = get()
        const group = groupOf(state, id)
        if (!group) return
        const others = state.tabs
          .filter((t) => group.tabIds.includes(t.id) && t.id !== id && t.id !== HOME_TAB_ID && !t.dirty)
          .map((t) => t.id)
        commit((s) => {
          const patch = withoutTabs(s, new Set(others))
          return { ...patch, ...focusPatch({ ...s, ...patch } as Base, id) }
        })
      },

      moveTab(id, toIndex) {
        commit((state) => {
          if (id === HOME_TAB_ID) return null
          const group = groupOf(state, id)
          if (!group) return null
          const without = group.tabIds.filter((t) => t !== id)
          const min = without[0] === HOME_TAB_ID ? 1 : 0
          const tabIds = [...without]
          tabIds.splice(Math.max(min, Math.min(toIndex, tabIds.length)), 0, id)
          if (sameIds(tabIds, group.tabIds)) return null
          return { groups: state.groups.map((g) => (g.id === group.id ? { ...g, tabIds } : g)) }
        })
      },

      moveTabToGroup(id, groupId, index) {
        commit((state) => {
          if (id === HOME_TAB_ID || !state.tabs.some((t) => t.id === id)) return null
          const from = groupOf(state, id)
          let groups = state.groups
          let to = groupId
          if (groupId === 'new') {
            if (groups.length >= MAX_GROUPS) to = groups[groups.length - 1]!.id
            else {
              const created: TabGroup = { id: newId('g'), tabIds: [], activeTabId: '' }
              groups = [...groups, created]
              to = created.id
            }
          }
          if (!groups.some((g) => g.id === to)) return null
          if (from?.id === to) {
            if (index === undefined) return focusPatch(state, id)
            const without = from.tabIds.filter((t) => t !== id)
            const tabIds = [...without]
            tabIds.splice(Math.max(without[0] === HOME_TAB_ID ? 1 : 0, Math.min(index, without.length)), 0, id)
            const moved = { ...state, groups: groups.map((g) => (g.id === to ? { ...g, tabIds } : g)) }
            return { groups: moved.groups, ...focusPatch(moved, id) }
          }
          const moved = { ...state, groups: insertInto(groups, id, to, index) }
          // A group without tabs disappears (settle); the moved tab is shown in its new group.
          return { groups: moved.groups, ...focusPatch(moved, id) }
        })
      },

      updateTarget(id, target) {
        commit((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || sameTarget(tab.target, target)) return null
          if (id === HOME_TAB_ID ? !isListTarget(target) : targetKey(tab.target) !== targetKey(target)) return null
          return {
            tabs: state.tabs.map((t) => (t.id === id ? { ...t, target, title: id === HOME_TAB_ID ? defaultTitle(target) : t.title } : t)),
          }
        })
      },

      setTitle(id, title) {
        commit((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.title === title) return null
          return { tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }
        })
      },

      setDirty(id, dirty) {
        commit((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.dirty === dirty) return null
          return { tabs: state.tabs.map((t) => (t.id === id ? { ...t, dirty } : t)) }
        })
      },

      setSplit(ids) {
        commit((state) => {
          if (!ids) {
            if (state.groups.length < 2) return null
            // Merge: all tabs in one group, the active tab stays shown.
            const merged: TabGroup = {
              id: state.groups[0]!.id,
              tabIds: state.groups.flatMap((g) => g.tabIds),
              activeTabId: state.activeTabId,
            }
            return { groups: [merged], activeGroupId: merged.id }
          }
          let [a, b] = ids
          if (a === b || !state.tabs.some((t) => t.id === a) || !state.tabs.some((t) => t.id === b)) return null
          // The home tab stays in the left group.
          if (b === HOME_TAB_ID) [a, b] = [b, a]
          const left = state.groups[0]!
          let groups = state.groups
          let right = groups[1]
          if (!right) {
            right = { id: newId('g'), tabIds: [], activeTabId: '' }
            groups = [...groups, right]
          }
          if (groupOf({ groups }, b)?.id !== right.id) groups = insertInto(groups, b, right.id)
          if (groupOf({ groups }, a)?.id !== left.id) groups = insertInto(groups, a, left.id)
          groups = groups.map((g) => (g.id === left.id ? { ...g, activeTabId: a } : g.id === right!.id ? { ...g, activeTabId: b } : g))
          const focus = state.activeTabId === a || state.activeTabId === b ? state.activeTabId : a
          return { groups, ...focusPatch({ ...state, groups }, focus) }
        })
      },

      toggleSplit() {
        const state = get()
        if (state.layout === 'split') return get().setSplit(null)
        const partner = state.recent.find((id) => id !== state.activeTabId && state.tabs.some((t) => t.id === id))
        if (partner) get().setSplit([partner, state.activeTabId])
      },

      undoNotice() {
        const notice = get().notice
        if (!notice) return
        const change = notice.undo
        if (!change) return set(() => ({ notice: null }))
        commit((state) => {
          // Close the tabs the assistant opened (never ones with unsaved changes), give the home tab its list back if
          // the user hasn't navigated it since, restore groups and focus. Everything else the user did stays.
          const closable = new Set(change.created.filter((id) => state.tabs.some((t) => t.id === id && !t.dirty)))
          const patch = withoutTabs(state, closable)
          let tabs = patch.tabs ?? state.tabs
          const home = tabs.find((t) => t.id === HOME_TAB_ID)
          if (change.home && home?.openedBy === 'assistant') tabs = tabs.map((t) => (t.id === HOME_TAB_ID ? change.home! : t))
          const exists = new Set(tabs.map((t) => t.id))
          const groups = change.groups.map((g) => ({ ...g, tabIds: g.tabIds.filter((id) => exists.has(id)) }))
          const placed = new Set(groups.flatMap((g) => g.tabIds))
          // Tabs opened meanwhile (or kept because of unsaved changes) stay, in their group if it still exists.
          for (const group of patch.groups ?? state.groups) {
            for (const id of group.tabIds) {
              if (placed.has(id) || !exists.has(id)) continue
              ;(groups.find((g) => g.id === group.id) ?? groups[0]!).tabIds.push(id)
              placed.add(id)
            }
          }
          return { ...patch, tabs, groups, activeGroupId: change.activeGroupId, notice: null }
        })
      },

      dismissNotice() {
        set(() => ({ notice: null }))
      },

      ensureUser(userId) {
        const state = get()
        if (state.userId === userId) return
        if (state.userId === null) {
          set(() => ({ userId }))
          return
        }
        set(() => ({ ...initialState(), userId }))
      },

      reset() {
        set(() => initialState())
      },
    }
  }

  if (!options.persist) return createStore<Workspace>()((set, get) => creator(set as never, get))
  return createStore<Workspace>()(
    persist((set, get) => creator(set as never, get), {
      name: STORAGE_KEY,
      version: 2,
      // Version 1 (one tab list) is converted by restoreWorkspace.
      migrate: (persisted) => persisted as Workspace,
      storage: createJSONStorage(() => safeStorage),
      partialize: (state) => ({
        tabs: state.tabs,
        groups: state.groups,
        activeGroupId: state.activeGroupId,
        userId: state.userId,
        recent: state.recent.slice(0, MAX_TABS * 2),
      }),
      merge: (persisted, current) => ({ ...current, ...restoreWorkspace(persisted) }),
    }),
  )
}

/** The app's workspace (persisted). */
export const workspaceStore = createWorkspaceStore({ persist: true })

export function useWorkspace<T>(selector: (state: Workspace) => T): T {
  return useStore(workspaceStore, selector)
}

export const selectActiveTab = (state: WorkspaceState): WorkspaceTab => state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0]!

/**
 * Facade for the assistant (UI tools `navigate`, `open_tabs`, `focus_tab`, `close_tabs`). Targets come from the model,
 * so they are validated (`AppTargetSchema`, throws a ZodError for an invalid target). Tabs opened here are marked
 * `openedBy: 'assistant'` unless stated otherwise; the assistant can only close its own tabs, never ones with unsaved
 * changes. Tab groups: `openTab(target, { group: 'other' })` opens next to the current view, `openTabs(targets,
 * 'split')` shows the first target left and the others right, `split(null)` merges the groups.
 */
export const workspace = {
  openTab: (target: AppTarget, options: OpenOptions = {}) =>
    workspaceStore.getState().openTab(AppTargetSchema.parse(target), { openedBy: 'assistant', ...options }),
  openTabs: (targets: AppTarget[], layout?: WorkspaceLayout) =>
    workspaceStore.getState().openTabs(z.array(AppTargetSchema).parse(targets), { openedBy: 'assistant', layout }),
  navigate: (target: AppTarget, options: OpenOptions = {}) =>
    workspaceStore.getState().navigate(AppTargetSchema.parse(target), { openedBy: 'assistant', ...options }),
  focusTab: (id: string) => workspaceStore.getState().focusTab(id),
  /** Two open tabs side by side (left, right) or `null` for one group. */
  split: (ids: [string, string] | null) => workspaceStore.getState().setSplit(ids),
  /** Only tabs the assistant opened and without unsaved changes. */
  closeTab: (id: string) => workspaceStore.getState().closeTabs([id], { onlyAssistant: true }).length > 0,
  closeTabs: (ids: string[]) => workspaceStore.getState().closeTabs(ids, { onlyAssistant: true }),
  /** What the assistant needs to understand „dieses Angebot“ (sent with every chat request, not stored). */
  activeView: () => {
    const state = workspaceStore.getState()
    return {
      activeTabId: state.activeTabId,
      activeGroupId: state.activeGroupId,
      layout: state.layout,
      splitTabIds: state.splitTabIds,
      groups: state.groups.map(({ id, tabIds, activeTabId }) => ({ id, tabIds: [...tabIds], activeTabId })),
      tabs: state.tabs.map(({ id, target, title, dirty, openedBy }) => ({
        id,
        target,
        title,
        dirty,
        openedBy,
        groupId: groupOf(state, id)?.id ?? MAIN_GROUP_ID,
      })),
    }
  },
}
