// The view context sent with every chat request (not stored in the thread): active tab, open tabs, selection.
import type { ActiveView } from '@hte/shared'
import { workspace } from '@/workspace/store'
import { uiStore } from '@/workspace/ui'

export function buildActiveView(): ActiveView {
  const view = workspace.activeView()
  const selection = uiStore.getState().selection[view.activeTabId]
  let sel: ActiveView['selection']
  if (selection?.kind === 'documents') sel = { kind: 'documents', ids: (selection.ids.length ? selection.ids : selection.currentId ? [selection.currentId] : []).slice(0, 50) }
  else if (selection?.kind === 'customer') sel = { kind: 'customer', ids: [selection.id] }
  else if (selection?.kind === 'article') sel = { kind: 'article', ids: [`${selection.supplierId}:${selection.articleNo}`] }
  return { ...view, ...(sel ? { selection: sel } : {}) }
}
