// Two contexts for the editor: the controller (stable for the editor's lifetime – actions, store subscriptions) and the
// live view (totals and checks of the draft – new on every change). Components that only edit use `useEditor()` and
// don't re-render on every keystroke; the rows get their slice of the live view as props (memoized, see ItemsEditor).
import { createContext, useContext } from 'react'
import type { Check, DocumentTotals, GroupTotals, PositionTotals } from '@hte/shared'
import type { CheckIndex } from './checks'
import type { EditorController } from './editorStore'

export interface EditorLive {
  totals: DocumentTotals
  positions: Map<string, PositionTotals>
  groups: Map<string, GroupTotals>
  checks: Check[]
  index: CheckIndex
}

export interface EditorView extends EditorLive {
  editor: EditorController
}

export const EditorContext = createContext<EditorController | null>(null)
export const EditorLiveContext = createContext<EditorLive | null>(null)

/** The editor's controller (stable). */
export function useEditor(): EditorController {
  const value = useContext(EditorContext)
  if (!value) throw new Error('useEditor() outside of the document editor')
  return value
}

/** Live totals and checks of the draft (re-renders on every change of the draft). */
export function useEditorLive(): EditorLive {
  const live = useContext(EditorLiveContext)
  if (!live) throw new Error('useEditorLive() outside of the document editor')
  return live
}

/** Controller plus live totals and checks (re-renders on every change of the draft). */
export function useEditorView(): EditorView {
  return { editor: useEditor(), ...useEditorLive() }
}
