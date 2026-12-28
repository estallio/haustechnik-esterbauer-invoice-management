// Editor model: the editable part of a document („Draft“) and pure operations on its items (groups, positions,
// alternatives). No React, no I/O – everything here is unit-tested. Amounts, numbers and checks come from @hte/shared.
import { DEFAULT_GROUP_TITLE, groupItems, randomId } from '@hte/shared'
import type {
  Alternative,
  CatalogArticleForPosition,
  CustomerSnapshot,
  Document,
  DocumentItem,
  DocumentType,
  Group,
  Position,
  PriceSource,
  ServicePeriod,
  SiteSnapshot,
} from '@hte/shared'
import type { DocumentUpdateInput, StoredDocument } from '@/api/types'

export type AnyStatus = StoredDocument['status']

/** Everything the editor can change (the rest of a document is managed by the server). */
export interface Draft {
  type: DocumentType
  number: string | null
  date: string
  /** Offers only. */
  validUntil: string | null
  status: AnyStatus
  customerId: string | null
  customer: CustomerSnapshot
  siteId: string | null
  site: SiteSnapshot | null
  subject: string
  projectName: string
  headline: string
  headerText: string
  footerText: string
  vatRate: number
  discountPercent: number
  /** Hidden/advanced (not editable here, but part of the totals). */
  reverseCharge: boolean
  servicePeriod: ServicePeriod | null
  items: DocumentItem[]
}

/** Fields sent in a PATCH when they differ from the saved version. */
const PATCH_FIELDS = [
  'number',
  'date',
  'validUntil',
  'status',
  'customerId',
  'customer',
  'siteId',
  'site',
  'subject',
  'projectName',
  'headline',
  'headerText',
  'footerText',
  'vatRate',
  'discountPercent',
  'servicePeriod',
  'items',
] as const satisfies readonly (keyof Draft)[]

export function toDraft(doc: StoredDocument): Draft {
  return {
    type: doc.type,
    number: doc.number,
    date: doc.date,
    validUntil: doc.type === 'OFFER' ? doc.validUntil : null,
    status: doc.status,
    customerId: doc.customerId,
    customer: doc.customer,
    siteId: doc.siteId,
    site: doc.site,
    subject: doc.subject,
    projectName: doc.projectName,
    headline: doc.headline,
    headerText: doc.headerText,
    footerText: doc.footerText,
    vatRate: doc.vatRate,
    discountPercent: doc.discountPercent,
    reverseCharge: doc.reverseCharge,
    servicePeriod: doc.servicePeriod,
    items: doc.items,
  }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** Changed fields of `draft` compared with `base` (empty object = nothing to save). */
export function draftPatch(base: Draft, draft: Draft): Omit<DocumentUpdateInput, 'version'> {
  const patch: Record<string, unknown> = {}
  for (const field of PATCH_FIELDS) {
    if (field === 'validUntil' && draft.type !== 'OFFER') continue
    if (!same(base[field], draft[field])) patch[field] = draft[field]
  }
  return patch as Omit<DocumentUpdateInput, 'version'>
}

/** The draft as a full document (for `runChecks` and `calculateDocumentTotals`). */
export function draftDocument(base: StoredDocument, draft: Draft): Document {
  const common = {
    id: base.id,
    number: draft.number,
    date: draft.date,
    servicePeriod: draft.servicePeriod,
    customer: draft.customer,
    site: draft.site,
    subject: draft.subject,
    projectName: draft.projectName,
    headline: draft.headline,
    headerText: draft.headerText,
    footerText: draft.footerText,
    vatRate: draft.vatRate,
    discountPercent: draft.discountPercent,
    reverseCharge: draft.reverseCharge,
    items: draft.items,
    sourceDocumentId: base.sourceDocumentId,
    createdAt: base.createdAt,
    updatedAt: base.updatedAt,
    issuedAt: base.issuedAt,
  }
  return draft.type === 'OFFER'
    ? { ...common, type: 'OFFER', status: draft.status as Extract<Document, { type: 'OFFER' }>['status'], validUntil: draft.validUntil }
    : { ...common, type: 'INVOICE', status: draft.status as Extract<Document, { type: 'INVOICE' }>['status'] }
}

// ---------- Lines ----------

/** Editable fields of a position or alternative. */
export type LineFields = Omit<Alternative, 'id'>

export function newLine(fields: Partial<LineFields> = {}, newId: () => string = randomId): Alternative {
  return { id: newId(), title: '', text: '', quantity: 1, unit: 'PIECES', unitPriceCents: 0, discountPercent: 0, ...fields }
}

export function newPosition(fields: Partial<LineFields> = {}, newId: () => string = randomId): Position {
  return { ...newLine(fields, newId), type: 'POSITION', alternatives: [] }
}

export type Found =
  | { kind: 'group'; index: number; group: Group }
  | { kind: 'position'; index: number; position: Position }
  | { kind: 'alternative'; index: number; position: Position; altIndex: number; alternative: Alternative }

/** Where an id lives (`index` = index of the group/position in `items`). */
export function findItem(items: readonly DocumentItem[], id: string): Found | null {
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!
    if (item.id === id) return item.type === 'GROUP' ? { kind: 'group', index, group: item } : { kind: 'position', index, position: item }
    if (item.type === 'POSITION') {
      const altIndex = item.alternatives.findIndex((a) => a.id === id)
      if (altIndex >= 0) return { kind: 'alternative', index, position: item, altIndex, alternative: item.alternatives[altIndex]! }
    }
  }
  return null
}

