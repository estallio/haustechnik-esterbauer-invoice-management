// UI state that is not part of the workspace model: context pane, sidebar, selection per tab (feeds the context pane).
import { useStore } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { createStore } from 'zustand/vanilla'
import type { DocumentSummary } from '@/api/types'
import { safeStorage } from './store'

export type ContextTab = 'details' | 'preview' | 'assistant'

/** What the context pane shows for a tab. */
export type Selection =
  | { kind: 'documents'; currentId: string | null; ids: string[]; docs?: DocumentSummary[] }
  | { kind: 'customer'; id: string }
  | { kind: 'article'; supplierId: string; articleNo: string }

interface UiState {
  contextTab: ContextTab
  contextOpen: boolean
  sidebarCollapsed: boolean
  paletteOpen: boolean
  selection: Record<string, Selection | undefined>
  setContextTab(tab: ContextTab): void
  setContextOpen(open: boolean): void
  toggleSidebar(): void
  setPaletteOpen(open: boolean): void
  select(tabId: string, selection: Selection | undefined): void
}

export const uiStore = createStore<UiState>()(
  persist(
    (set) => ({
      contextTab: 'details',
      contextOpen: true,
      sidebarCollapsed: false,
      paletteOpen: false,
      selection: {},
      setContextTab: (contextTab) => set({ contextTab, contextOpen: true }),
      setContextOpen: (contextOpen) => set({ contextOpen }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
      select: (tabId, selection) => set((s) => ({ selection: { ...s.selection, [tabId]: selection } })),
    }),
    {
      name: 'hte.ui.v1',
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({
        contextTab: s.contextTab === 'preview' ? 'details' : s.contextTab,
        contextOpen: s.contextOpen,
        sidebarCollapsed: s.sidebarCollapsed,
      }),
    },
  ),
)

export function useUi<T>(selector: (state: UiState) => T): T {
  return useStore(uiStore, selector)
}
