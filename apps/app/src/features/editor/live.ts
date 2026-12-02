// Live view of an open editor for the editor itself and the context pane: totals and checks of the draft, the editor of
// a document id (reactive), jumping to the field/row a check points to.
import { calculateDocumentTotals } from '@hte/shared'
import type { Check } from '@hte/shared'
import { useMemo, useSyncExternalStore } from 'react'
import { useCompanySettings } from '@/api/queries'
import { checkTarget, indexChecks, liveChecks } from './checks'
import type { EditorView } from './context'
import { getEditor, subscribeEditors, useEditorState } from './editorStore'
import type { EditorController } from './editorStore'
import { findItem, toBlocks } from './model'

/** Id of a header field (focus from the checks list). */
export const fieldId = (docId: string, field: string) => `f-${docId}-${field}`

/** Fields in the second header row („Weitere Angaben“). */
const MORE_FIELDS = new Set(['site', 'projectName', 'headline', 'vatRate', 'number'])

/** The editor of a document if it is open in a tab. */
export function useOpenEditor(id: string | null): EditorController | undefined {
  return useSyncExternalStore(subscribeEditors, () => (id ? getEditor(id) : undefined))
}

/** Live totals and checks of the draft. */
export function useLiveView(editor: EditorController): EditorView {
  const base = useEditorState(editor, (s) => s.base)
  const draft = useEditorState(editor, (s) => s.draft)
  const serverChecks = useEditorState(editor, (s) => s.serverChecks)
  const company = useCompanySettings()
  return useMemo(() => {
    const totals = calculateDocumentTotals(draft)
    const checks = liveChecks(base, draft, company.isSuccess ? company.data : undefined, serverChecks, totals)
    return {
      editor,
      totals,
      positions: new Map(totals.positions.map((p) => [p.id, p])),
      groups: new Map(totals.groups.map((g) => [g.id, g])),
      checks,
      index: indexChecks(checks, draft.items),
    }
  }, [editor, base, draft, serverChecks, company.isSuccess, company.data])
}

/** Shows the field or row of a check (expands its group, opens „Weitere Angaben“, scrolls, focuses). */
export function focusCheck(editor: EditorController, check: Check): void {
  const items = editor.state.draft.items
  const target = checkTarget(check, items)
  const root = document.querySelector(`[data-editor="${editor.id}"]`)
  if (target.lineId) {
    const found = findItem(items, target.lineId)
    const positionId = found?.kind === 'alternative' ? found.position.id : target.lineId
    const group = toBlocks(items).find((b) => b.group?.id === target.lineId || b.positions.some((p) => p.id === positionId))?.group
    if (group && editor.state.collapsed[group.id]) editor.toggleCollapsed(group.id)
    editor.select(target.lineId)
    requestAnimationFrame(() => {
      const row = root?.querySelector<HTMLElement>(`[data-line-id="${target.lineId}"]`)
      row?.scrollIntoView({ block: 'center' })
      const label = target.field === 'unitPriceCents' ? 'Einzelpreis' : target.field === 'discountPercent' ? 'Rabatt in Prozent' : null
      const input = label ? row?.querySelector<HTMLElement>(`[aria-label="${label}"]`) : row?.querySelector<HTMLElement>('input')
      input?.focus()
    })
    return
  }
  const field = target.field
  if (!field) return
  if (MORE_FIELDS.has(field)) editor.setView({ showMore: true })
  requestAnimationFrame(() => {
    const el =
      field === 'discountPercent'
        ? root?.querySelector<HTMLElement>('[aria-label="Rabatt auf den Beleg"]')
        : field === 'items'
          ? root?.querySelector<HTMLElement>('[aria-label="Positionen"]')
          : document.getElementById(fieldId(editor.id, field))
    el?.scrollIntoView({ block: 'nearest' })
    el?.focus()
  })
}