export const hasGroups = (items: readonly DocumentItem[]) => items.some((i) => i.type === 'GROUP')

/** Changes a position or an alternative. */
export function updateLine(items: readonly DocumentItem[], id: string, patch: Partial<LineFields>): DocumentItem[] {
  const found = findItem(items, id)
  if (!found || found.kind === 'group') return [...items]
  return items.map((item, index) => {
    if (index !== found.index || item.type !== 'POSITION') return item
    if (found.kind === 'position') return { ...item, ...patch }
    return { ...item, alternatives: item.alternatives.map((a, i) => (i === found.altIndex ? { ...a, ...patch } : a)) }
  })
}

export function renameGroup(items: readonly DocumentItem[], id: string, title: string): DocumentItem[] {
  return items.map((item) => (item.id === id && item.type === 'GROUP' ? { ...item, title } : item))
}

// ---------- Blocks (a group with its positions) ----------

export interface Block {
  /** `null`: positions before the first group (or a document without groups). */
  group: Group | null
  positions: Position[]
}

export function toBlocks(items: readonly DocumentItem[]): Block[] {
  const blocks: Block[] = []
  let current: Block | null = null
  for (const item of items) {
    if (item.type === 'GROUP') {
      current = { group: item, positions: [] }
      blocks.push(current)
    } else {
      if (!current) {
        current = { group: null, positions: [] }
        blocks.push(current)
      }
      current.positions.push(item)
    }
  }
  return blocks
}

export const fromBlocks = (blocks: readonly Block[]): DocumentItem[] =>
  blocks.flatMap((b) => (b.group ? [b.group, ...b.positions] : b.positions))

/** Index of the block a group/position belongs to. */
function blockIndexOf(blocks: readonly Block[], id: string): number {
  return blocks.findIndex((b) => b.group?.id === id || b.positions.some((p) => p.id === id))
}

// ---------- Insert ----------

export interface Inserted {
  items: DocumentItem[]
  /** The new line (to select and focus). */
  id: string
}

/**
 * Inserts a position: after the position `afterId` (an alternative counts as its position), as first position of the
 * group `afterId`, or at the end (`afterId` null/unknown).
 */
export function insertPosition(items: readonly DocumentItem[], afterId: string | null, position: Position = newPosition()): Inserted {
  const found = afterId ? findItem(items, afterId) : null
  const next = [...items]
  if (!found) next.push(position)
  else next.splice(found.index + 1, 0, position)
  return { items: next, id: position.id }
}

/**
 * Adds a group with an empty position after the block of `afterId` (or at the end). A document without groups is
 * first converted (all positions into „Allgemein“), so the result is always a valid grouped document.
 */
export function insertGroup(
  items: readonly DocumentItem[],
  afterId: string | null,
  newId: () => string = randomId,
): Inserted & { groupId: string } {
  const base = hasGroups(items) || !items.some((i) => i.type === 'POSITION') ? [...items] : groupItems(items, { newId })
  const blocks = toBlocks(base)
  const group: Group = { id: newId(), type: 'GROUP', title: '' }
  const position = newPosition({}, newId)
  const at = afterId ? blockIndexOf(blocks, afterId) : -1
  const block: Block = { group, positions: [position] }
  if (at < 0) blocks.push(block)
  else blocks.splice(at + 1, 0, block)
  return { items: fromBlocks(blocks), id: position.id, groupId: group.id }
}

