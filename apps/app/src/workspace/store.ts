// Workspace: open tabs, active tab, split view (docs/AGENT-KONZEPT.md § 4). A plain zustand store (no React needed),
// so the assistant's UI tools can call `workspace.openTab(…)` etc. directly. Persisted per user in localStorage.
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

export type WorkspaceLayout = 'single' | 'split'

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
  activeTabId: string
  layout: WorkspaceLayout
  splitTabIds: string[]
}

interface Snapshot {
  tabs: WorkspaceTab[]
  activeTabId: string
  layout: WorkspaceLayout
  splitTabIds: string[]
}

export interface WorkspaceState extends Snapshot {
  /** Owner of the persisted workspace; another user starts with a fresh workspace. */
  userId: string | null
  /** Most recently used tab ids, newest first (focus after closing, split partner). */
  recent: string[]
  notice: WorkspaceNotice | null
}

export interface OpenOptions {
  openedBy?: OpenedBy
  title?: string
  /** Open without focusing. */
  background?: boolean
}

export interface WorkspaceActions {
  /** Opens (or focuses) the target. List pages go to the home tab; a document/customer that is open is focused. */
  openTab(target: AppTarget, options?: OpenOptions): string
  /**
   * Several tabs at once, optionally side by side (assistant: max. {@link MAX_TABS_PER_CALL} per call). Assistant calls
   * show a notice with undo.
   */
  openTabs(targets: AppTarget[], options?: { openedBy?: OpenedBy; layout?: WorkspaceLayout }): string[]
  /**
   * Shows the target in the active tab (list pages: home tab). If the active tab has unsaved changes or is the home
   * tab, the target opens in a new tab instead – nothing is ever discarded.
   */
  navigate(target: AppTarget, options?: OpenOptions): string
  focusTab(id: string): void
  /** Closes a tab (not the home tab). Returns false if it can't be closed. */
  closeTab(id: string): boolean
  /** Closes several tabs; `onlyAssistant` (assistant tool) only closes clean tabs the assistant opened. */
  closeTabs(ids: string[], options?: { onlyAssistant?: boolean }): string[]
  closeOtherTabs(id: string): void
  moveTab(id: string, toIndex: number): void
  /** Changes the target of a tab in place (filters of a list, sub tab of a customer). */
  updateTarget(id: string, target: AppTarget): void
  setTitle(id: string, title: string): void
  setDirty(id: string, dirty: boolean): void
  /** Two tabs side by side (`null` ends the split view). */
  setSplit(ids: [string, string] | null): void
  /** Split the active tab with the most recently used other tab (or end the split). */
  toggleSplit(): void
  undoNotice(): void
  dismissNotice(): void
  /** Starts a fresh workspace for this user if the persisted one belongs to someone else. */
  ensureUser(userId: string): void
  reset(): void
}

export type Workspace = WorkspaceState & WorkspaceActions

export const HOME_TAB_ID = 'home'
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
  activeTabId: HOME_TAB_ID,
  layout: 'single',
  splitTabIds: [],
  userId: null,
  recent: [HOME_TAB_ID],
  notice: null,
})

let counter = 0
function newTabId(): string {
  counter += 1
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10)
  return `t-${random}-${counter}`
}

const touch = (recent: string[], id: string) => [id, ...recent.filter((r) => r !== id)]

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
  activeTabId: z.string(),
  layout: z.enum(['single', 'split']).catch('single'),
  splitTabIds: z.array(z.string()).catch([]),
  userId: z.string().nullable().catch(null),
  recent: z.array(z.string()).catch([]),
})

/** Validates persisted data; anything broken falls back to a fresh workspace. */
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
  if (home > 0) tabs.unshift(...tabs.splice(home, 1))
  if (!isListTarget(tabs[0]!.target)) tabs[0] = homeTab()
  const ids = new Set(tabs.map((t) => t.id))
  const activeTabId = ids.has(data.activeTabId) ? data.activeTabId : HOME_TAB_ID
  const splitTabIds = data.splitTabIds.filter((id) => ids.has(id))
  return {
    tabs,
    activeTabId,
    layout: data.layout === 'split' && splitTabIds.length === 2 ? 'split' : 'single',
    splitTabIds: splitTabIds.length === 2 ? splitTabIds : [],
    userId: data.userId,
    recent: data.recent.filter((id) => ids.has(id)),
    notice: null,
  }
}

