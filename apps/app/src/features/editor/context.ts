import { createContext, useContext } from 'react'
import type { Check, DocumentTotals, GroupTotals, PositionTotals } from '@hte/shared'
import type { CheckIndex } from './checks'
import type { EditorController } from './editorStore'

export interface EditorView {
  editor: EditorController
  totals: DocumentTotals
  positions: Map<string, PositionTotals>
  groups: Map<string, GroupTotals>
  checks: Check[]
  index: CheckIndex
}

export const EditorContext = createContext<EditorView | null>(null)

export function useEditorView(): EditorView {
  const value = useContext(EditorContext)
  if (!value) throw new Error('useEditorView() outside of the document editor')
  return value
}