/** Adds an alternative to a position (same quantity and unit, empty title). */
export function addAlternative(items: readonly DocumentItem[], positionId: string, newId: () => string = randomId): Inserted | null {
  const found = findItem(items, positionId)
  if (!found || found.kind === 'group') return null
  const parent = found.position
  const alternative = newLine({ quantity: parent.quantity, unit: parent.unit }, newId)
  const next = items.map((item, index) =>
    index === found.index && item.type === 'POSITION' ? { ...item, alternatives: [...item.alternatives, alternative] } : item,
  )
  return { items: next, id: alternative.id }
}

/** Plain list → groups (`groupItems` of @hte/shared: one group „Allgemein“ with all positions). */
export function convertToGroups(items: readonly DocumentItem[], newId: () => string = randomId): DocumentItem[] {
  return groupItems(items, { defaultTitle: DEFAULT_GROUP_TITLE, newId })
}

// ---------- Delete, duplicate ----------

/** Removes a position, an alternative or a group together with its positions. */
export function removeItem(items: readonly DocumentItem[], id: string): DocumentItem[] {
  const found = findItem(items, id)
  if (!found) return [...items]
  if (found.kind === 'alternative') {
    return items.map((item, index) =>
      index === found.index && item.type === 'POSITION' ? { ...item, alternatives: item.alternatives.filter((a) => a.id !== id) } : item,
    )
  }
  if (found.kind === 'position') return items.filter((item) => item.id !== id)
  return fromBlocks(toBlocks(items).filter((b) => b.group?.id !== id))
}

const copyLine = <T extends Alternative>(line: T, newId: () => string): T => ({ ...line, id: newId() })
const copyPosition = (p: Position, newId: () => string): Position => ({
  ...copyLine(p, newId),
  alternatives: p.alternatives.map((a) => copyLine(a, newId)),
})

/** Copies a position (with alternatives), an alternative or a group (with positions) right after the original. */
export function duplicateItem(items: readonly DocumentItem[], id: string, newId: () => string = randomId): Inserted | null {
  const found = findItem(items, id)
  if (!found) return null
  if (found.kind === 'alternative') {
    const copy = copyLine(found.alternative, newId)
    const next = items.map((item, index) => {
      if (index !== found.index || item.type !== 'POSITION') return item
      const alternatives = [...item.alternatives]
      alternatives.splice(found.altIndex + 1, 0, copy)
      return { ...item, alternatives }
    })
    return { items: next, id: copy.id }
  }
  if (found.kind === 'position') {
    const copy = copyPosition(found.position, newId)
    const next = [...items]
    next.splice(found.index + 1, 0, copy)
    return { items: next, id: copy.id }
  }
  const blocks = toBlocks(items)
  const at = blocks.findIndex((b) => b.group?.id === id)
  const original = blocks[at]!
  const copy: Block = { group: { ...original.group!, id: newId() }, positions: original.positions.map((p) => copyPosition(p, newId)) }
  blocks.splice(at + 1, 0, copy)
  return { items: fromBlocks(blocks), id: copy.group!.id }
}

// ---------- Move ----------

function arrayMove<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list]
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved!)
  return next
}

/**
 * One step up (-1) or down (+1). Positions move within their group and across the group border into the neighbouring
 * group; groups move with all their positions; alternatives move within their position.
 */
export function moveItem(items: readonly DocumentItem[], id: string, direction: -1 | 1): DocumentItem[] {
  const found = findItem(items, id)
  if (!found) return [...items]
  if (found.kind === 'alternative') {
    const to = found.altIndex + direction
    if (to < 0 || to >= found.position.alternatives.length) return [...items]
    return items.map((item, index) =>
      index === found.index && item.type === 'POSITION'
        ? { ...item, alternatives: arrayMove(item.alternatives, found.altIndex, to) }
        : item,
    )
  }
  const blocks = toBlocks(items).map((b) => ({ ...b, positions: [...b.positions] }))
  if (found.kind === 'group') {
    const from = blocks.findIndex((b) => b.group?.id === id)
    const to = from + direction
    if (to < 0 || to >= blocks.length || !blocks[to]!.group) return [...items]
    return fromBlocks(arrayMove(blocks, from, to))
  }
  const b = blockIndexOf(blocks, id)
  const block = blocks[b]!
  const p = block.positions.findIndex((x) => x.id === id)
  const to = p + direction
  if (to >= 0 && to < block.positions.length) {
    block.positions = arrayMove(block.positions, p, to)
    return fromBlocks(blocks)
  }
  const neighbour = blocks[b + direction]
  if (!neighbour) return [...items]
  const [moved] = block.positions.splice(p, 1)
  if (direction < 0) neighbour.positions.push(moved!)
  else neighbour.positions.unshift(moved!)
  return fromBlocks(blocks)
}

