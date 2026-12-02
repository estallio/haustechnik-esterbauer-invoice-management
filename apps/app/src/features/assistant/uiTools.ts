// The assistant's UI tools, executed in the browser (AI SDK client-tool flow). Input comes from the model, so it is
// validated with the schemas shared with the agent server (@hte/shared); everything goes through the typed workspace
// facade (`openedBy: 'assistant'`: marked tabs, notice with „Rückgängig“, unsaved changes are never discarded).
import { FocusTabInputSchema, HighlightInputSchema, NavigateInputSchema, OpenTabsInputSchema, UI_TOOL_NAMES } from '@hte/shared'
import type { UiToolName } from '@hte/shared'
import { workspace, workspaceStore } from '@/workspace/store'

export type UiToolResult = { ok: true; tabId?: string; tabIds?: string[]; message?: string } | { ok: false; error: string }

export const isUiTool = (name: string): name is UiToolName => (UI_TOOL_NAMES as string[]).includes(name)

export function runUiTool(name: UiToolName, input: unknown): UiToolResult {
  try {
    switch (name) {
      case 'navigate': {
        const { target } = NavigateInputSchema.parse(input)
        return { ok: true, tabId: workspace.navigate(target) }
      }
      case 'open_tabs': {
        const { targets, layout } = OpenTabsInputSchema.parse(input)
        return { ok: true, tabIds: workspace.openTabs(targets, layout) }
      }
      case 'focus_tab': {
        const { tabId } = FocusTabInputSchema.parse(input)
        if (!workspaceStore.getState().tabs.some((t) => t.id === tabId)) return { ok: false, error: 'Diesen Tab gibt es nicht (mehr).' }
        workspace.focusTab(tabId)
        return { ok: true, tabId }
      }
      case 'highlight': {
        const { target } = HighlightInputSchema.parse(input)
        // Shows the document (or customer) and jumps to the position (`positionId` is part of the target).
        return { ok: true, tabId: workspace.openTab(target) }
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.name === 'ZodError' ? 'Ungültiges Ziel oder ungültige Eingabe.' : 'Das ging nicht.' }
  }
}
