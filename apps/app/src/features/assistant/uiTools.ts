// The assistant's view tools, executed in the browser right away (AI SDK client-tool flow, no confirmation: they only
// change what is shown). Input comes from the model, so it is validated with the schemas shared with the agent server
// (@hte/shared); everything goes through the typed workspace facade (`openedBy: 'assistant'`: marked tabs, notice with
// „Rückgängig“, unsaved changes are never discarded).
import {
  CloseTabsInputSchema,
  FocusTabInputSchema,
  HighlightInputSchema,
  NavigateInputSchema,
  OpenPreviewInputSchema,
  OpenTabsInputSchema,
  SetEditorViewInputSchema,
  SetListViewInputSchema,
  UI_TOOL_NAMES,
} from '@hte/shared'
import type { AppTarget, UiToolName } from '@hte/shared'
import { previewUrl } from '@/features/documents/common'
import { closeTabSafely, getEditor } from '@/features/editor/editorStore'
import { HOME_TAB_ID, workspace, workspaceStore } from '@/workspace/store'

export type UiToolResult =
  | { ok: true; tabId?: string; tabIds?: string[]; closed?: string[]; url?: string; message?: string }
  | { ok: false; error: string }

export const isUiTool = (name: string): name is UiToolName => (UI_TOOL_NAMES as string[]).includes(name)

const invalid = (error: unknown): UiToolResult => ({
  ok: false,
  error: error instanceof Error && error.name === 'ZodError' ? 'Ungültiges Ziel oder ungültige Eingabe.' : 'Das ging nicht.',
})

export function runUiTool(name: UiToolName, input: unknown): UiToolResult | Promise<UiToolResult> {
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
      case 'set_list_view': {
        const { list, filter, q, supplierId } = SetListViewInputSchema.parse(input)
        const target: AppTarget =
          list === 'documents' ? { page: 'documents', ...(filter ? { filter } : {}) } : list === 'customers' ? { page: 'customers', ...(q ? { q } : {}) } : { page: 'catalog', ...(q ? { q } : {}), ...(supplierId ? { supplierId } : {}) }
        return { ok: true, tabId: workspace.navigate(target) }
      }
      case 'close_tabs': {
        // Like the user's ×: unsaved documents are saved first; a tab whose save fails stays open (with a toast).
        const { tabIds, all } = CloseTabsInputSchema.parse(input)
        const tabs = workspaceStore.getState().tabs.filter((t) => t.id !== HOME_TAB_ID)
        const ids = all ? tabs.map((t) => t.id) : (tabIds ?? []).filter((id) => tabs.some((t) => t.id === id))
        if (ids.length === 0) return { ok: false, error: all ? 'Es ist kein Tab offen (außer dem Start-Tab).' : 'Diese Tabs gibt es nicht (mehr).' }
        return (async (): Promise<UiToolResult> => {
          const closed: string[] = []
          for (const id of ids) if (await closeTabSafely(id)) closed.push(id)
          const kept = ids.filter((id) => !closed.includes(id))
          if (closed.length === 0) return { ok: false, error: 'Nicht geschlossen: Speichern fehlgeschlagen (Hinweis in der App).' }
          return { ok: true, closed, ...(kept.length ? { message: `Nicht geschlossen (Speichern fehlgeschlagen): ${kept.join(', ')}` } : {}) }
        })()
      }
      case 'open_preview': {
        const { documentId } = OpenPreviewInputSchema.parse(input)
        const editor = getEditor(documentId)
        // The preview shows the saved state: save pending edits first (as the editor's „PDF-Vorschau öffnen“ does).
        return (editor ? editor.flush() : Promise.resolve(true)).then(
          (saved): UiToolResult => ({ ok: true, url: previewUrl(documentId), ...(saved ? {} : { message: 'Ungespeicherte Änderungen fehlen in der Vorschau.' }) }),
        )
      }
      case 'set_editor_view': {
        const { documentId, showPurchase, collapseGroups } = SetEditorViewInputSchema.parse(input)
        const editor = getEditor(documentId)
        if (!editor) return { ok: false, error: 'Dieser Beleg ist nicht im Editor offen.' }
        if (showPurchase !== undefined) editor.setView({ showPurchase })
        if (collapseGroups !== undefined) {
          const groupIds = editor.state.draft.items.filter((i) => i.type === 'GROUP').map((i) => i.id)
          editor.setCollapsedAll(groupIds, collapseGroups)
        }
        return { ok: true }
      }
    }
  } catch (error) {
    return invalid(error)
  }
}
