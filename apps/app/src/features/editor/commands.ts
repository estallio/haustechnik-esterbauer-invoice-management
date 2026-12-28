// Editor commands (buttons, context menu, keyboard shortcuts, catalog). Each one is a single undo step.
import { catalogPosition } from '@hte/shared'
import type { CatalogArticleForPosition, DocumentItem, Pricing } from '@hte/shared'
import { today } from '@/lib/format'
import type { EditorController } from './editorStore'
import {
  addAlternative,
  convertToGroups,
  duplicateItem,
  findItem,
  hasGroups,
  hasPrice,
  insertGroup,
  insertPosition,
  moveItem,
  newPosition,
  removeItem,
  toBlocks,
  updateLine,
} from './model'
import type { LineFields } from './model'

/** Default markup on the purchase price for catalog articles (the price stays editable per position). */
export const DEFAULT_MARKUP_PERCENT = 45

/** Group of a line (to expand it before focusing). */
function groupOf(items: readonly DocumentItem[], id: string): string | null {
  const found = findItem(items, id)
  if (!found) return null
  if (found.kind === 'group') return found.group.id
  const block = toBlocks(items).find((b) => b.positions.some((p) => p.id === (found.kind === 'alternative' ? found.position.id : id)))
  return block?.group?.id ?? null
}

function reveal(editor: EditorController, id: string) {
  const group = groupOf(editor.state.draft.items, id)
  if (group && editor.state.collapsed[group]) editor.toggleCollapsed(group)
}

/** New position after `afterId` (default: the selected line; a selected group gets a new first position). */
export function addPosition(editor: EditorController, afterId: string | null = editor.state.selectedId, fields: Partial<LineFields> = {}) {
  const { items, id } = insertPosition(editor.state.draft.items, afterId, newPosition(fields))
  editor.edit((d) => ({ ...d, items }), { select: id, focus: id })
  reveal(editor, id)
  return id
}

/** New position at the very top (documents without groups – in groups the first line is the group's own). */
export function addPositionAtStart(editor: EditorController) {
  const position = newPosition()
  editor.edit((d) => ({ ...d, items: [position, ...d.items] }), { select: position.id, focus: position.id })
  reveal(editor, position.id)
  return position.id
}

export function addGroup(editor: EditorController, afterId: string | null = editor.state.selectedId) {
  const result = insertGroup(editor.state.draft.items, afterId)
  editor.edit((d) => ({ ...d, items: result.items }), { select: result.groupId, focus: result.groupId })
  return result.groupId
}

export function addAlternativeTo(editor: EditorController, id: string | null = editor.state.selectedId) {
  if (!id) return null
  const found = findItem(editor.state.draft.items, id)
  if (!found || found.kind === 'group') return null
  const positionId = found.kind === 'alternative' ? found.position.id : id
  const result = addAlternative(editor.state.draft.items, positionId)
  if (!result) return null
  editor.edit((d) => ({ ...d, items: result.items }), { select: result.id, focus: result.id })
  reveal(editor, result.id)
  return result.id
}

export function duplicate(editor: EditorController, id: string | null = editor.state.selectedId) {
  if (!id) return
  const result = duplicateItem(editor.state.draft.items, id)
  if (result) editor.edit((d) => ({ ...d, items: result.items }), { select: result.id })
}

/** Deletes a line (a group with its positions) and selects its neighbour. Undo brings it back. */
export function remove(editor: EditorController, id: string | null = editor.state.selectedId) {
  if (!id) return
  const items = editor.state.draft.items
  const found = findItem(items, id)
  if (!found) return
  let next: string | null
  if (found.kind === 'alternative') {
    next = found.position.alternatives[found.altIndex + 1]?.id ?? found.position.alternatives[found.altIndex - 1]?.id ?? found.position.id
  } else {
    const flat = items.filter((i) => (found.kind === 'group' ? i.type === 'GROUP' : i.type === 'POSITION'))
    const at = flat.findIndex((i) => i.id === id)
    next = flat[at + 1]?.id ?? flat[at - 1]?.id ?? null
  }
  editor.edit((d) => ({ ...d, items: removeItem(d.items, id) }), { select: next })
}

export function move(editor: EditorController, direction: -1 | 1, id: string | null = editor.state.selectedId) {
  if (!id) return
  editor.edit((d) => ({ ...d, items: moveItem(d.items, id, direction) }), { key: `move:${id}` })
  reveal(editor, id)
}

export function toGroups(editor: EditorController) {
  const items = editor.state.draft.items
  if (hasGroups(items) || !items.some((i) => i.type === 'POSITION')) return
  editor.edit((d) => ({ ...d, items: convertToGroups(d.items) }))
}

export function setLine(editor: EditorController, id: string, patch: Partial<LineFields>, key?: string) {
  editor.edit((d) => ({ ...d, items: updateLine(d.items, id, patch) }), key ? { key: `${id}:${key}` } : {})
}

/**
 * Position fields of a catalog article: markup on the purchase price if known, else the list price; without any price
 * 0 to be filled in.
 */
export function articleLine(article: CatalogArticleForPosition, quantity = 1): Partial<LineFields> {
  const pricing: Pricing =
    article.purchasePriceCents !== null
      ? { mode: 'markup', percent: DEFAULT_MARKUP_PERCENT }
      : hasPrice(article)
        ? { mode: 'list' }
        : { mode: 'custom', unitPriceCents: 0 }
  const { title, text, unit, unitPriceCents, discountPercent, priceSource } = catalogPosition(article, {
    pricing,
    quantity,
    date: today(),
  })
  return { title, text, unit, unitPriceCents, discountPercent, priceSource, quantity }
}

/**
 * Inserts lines from outside (catalog, own documents): replaces the (empty) line `replaceId`, adds an alternative to
 * `alternativeOf`, or adds a new position after the selection.
 */
export function insertLine(
  editor: EditorController,
  fields: Partial<LineFields>,
  target: { replaceId?: string; alternativeOf?: string } = {},
): string | null {
  if (target.alternativeOf) {
    const items = target.replaceId ? removeItem(editor.state.draft.items, target.replaceId) : editor.state.draft.items
    const result = addAlternative(items, target.alternativeOf)
    if (!result) return null
    editor.edit((d) => ({ ...d, items: updateLine(result.items, result.id, fields) }), { select: result.id })
    reveal(editor, result.id)
    return result.id
  }
  if (target.replaceId) {
    editor.edit((d) => ({ ...d, items: updateLine(d.items, target.replaceId!, fields) }), { select: target.replaceId })
    return target.replaceId
  }
  const { items, id } = insertPosition(editor.state.draft.items, editor.state.selectedId, newPosition(fields))
  editor.edit((d) => ({ ...d, items }), { select: id })
  reveal(editor, id)
  return id
}