export function createWorkspaceStore(options: { persist?: boolean } = {}) {
  const creator = (set: (fn: (s: Workspace) => Partial<Workspace>) => void, get: () => Workspace): Workspace => {
    const snapshot = (): Snapshot => {
      const { tabs, activeTabId, layout, splitTabIds } = get()
      return { tabs, activeTabId, layout, splitTabIds }
    }

    /** Adds a tab (or reuses one) without focusing; returns the state change and the id. */
    const place = (state: WorkspaceState, target: AppTarget, opts: OpenOptions): { tabs: WorkspaceTab[]; id: string } => {
      if (isListTarget(target)) {
        const tabs = state.tabs.map((t) =>
          t.id === HOME_TAB_ID ? { ...t, target, title: opts.title ?? defaultTitle(target), openedBy: opts.openedBy ?? 'user' } : t,
        )
        return { tabs, id: HOME_TAB_ID }
      }
      const key = targetKey(target)
      const existing = state.tabs.find((t) => t.id !== HOME_TAB_ID && targetKey(t.target) === key)
      if (existing) {
        const tabs = state.tabs.map((t) =>
          t.id === existing.id ? { ...t, target: { ...target }, ...(opts.title ? { title: opts.title } : {}) } : t,
        )
        return { tabs, id: existing.id }
      }
      const tab: WorkspaceTab = {
        id: newTabId(),
        target,
        title: opts.title ?? defaultTitle(target),
        dirty: false,
        openedBy: opts.openedBy ?? 'user',
      }
      // New tabs go right after the active tab (like a browser).
      const activeIndex = state.tabs.findIndex((t) => t.id === state.activeTabId)
      const tabs = [...state.tabs]
      tabs.splice(activeIndex < 0 ? tabs.length : activeIndex + 1, 0, tab)
      return { tabs: evict(tabs, state, tab.id), id: tab.id }
    }

    /** Keeps at most MAX_TABS: closes the least recently used clean tabs that are not shown. */
    const evict = (tabs: WorkspaceTab[], state: WorkspaceState, keepId: string): WorkspaceTab[] => {
      let result = tabs
      while (result.length > MAX_TABS) {
        const shown = new Set([HOME_TAB_ID, keepId, state.activeTabId, ...state.splitTabIds])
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

    const withoutTabs = (state: WorkspaceState, ids: Set<string>): Partial<WorkspaceState> => {
      const tabs = state.tabs.filter((t) => !ids.has(t.id))
      const recent = state.recent.filter((id) => !ids.has(id))
      const splitTabIds = state.splitTabIds.filter((id) => !ids.has(id))
      let activeTabId = state.activeTabId
      if (ids.has(activeTabId)) activeTabId = recent.find((id) => tabs.some((t) => t.id === id)) ?? HOME_TAB_ID
      const split = splitTabIds.length === 2
      return { tabs, recent, activeTabId, layout: split ? state.layout : 'single', splitTabIds: split ? splitTabIds : [] }
    }

    return {
      ...initialState(),

      openTab(target, opts = {}) {
        let id = HOME_TAB_ID
        set((state) => {
          const placed = place(state, target, opts)
          id = placed.id
          if (opts.background) return { tabs: placed.tabs }
          return { tabs: placed.tabs, ...focusPatch(state, placed.id) }
        })
        return id
      },

      openTabs(targets, opts = {}) {
        const openedBy = opts.openedBy ?? 'user'
        const list = openedBy === 'assistant' ? targets.slice(0, MAX_TABS_PER_CALL) : targets
        const before = snapshot()
        const existing = new Set(before.tabs.map((t) => t.id))
        const ids: string[] = []
        set((state) => {
          let current: WorkspaceState = state
          for (const target of list) {
            const placed = place(current, target, { openedBy })
            ids.push(placed.id)
            current = { ...current, tabs: placed.tabs, activeTabId: placed.id, recent: touch(current.recent, placed.id) }
          }
          const detailIds = ids.filter((id) => id !== HOME_TAB_ID)
          const split = opts.layout === 'split' && detailIds.length >= 2
          const patch: Partial<WorkspaceState> = {
            tabs: current.tabs,
            activeTabId: split ? detailIds[0]! : (ids[ids.length - 1] ?? state.activeTabId),
            recent: current.recent,
            layout: split ? 'split' : state.layout,
            splitTabIds: split ? [detailIds[0]!, detailIds[1]!] : state.splitTabIds,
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
                activeTabId: before.activeTabId,
                layout: before.layout,
                splitTabIds: before.splitTabIds,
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
        set((s) => ({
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
        set((state) => (state.tabs.some((t) => t.id === id) ? focusPatch(state, id) : {}))
      },

      closeTab(id) {
        if (id === HOME_TAB_ID) return false
        const exists = get().tabs.some((t) => t.id === id)
        if (!exists) return false
        set((state) => withoutTabs(state, new Set([id])))
        return true
      },

      closeTabs(ids, opts = {}) {
        const closable = get()
          .tabs.filter((t) => ids.includes(t.id) && t.id !== HOME_TAB_ID)
          .filter((t) => !opts.onlyAssistant || (t.openedBy === 'assistant' && !t.dirty))
          .map((t) => t.id)
        if (closable.length > 0) set((state) => withoutTabs(state, new Set(closable)))
        return closable
      },

      closeOtherTabs(id) {
        const others = get()
          .tabs.filter((t) => t.id !== id && t.id !== HOME_TAB_ID && !t.dirty)
          .map((t) => t.id)
        if (others.length > 0) set((state) => ({ ...withoutTabs(state, new Set(others)), ...focusPatch(state, id) }))
      },

      moveTab(id, toIndex) {
        set((state) => {
          if (id === HOME_TAB_ID) return {}
          const from = state.tabs.findIndex((t) => t.id === id)
          if (from < 0) return {}
          const tabs = [...state.tabs]
          const [tab] = tabs.splice(from, 1)
          // The home tab stays first.
          const index = Math.max(1, Math.min(toIndex, tabs.length))
          tabs.splice(index, 0, tab!)
          return { tabs }
        })
      },

      updateTarget(id, target) {
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || sameTarget(tab.target, target)) return {}
          if (id === HOME_TAB_ID ? !isListTarget(target) : targetKey(tab.target) !== targetKey(target)) return {}
          return {
            tabs: state.tabs.map((t) => (t.id === id ? { ...t, target, title: id === HOME_TAB_ID ? defaultTitle(target) : t.title } : t)),
          }
        })
      },

      setTitle(id, title) {
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.title === title) return {}
          return { tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t)) }
        })
      },

      setDirty(id, dirty) {
        set((state) => {
          const tab = state.tabs.find((t) => t.id === id)
          if (!tab || tab.dirty === dirty) return {}
          return { tabs: state.tabs.map((t) => (t.id === id ? { ...t, dirty } : t)) }
        })
      },

      setSplit(ids) {
        set((state) => {
          if (!ids) return { layout: 'single', splitTabIds: [] }
          const [a, b] = ids
          if (a === b || !state.tabs.some((t) => t.id === a) || !state.tabs.some((t) => t.id === b)) return {}
          return {
            layout: 'split',
            splitTabIds: [a, b],
            ...focusPatch(state, state.splitTabIds.includes(state.activeTabId) ? state.activeTabId : a),
          }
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
        set((state) => {
          // Close the tabs the assistant opened (never ones with unsaved changes), give the home tab its list back if
          // the user hasn't navigated it since, restore focus and layout. Everything else the user did stays.
          const closable = new Set(change.created.filter((id) => state.tabs.some((t) => t.id === id && !t.dirty)))
          const patch = withoutTabs(state, closable)
          let tabs = patch.tabs ?? state.tabs
          const home = tabs.find((t) => t.id === HOME_TAB_ID)
          if (change.home && home?.openedBy === 'assistant') tabs = tabs.map((t) => (t.id === HOME_TAB_ID ? change.home! : t))
          const exists = (id: string) => tabs.some((t) => t.id === id)
          const split = change.layout === 'split' && change.splitTabIds.length === 2 && change.splitTabIds.every(exists)
          return {
            ...patch,
            tabs,
            activeTabId: exists(change.activeTabId) ? change.activeTabId : (patch.activeTabId ?? HOME_TAB_ID),
            layout: split ? 'split' : 'single',
            splitTabIds: split ? change.splitTabIds : [],
            notice: null,
          }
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

  const focusPatch = (state: WorkspaceState, id: string): Partial<WorkspaceState> => {
    const patch: Partial<WorkspaceState> = { activeTabId: id, recent: touch(state.recent, id) }
    // Focusing a tab outside the split ends the split view.
    if (state.layout === 'split' && !state.splitTabIds.includes(id)) {
      patch.layout = 'single'
      patch.splitTabIds = []
    }
    return patch
  }

  if (!options.persist) return createStore<Workspace>()((set, get) => creator(set as never, get))
  return createStore<Workspace>()(
    persist((set, get) => creator(set as never, get), {
      name: STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => safeStorage),
      partialize: (state) => ({
        tabs: state.tabs,
        activeTabId: state.activeTabId,
        layout: state.layout,
        splitTabIds: state.splitTabIds,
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
 * changes.
 */
export const workspace = {
  openTab: (target: AppTarget, options: OpenOptions = {}) =>
    workspaceStore.getState().openTab(AppTargetSchema.parse(target), { openedBy: 'assistant', ...options }),
  openTabs: (targets: AppTarget[], layout?: WorkspaceLayout) =>
    workspaceStore.getState().openTabs(z.array(AppTargetSchema).parse(targets), { openedBy: 'assistant', layout }),
  navigate: (target: AppTarget, options: OpenOptions = {}) =>
    workspaceStore.getState().navigate(AppTargetSchema.parse(target), { openedBy: 'assistant', ...options }),
  focusTab: (id: string) => workspaceStore.getState().focusTab(id),
  /** Only tabs the assistant opened and without unsaved changes. */
  closeTab: (id: string) => workspaceStore.getState().closeTabs([id], { onlyAssistant: true }).length > 0,
  closeTabs: (ids: string[]) => workspaceStore.getState().closeTabs(ids, { onlyAssistant: true }),
  /** What the assistant needs to understand „dieses Angebot“ (sent with every chat request, not stored). */
  activeView: () => {
    const state = workspaceStore.getState()
    return {
      activeTabId: state.activeTabId,
      layout: state.layout,
      splitTabIds: state.splitTabIds,
      tabs: state.tabs.map(({ id, target, title, dirty, openedBy }) => ({ id, target, title, dirty, openedBy })),
    }
  },
}