/**
 * Drag & drop of a position: inserted before the item `beforeId` (a position, or a group header = at the end of the
 * group before it), at the very end with `null`. Unknown ids leave the items unchanged.
 */
export function movePositionBefore(items: readonly DocumentItem[], activeId: string, beforeId: string | null): DocumentItem[] {
  const from = items.findIndex((i) => i.id === activeId)
  if (from < 0 || items[from]!.type !== 'POSITION' || activeId === beforeId) return [...items]
  const rest = items.filter((_, i) => i !== from)
  const at = beforeId === null ? rest.length : rest.findIndex((i) => i.id === beforeId)
  if (at < 0) return [...items]
  rest.splice(at, 0, items[from]!)
  return rest
}

/** Drag & drop of a group (with its positions): before the group `beforeGroupId`, at the end with `null`. */
export function moveGroupBefore(items: readonly DocumentItem[], groupId: string, beforeGroupId: string | null): DocumentItem[] {
  const blocks = toBlocks(items)
  const from = blocks.findIndex((b) => b.group?.id === groupId)
  if (from < 0 || groupId === beforeGroupId) return [...items]
  const [moved] = blocks.splice(from, 1)
  const at = beforeGroupId === null ? blocks.length : blocks.findIndex((b) => b.group?.id === beforeGroupId)
  if (at < 0) return [...items]
  blocks.splice(at, 0, moved!)
  return fromBlocks(blocks)
}

/** Drag & drop of an alternative within its position: before the alternative `beforeId`, last with `null`. */
export function moveAlternativeBefore(items: readonly DocumentItem[], activeId: string, beforeId: string | null): DocumentItem[] {
  const a = findItem(items, activeId)
  if (a?.kind !== 'alternative' || activeId === beforeId) return [...items]
  const alternatives = a.position.alternatives.filter((alt) => alt.id !== activeId)
  const at = beforeId === null ? alternatives.length : alternatives.findIndex((alt) => alt.id === beforeId)
  if (at < 0) return [...items]
  alternatives.splice(at, 0, a.alternative)
  return items.map((item, index) => (index === a.index && item.type === 'POSITION' ? { ...item, alternatives } : item))
}

// ---------- Pricing (internal, never printed) ----------

/** Updates the purchase data of a line; an empty purchase source is removed. */
export function withPurchase(
  source: PriceSource | null | undefined,
  patch: Partial<Pick<PriceSource, 'supplierName' | 'articleNo' | 'purchasePriceCents' | 'markupPercent'>>,
  today: string,
): PriceSource | null {
  const next: PriceSource = {
    supplierId: source?.supplierId ?? null,
    supplierName: source?.supplierName ?? '',
    articleNo: source?.articleNo ?? '',
    listPriceCents: source?.listPriceCents ?? null,
    purchasePriceCents: source?.purchasePriceCents ?? null,
    ...(source?.unitQuantity ? { unitQuantity: source.unitQuantity } : {}),
    markupPercent: source?.markupPercent ?? null,
    origin: source?.origin ?? 'manual',
    date: source?.date ?? today,
    ...patch,
  }
  // Manually changed supplier data is no longer the catalog article.
  if (source && (patch.supplierName !== undefined || patch.articleNo !== undefined)) next.supplierId = null
  const empty =
    !next.supplierName.trim() &&
    !next.articleNo.trim() &&
    next.purchasePriceCents === null &&
    next.listPriceCents === null &&
    next.markupPercent === null
  return empty ? null : next
}

/** Strips the trailing dot of derived numbers for the editor („2.“ → „2“, „2.1“ stays). */
export const shortPos = (pos: string | undefined) => (pos ?? '').replace(/\.$/, '')

/** Neither purchase nor list price known (0 in the catalog): the price has to be filled in. */
export const hasPrice = (article: Pick<CatalogArticleForPosition, 'listPriceCents' | 'purchasePriceCents'>) =>
  article.purchasePriceCents !== null || article.listPriceCents !== null

/**
 * Quantity typed before an article was chosen (250 pieces) in the unit the article is offered in (2.5 × „100 Stk“).
 * The untouched quantity 1 stays: one unit of the article.
 */
export function offeredQuantity(article: Pick<CatalogArticleForPosition, 'unitQuantity'>, quantity: number): number {
  const per = article.unitQuantity ?? 1
  if (per === 1 || quantity === 1) return quantity
  return Math.max(0.001, Math.round((quantity / per) * 1000) / 1000)
}
