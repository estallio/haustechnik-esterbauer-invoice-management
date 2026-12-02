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

/** Pane sizes (pixels; `splitRatio` = share of the left tab group), resizable by dragging the dividers. */
export const PANE_SIZES = {
  sidebar: { min: 168, max: 360, initial: 220 },
  context: { min: 300, max: 720, initial: 420 },
  preview: { min: 320, max: 900, initial: 560 },
  split: { min: 0.2, max: 0.8, initial: 0.5 },
} as const
export type PaneSize = keyof typeof PANE_SIZES

const clamp = (size: PaneSize, value: number) => {
  const { min, max, initial } = PANE_SIZES[size]
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : initial
}

interface UiState {
  contextTab: ContextTab
  contextOpen: boolean
  /** User setting only (toggle or dragging the divider) – never depends on the shown tab. */
  sidebarCollapsed: boolean
  sizes: Record<PaneSize, number>
  paletteOpen: boolean
  selection: Record<string, Selection | undefined>
  setContextTab(tab: ContextTab): void
  setContextOpen(open: boolean): void
  toggleSidebar(): void
  setSidebarCollapsed(collapsed: boolean): void
  setSize(size: PaneSize, value: number): void
  setPaletteOpen(open: boolean): void
  select(tabId: string, selection: Selection | undefined): void
}

const initialSizes = (): Record<PaneSize, number> => ({
  sidebar: PANE_SIZES.sidebar.initial,
  context: PANE_SIZES.context.initial,
  preview: PANE_SIZES.preview.initial,
  split: PANE_SIZES.split.initial,
})

export const uiStore = createStore<UiState>()(
  persist(
    (set) => ({
      contextTab: 'details',
      contextOpen: true,
      sidebarCollapsed: false,
      sizes: initialSizes(),
      paletteOpen: false,
      selection: {},
      setContextTab: (contextTab) => set({ contextTab, contextOpen: true }),
      setContextOpen: (contextOpen) => set({ contextOpen }),
      toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
      setSidebarCollapsed: (sidebarCollapsed) => set((s) => (s.sidebarCollapsed === sidebarCollapsed ? s : { sidebarCollapsed })),
      setSize: (size, value) =>
        set((s) => {
          const next = clamp(size, value)
          return s.sizes[size] === next ? s : { sizes: { ...s.sizes, [size]: next } }
        }),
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
        sizes: s.sizes,
      }),
      // Persisted sizes are checked (old or broken values fall back to the defaults).
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<UiState>
        const sizes = initialSizes()
        for (const key of Object.keys(sizes) as PaneSize[]) {
          const value = (p.sizes as Record<string, unknown> | undefined)?.[key]
          if (typeof value === 'number') sizes[key] = clamp(key, value)
        }
        return {
          ...current,
          ...(p.contextTab === 'details' || p.contextTab === 'assistant' ? { contextTab: p.contextTab } : {}),
          ...(typeof p.contextOpen === 'boolean' ? { contextOpen: p.contextOpen } : {}),
          ...(typeof p.sidebarCollapsed === 'boolean' ? { sidebarCollapsed: p.sidebarCollapsed } : {}),
          sizes,
        }
      },
    },
  ),
)

export function useUi<T>(selector: (state: UiState) => T): T {
  return useStore(uiStore, selector)
}
