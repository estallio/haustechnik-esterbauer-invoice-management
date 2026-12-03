// The view context sent with every chat request (not stored in the thread): active tab, open tabs, selection and the
// open document's editor state, and what the user undid since the last request.
import type { ActiveView } from '@hte/shared'
import { workspace } from '@/workspace/store'
import { uiStore } from '@/workspace/ui'
import { editorContextFor } from './editorContext'
import { pending } from './pending'

export function buildActiveView(): ActiveView {
  const view = workspace.activeView()
  const selection = uiStore.getState().selection[view.activeTabId]
  let sel: ActiveView['selection']
  if (selection?.kind === 'documents') sel = { kind: 'documents', ids: (selection.ids.length ? selection.ids : selection.currentId ? [selection.currentId] : []).slice(0, 50) }
  else if (selection?.kind === 'customer') sel = { kind: 'customer', ids: [selection.id] }
  else if (selection?.kind === 'article') sel = { kind: 'article', ids: [`${selection.supplierId}:${selection.articleNo}`] }
  const active = view.tabs.find((t) => t.id === view.activeTabId)
  const editor = active?.target.page === 'document' ? editorContextFor(active.target.id) : undefined
  const notes = pending.takeNotes()
  return { ...view, ...(sel ? { selection: sel } : {}), ...(editor ? { editor } : {}), ...(notes.length ? { notes: notes.slice(-20) } : {}) }
}
