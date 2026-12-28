// Editor actions of the assistant as pure functions: draft + validated action input → new draft, which lines are
// new/changed (highlighted in the editor) and a German summary. No I/O: the executor (`actions.ts`) loads what is needed
// (article, source document, customer, site) and applies the result through the editor as one undo step. Amounts are
// always computed here with @hte/shared – never by the model.
import {
  DEFAULT_GROUP_TITLE,
  DocumentItemsSchema,
  INVOICE_STATUSES,
  INVOICE_STATUS_LABELS,
  OFFER_STATUSES,
  OFFER_STATUS_LABELS,
  calculateDocumentTotals,
  calculateLineTotal,
  catalogPosition,
  copyItems,
  derivePositionNumbers,
  eurosToCents,
  formatMoney,
  formatPercent,
  formatQuantity,
  groupItems,
  hasMaxDecimals,
  suggestSalesPrice,
  unitText,
} from '@hte/shared'
import type {
  ActionLine,
  Alternative,
  AssistantActionInput,
  CatalogArticleForPosition,
  DocumentItem,
  ItemChanges,
  Pricing,
  ServicePeriod,
  Unit,
} from '@hte/shared'
import type { Customer, Site, StoredDocument } from '@/api/types'
import { DEFAULT_MARKUP_PERCENT } from '@/features/editor/commands'
import {
  addAlternative,
  duplicateItem,
  findItem,
  hasGroups,
  insertGroup,
  insertPosition,
  moveItem,
  newPosition,
  removeItem,
  toBlocks,
  updateLine,
  withPurchase,
} from '@/features/editor/model'
import type { Draft, Found, LineFields } from '@/features/editor/model'

/** A mistake in the action (unknown position, invalid value): shown to the user and returned to the model. */
export class ActionError extends Error {
  override name = 'ActionError'
}

/** How a line was touched by an action (highlighted in the editor). */
export type ChangeMark = 'added' | 'changed'

export interface PlanContext {
  newId: () => string
  today: string
  /** Selected line in the editor (default insertion point). */
  selectedId?: string | null
  article?: CatalogArticleForPosition & { deleted?: boolean }
  source?: StoredDocument
  customer?: Customer
  site?: Site | null
}

export interface EditorPlan {
  draft: Draft
  marks: Record<string, ChangeMark>
  /** German lines for the card and the editor banner (may contain **bold**). */
  summary: string[]
  warnings: string[]
  /** One line for the chat („Position 1 „Montage“: Menge 3 → 5 Stunden“). */
  headline?: string
}

export type EditorActionName =
  | 'update_document'
  | 'add_positions'
  | 'update_item'
  | 'remove_items'
  | 'move_item'
  | 'duplicate_item'
  | 'add_group'
  | 'add_alternative'
  | 'convert_to_groups'
  | 'copy_items'
  | 'insert_article'

// ---------- References ----------

const normalizeRef = (ref: string) =>
  ref
    .trim()
    .replace(/^(pos(ition)?|gruppe|alternative)\s*/i, '')
    .replace(/\s+/g, '')
    .replace(/\.$/, '')

/** Position numbers as shown in the editor („2.3“, group „2“, alternative „2.3A“) → item id. */
export function positionIndex(items: readonly DocumentItem[]): Map<string, string> {
  const numbers = derivePositionNumbers(items)
  const index = new Map<string, string>()
  for (const item of items) {
    const pos = (numbers.get(item.id) ?? '').replace(/\.$/, '')
    index.set(pos, item.id)
    if (item.type === 'POSITION') item.alternatives.forEach((alt, i) => index.set(`${pos}${alternativeLetterOf(i)}`, alt.id))
  }
  return index
}

const alternativeLetterOf = (index: number) => {
  let n = index
  let out = ''
  do {
    out = String.fromCharCode(65 + (n % 26)) + out
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return out
}

/** Resolves an id or a position number. Throws a German `ActionError` if there is no such line. */
export function resolveRef(items: readonly DocumentItem[], ref: string): Found {
  const byId = findItem(items, ref.trim())
  if (byId) return byId
  const key = normalizeRef(ref)
  const index = positionIndex(items)
  const id = index.get(key) ?? index.get(key.toUpperCase()) ?? index.get(key.replace(/[a-z]+$/, (m) => m.toUpperCase()))
  const found = id ? findItem(items, id) : null
  if (!found) throw new ActionError(`Im Beleg gibt es kein Element „${ref}“.`)
  return found
}

/** „Position 2.3 Heizkörper“ for summaries. */
export function describeRef(items: readonly DocumentItem[], id: string): string {
  const numbers = derivePositionNumbers(items)
  const found = findItem(items, id)
  if (!found) return id
  if (found.kind === 'group') return `Gruppe ${(numbers.get(id) ?? '').replace(/\.$/, '')} „${found.group.title || 'ohne Titel'}“`
  if (found.kind === 'position') return `Position ${(numbers.get(id) ?? '').replace(/\.$/, '')} „${found.position.title || 'ohne Bezeichnung'}“`
  const pos = (numbers.get(found.position.id) ?? '').replace(/\.$/, '')
  return `Alternative ${pos}${alternativeLetterOf(found.altIndex)} „${found.alternative.title || 'ohne Bezeichnung'}“`
}

// ---------- Lines ----------

const cents = (euros: number, what: string) => {
  if (!hasMaxDecimals(euros, 2)) throw new ActionError(`${what}: höchstens 2 Nachkommastellen.`)
  return eurosToCents(euros)
}

function checkQuantity(quantity: number | undefined) {
  if (quantity !== undefined && !hasMaxDecimals(quantity, 3)) throw new ActionError('Menge: höchstens 3 Nachkommastellen.')
}

/** „3 Stunden Montage à 65,00 € = 195,00 €“ */
export function lineText(line: Pick<Alternative, 'title' | 'quantity' | 'unit' | 'unitPriceCents' | 'discountPercent'>): string {
  const discount = line.discountPercent ? ` − ${formatPercent(line.discountPercent)} %` : ''
  const price = line.unitPriceCents === 0 ? ' (ohne Preis)' : ` à ${formatMoney(line.unitPriceCents)}${discount} = ${formatMoney(calculateLineTotal(line))}`
  return `${formatQuantity(line.quantity)} ${unitText(line.unit, line.quantity)} **${line.title || 'ohne Bezeichnung'}**${price}`
}

/** Fields of a new line from the model's description; prices from euros, the sales price from purchase + markup. */
export function lineFields(line: ActionLine, today: string, defaults: { quantity?: number; unit?: Unit } = {}): { fields: Partial<LineFields>; warnings: string[] } {
  checkQuantity(line.quantity)
  const warnings: string[] = []
  const purchase = line.purchasePriceEuro !== undefined ? cents(line.purchasePriceEuro, 'Einkaufspreis') : null
  let unitPriceCents = 0
  if (line.unitPriceEuro !== undefined) unitPriceCents = cents(line.unitPriceEuro, 'Preis')
  else if (purchase !== null && line.markupPercent !== undefined) unitPriceCents = suggestSalesPrice(purchase, line.markupPercent)
  else warnings.push(`„${line.title}“ hat noch keinen Preis.`)
  const priceSource =
    purchase !== null || line.supplierName || line.articleNo || line.markupPercent !== undefined
      ? withPurchase(
          null,
          {
            supplierName: line.supplierName ?? '',
            articleNo: line.articleNo ?? '',
            purchasePriceCents: purchase,
            ...(line.markupPercent !== undefined ? { markupPercent: line.markupPercent } : {}),
          },
          today,
        )
      : null
  return {
    fields: {
      title: line.title.trim(),
      text: line.text ?? '',
      quantity: line.quantity ?? defaults.quantity ?? 1,
      unit: line.unit ?? defaults.unit ?? 'PIECES',
      unitPriceCents,
      discountPercent: line.discountPercent ?? 0,
      ...(priceSource ? { priceSource } : {}),
    },
    warnings,
  }
}

/** Patch of an existing line; the sales price from purchase + markup when asked (or when the markup changes). */
export function linePatch(current: Alternative, changes: ItemChanges, today: string): { patch: Partial<LineFields>; warnings: string[] } {
  checkQuantity(changes.quantity)
  const warnings: string[] = []
  const patch: Partial<LineFields> = {}
  if (changes.title !== undefined) patch.title = changes.title.trim()
  if (changes.text !== undefined) patch.text = changes.text
  if (changes.quantity !== undefined) patch.quantity = changes.quantity
  if (changes.unit !== undefined) patch.unit = changes.unit
  if (changes.discountPercent !== undefined) patch.discountPercent = changes.discountPercent
  if (changes.unitPriceEuro !== undefined) patch.unitPriceCents = cents(changes.unitPriceEuro, 'Preis')
  const purchaseChanged =
    changes.purchasePriceEuro !== undefined || changes.markupPercent !== undefined || changes.supplierName !== undefined || changes.articleNo !== undefined
  let source = current.priceSource ?? null
  if (purchaseChanged) {
    source = withPurchase(
      current.priceSource,
      {
        ...(changes.purchasePriceEuro !== undefined ? { purchasePriceCents: cents(changes.purchasePriceEuro, 'Einkaufspreis') } : {}),
        ...(changes.markupPercent !== undefined ? { markupPercent: changes.markupPercent } : {}),
        ...(changes.supplierName !== undefined ? { supplierName: changes.supplierName } : {}),
        ...(changes.articleNo !== undefined ? { articleNo: changes.articleNo } : {}),
      },
      today,
    )
    patch.priceSource = source
  }
  const wantsSuggested = changes.applySuggestedPrice === true || (changes.markupPercent !== undefined && changes.unitPriceEuro === undefined)
  if (wantsSuggested && changes.applySuggestedPrice !== false) {
    const purchase = source?.purchasePriceCents ?? null
    const markup = source?.markupPercent ?? null
    if (purchase === null || markup === null) warnings.push('Für den vorgeschlagenen Preis fehlen Einkaufspreis oder Aufschlag – der Preis bleibt.')
    else patch.unitPriceCents = suggestSalesPrice(purchase, markup)
  }
  return { patch, warnings }
}

// ---------- Helpers ----------

const totalsOf = (draft: Draft) =>
  calculateDocumentTotals({ items: draft.items, vatRate: draft.vatRate, discountPercent: draft.discountPercent, reverseCharge: draft.reverseCharge })

function totalsLine(before: Draft, after: Draft): string {
  const a = totalsOf(before)
  const b = totalsOf(after)
  if (a.netCents === b.netCents) return `Summe bleibt ${formatMoney(b.netCents)} netto (${formatMoney(b.grossCents)} brutto).`
  return `Summe netto ${formatMoney(a.netCents)} → **${formatMoney(b.netCents)}** (brutto ${formatMoney(b.grossCents)}).`
}

/** Id of the position for an insertion point (alternatives count as their position). */
function anchorId(items: readonly DocumentItem[], ref: string | undefined, selectedId: string | null | undefined): string | null {
  if (ref) {
    const found = resolveRef(items, ref)
    return found.kind === 'alternative' ? found.position.id : found.kind === 'group' ? found.group.id : found.position.id
  }
  if (selectedId && findItem(items, selectedId)) {
    const found = findItem(items, selectedId)!
    return found.kind === 'alternative' ? found.position.id : selectedId
  }
  return null
}

/** Last line of a group (the group itself if empty), to insert at the end of the group. */
function endOfGroup(items: readonly DocumentItem[], groupId: string): string {
  const block = toBlocks(items).find((b) => b.group?.id === groupId)
  return block?.positions.at(-1)?.id ?? groupId
}

function validate(draft: Draft): void {
  const parsed = DocumentItemsSchema.safeParse(draft.items)
  if (!parsed.success) throw new ActionError(`Ungültige Positionen: ${parsed.error.issues[0]?.message ?? 'Eingabe prüfen'}.`)
}

const insertLines = (items: DocumentItem[], afterId: string | null, lines: Partial<LineFields>[], newId: () => string) => {
  let next = items
  let after = afterId
  const ids: string[] = []
  for (const fields of lines) {
    const position = newPosition(fields, newId)
    if (after === null) next = [...next, position]
    else next = insertPosition(next, after, position).items
    ids.push(position.id)
    after = position.id
  }
  return { items: next, ids }
}

const HEADER_LABELS: Record<string, string> = {
  subject: 'Betreff',
  projectName: 'Projekt',
  headline: 'Überschrift',
  headerText: 'Einleitung',
  footerText: 'Schlusstext',
  date: 'Datum',
  validUntil: 'Gültig bis',
  servicePeriod: 'Leistungszeitraum',
  vatRate: 'USt.-Satz',
  discountPercent: 'Rabatt auf den Beleg',
  status: 'Status',
  customerId: 'Kunde',
  siteId: 'Standort',
}

const clip = (text: string, n = 60) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)

/**
 * What changed in a text, readable in one line: only the differing part (widened to whole words), e.g.
 * „Für Fragen stehen wir Ihnen jederzeit zur Verfügung!“ entfernt – not the unchanged beginning twice.
 */
export function textChange(before: string, after: string): string {
  if (!before.trim()) return after.trim() ? `**„${clip(oneLine(after), 80)}“**` : '(leer)'
  if (!after.trim()) return `„${clip(oneLine(before), 80)}“ → (leer)`
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let endB = before.length
  let endA = after.length
  while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) {
    endB--
    endA--
  }
  // widen to word boundaries so the shown snippets are whole words
  const inWord = (i: number) => i > 0 && i < before.length && !/\s/.test(before[i - 1]!) && !/\s/.test(before[i]!)
  while (inWord(start)) start--
  while (inWord(endB)) {
    endB++
    endA++
  }
  const removed = oneLine(before.slice(start, endB))
  const added = oneLine(after.slice(start, endA))
  if (!removed) return `ergänzt **„${clip(added, 80)}“**`
  if (!added) return `**„${clip(removed, 80)}“ entfernt**`
  return `„${clip(removed, 60)}“ → **„${clip(added, 60)}“**`
}

const oneLine = (text: string) => text.replace(/\s*\n+\s*/g, ' / ').replace(/^[\s/]+|[\s/]+$/g, '')

function periodText(period: ServicePeriod | null | undefined): string {
  if (!period) return '(keiner)'
  if (period.kind === 'DATE') return period.date
  if (period.kind === 'RANGE') return `${period.from} bis ${period.to}`
  return period.text
}

// ---------- Plans ----------

/** Plans one editor action on `draft`. Throws `ActionError` for invalid references or values. */
export function planEditorAction(name: EditorActionName, rawInput: unknown, draft: Draft, ctx: PlanContext): EditorPlan {
  const plan = plan_(name, rawInput, draft, ctx)
  validate(plan.draft)
  return plan
}

function plan_(name: EditorActionName, rawInput: unknown, draft: Draft, ctx: PlanContext): EditorPlan {
  const items = draft.items
  const marks: Record<string, ChangeMark> = {}
  const summary: string[] = []
  const warnings: string[] = []
  let headline: string | undefined
  const done = (next: Draft): EditorPlan => {
    summary.push(totalsLine(draft, next))
    return { draft: next, marks, summary, warnings, ...(headline ? { headline } : {}) }
  }

  switch (name) {
    case 'add_positions': {
      const input = rawInput as AssistantActionInput<'add_positions'>
      const lines = input.positions.map((line) => {
        const { fields, warnings: w } = lineFields(line, ctx.today)
        warnings.push(...w)
        return fields
      })
      let after: string | null
      if (input.groupRef) {
        const group = resolveRef(items, input.groupRef)
        if (group.kind !== 'group') throw new ActionError(`„${input.groupRef}“ ist keine Gruppe.`)
        after = endOfGroup(items, group.group.id)
      } else after = anchorId(items, input.afterRef, ctx.selectedId)
      const { items: next, ids } = insertLines(items, after, lines, ctx.newId)
      for (const id of ids) marks[id] = 'added'
      const where = after ? ` nach ${describeRef(items, after)}` : ' am Ende'
      summary.push(`${ids.length === 1 ? 'Neue Position' : `${ids.length} neue Positionen`}${where}:`)
      for (const id of ids) {
        const found = findItem(next, id)
        if (found?.kind === 'position') summary.push(`- ${lineText(found.position)}`)
      }
      return done({ ...draft, items: next })
    }

    case 'update_item': {
      const input = rawInput as AssistantActionInput<'update_item'>
      const found = resolveRef(items, input.ref)
      const label = describeRef(items, found.kind === 'group' ? found.group.id : found.kind === 'position' ? found.position.id : found.alternative.id)
      if (found.kind === 'group') {
        if (input.changes.title === undefined) throw new ActionError('Bei einer Gruppe lässt sich nur der Titel ändern.')
        const next = items.map((item) => (item.id === found.group.id && item.type === 'GROUP' ? { ...item, title: input.changes.title!.trim() } : item))
        marks[found.group.id] = 'changed'
        summary.push(`${label}: Titel → **${input.changes.title.trim()}**`)
        return done({ ...draft, items: next })
      }
      const line = found.kind === 'position' ? found.position : found.alternative
      const { patch, warnings: w } = linePatch(line, input.changes, ctx.today)
      warnings.push(...w)
      if (Object.keys(patch).length === 0) throw new ActionError('Keine Änderung angegeben.')
      const next = updateLine(items, line.id, patch)
      const after = { ...line, ...patch }
      marks[line.id] = 'changed'
      headline = `${label}: ${lineDiff(line, after)}`
      summary.push(`${label}:`)
      summary.push(`- vorher: ${lineText(line)}`)
      summary.push(`- neu: ${lineText(after)}`)
      if (patch.text !== undefined) summary.push(`- Zusatztext: ${patch.text ? `„${clip(patch.text)}“` : '(leer)'}`)
      if (patch.priceSource !== undefined) {
        const ps = patch.priceSource
        summary.push(
          `- Einkauf (intern): ${ps?.purchasePriceCents != null ? formatMoney(ps.purchasePriceCents) : '–'}${ps?.markupPercent != null ? `, Aufschlag ${formatPercent(ps.markupPercent)} %` : ''}${ps?.supplierName ? `, ${ps.supplierName}` : ''}`,
        )
      }
      return done({ ...draft, items: next })
    }

    case 'remove_items': {
      const input = rawInput as AssistantActionInput<'remove_items'>
      const ids = input.refs.map((ref) => {
        const found = resolveRef(items, ref)
        return found.kind === 'group' ? found.group.id : found.kind === 'position' ? found.position.id : found.alternative.id
      })
      let next: DocumentItem[] = items
      summary.push('Entfernen:')
      for (const id of [...new Set(ids)]) {
        summary.push(`- ${describeRef(items, id)}`)
        next = removeItem(next, id)
      }
      headline = `Entfernt: ${[...new Set(ids)].map((id) => describeRef(items, id)).join(', ')}`
      return done({ ...draft, items: next })
    }

    case 'move_item': {
      const input = rawInput as AssistantActionInput<'move_item'>
      const found = resolveRef(items, input.ref)
      const id = found.kind === 'group' ? found.group.id : found.kind === 'position' ? found.position.id : found.alternative.id
      let next: DocumentItem[] = items
      for (let i = 0; i < (input.steps ?? 1); i++) next = moveItem(next, id, input.direction === 'up' ? -1 : 1)
      if (JSON.stringify(next) === JSON.stringify(items)) throw new ActionError(`${describeRef(items, id)} lässt sich nicht weiter ${input.direction === 'up' ? 'nach oben' : 'nach unten'} schieben.`)
      marks[id] = 'changed'
      summary.push(`${describeRef(items, id)} ${input.direction === 'up' ? 'nach oben' : 'nach unten'} → wird ${describeRef(next, id).split(' „')[0]}`)
      return done({ ...draft, items: next })
    }

    case 'duplicate_item': {
      const input = rawInput as AssistantActionInput<'duplicate_item'>
      const found = resolveRef(items, input.ref)
      const id = found.kind === 'group' ? found.group.id : found.kind === 'position' ? found.position.id : found.alternative.id
      const result = duplicateItem(items, id, ctx.newId)
      if (!result) throw new ActionError(`„${input.ref}“ lässt sich nicht duplizieren.`)
      const before = new Set(collectIds(items))
      for (const newId of collectIds(result.items)) if (!before.has(newId)) marks[newId] = 'added'
      summary.push(`Kopie von ${describeRef(items, id)} direkt dahinter.`)
      return done({ ...draft, items: result.items })
    }

    case 'add_group': {
      const input = rawInput as AssistantActionInput<'add_group'>
      const after = input.afterRef ? anchorId(items, input.afterRef, null) : null
      const converted = !hasGroups(items) && items.some((i) => i.type === 'POSITION')
      const result = insertGroup(items, after, ctx.newId)
      let next = result.items.map((item) => (item.id === result.groupId && item.type === 'GROUP' ? { ...item, title: input.title.trim() } : item))
      marks[result.groupId] = 'added'
      if (input.positions?.length) {
        next = removeItem(next, result.id)
        const lines = input.positions.map((line) => {
          const { fields, warnings: w } = lineFields(line, ctx.today)
          warnings.push(...w)
          return fields
        })
        const inserted = insertLines(next, result.groupId, lines, ctx.newId)
        next = inserted.items
        for (const id of inserted.ids) marks[id] = 'added'
      } else marks[result.id] = 'added'
      if (converted) {
        summary.push(`Der Beleg hatte keine Gruppen: die bisherigen Positionen kommen in die Gruppe „${DEFAULT_GROUP_TITLE}“.`)
        for (const item of next) if (item.type === 'GROUP' && !findItem(items, item.id) && item.id !== result.groupId) marks[item.id] = 'added'
      }
      summary.push(`Neue Gruppe **${input.title.trim()}**${input.positions?.length ? ` mit ${input.positions.length} Position${input.positions.length === 1 ? '' : 'en'}:` : ' (mit einer leeren Position).'}`)
      for (const id of Object.keys(marks)) {
        const f = findItem(next, id)
        if (f?.kind === 'position' && input.positions?.length) summary.push(`- ${lineText(f.position)}`)
      }
      return done({ ...draft, items: next })
    }

    case 'add_alternative': {
      const input = rawInput as AssistantActionInput<'add_alternative'>
      const found = resolveRef(items, input.positionRef)
      if (found.kind === 'group') throw new ActionError('Alternativen gibt es nur zu Positionen.')
      const parent = found.position
      const result = addAlternative(items, parent.id, ctx.newId)!
      const { fields, warnings: w } = lineFields(input.alternative, ctx.today, { quantity: parent.quantity, unit: parent.unit })
      warnings.push(...w)
      const next = updateLine(result.items, result.id, fields)
      marks[result.id] = 'added'
      const alt = findItem(next, result.id)
      summary.push(`Alternative zu ${describeRef(items, parent.id)}:`)
      if (alt?.kind === 'alternative') summary.push(`- ${lineText(alt.alternative)} (zählt nicht zur Summe)`)
      return done({ ...draft, items: next })
    }

    case 'convert_to_groups': {
      const input = rawInput as AssistantActionInput<'convert_to_groups'>
      if (hasGroups(items)) throw new ActionError('Der Beleg hat bereits Gruppen.')
      const groups = input.groups?.map((g) => ({
        title: g.title.trim(),
        positionIds: g.refs.map((ref) => {
          const found = resolveRef(items, ref)
          if (found.kind !== 'position') throw new ActionError(`„${ref}“ ist keine Position.`)
          return found.position.id
        }),
      }))
      let next: DocumentItem[]
      try {
        next = groupItems(items, { groups, defaultTitle: input.defaultTitle, newId: ctx.newId })
      } catch (error) {
        throw new ActionError(error instanceof Error ? error.message : 'Umwandeln nicht möglich.')
      }
      summary.push('Gruppen:')
      for (const block of toBlocks(next)) {
        if (!block.group) continue
        marks[block.group.id] = 'added'
        summary.push(`- **${block.group.title}**: ${block.positions.length} Position${block.positions.length === 1 ? '' : 'en'}`)
      }
      return done({ ...draft, items: next })
    }

    case 'copy_items': {
      const input = rawInput as AssistantActionInput<'copy_items'>
      const source = ctx.source
      if (!source) throw new ActionError('Der Quellbeleg ist nicht geladen.')
      let copied: DocumentItem[]
      try {
        copied = copyItems(source.items, { itemIds: input.itemIds, includeAlternatives: input.includeAlternatives ?? draft.type === 'OFFER', newId: ctx.newId })
      } catch (error) {
        throw new ActionError(error instanceof Error ? error.message : 'Übernehmen nicht möglich.')
      }
      const after = anchorId(items, input.afterRef, null)
      let next: DocumentItem[]
      if (after === null) next = [...items, ...copied]
      else {
        const at = items.findIndex((i) => i.id === after)
        next = [...items.slice(0, at + 1), ...copied, ...items.slice(at + 1)]
      }
      for (const id of collectIds(copied)) marks[id] = 'added'
      const sourceName = `${source.type === 'OFFER' ? 'Angebot' : 'Rechnung'} ${source.number ?? '(Entwurf)'}`
      summary.push(`Aus ${sourceName} übernehmen (${copied.length} Element${copied.length === 1 ? '' : 'e'}):`)
      for (const item of copied.slice(0, 12)) summary.push(`- ${item.type === 'GROUP' ? `Gruppe **${item.title}**` : lineText(item)}`)
      if (copied.length > 12) summary.push(`- … und ${copied.length - 12} weitere`)
      let result: Draft = { ...draft, items: next }
      if (input.copyTexts?.headerText) {
        result = { ...result, headerText: source.headerText }
        summary.push(`Einleitung: „${clip(source.headerText)}“`)
      }
      if (input.copyTexts?.footerText) {
        result = { ...result, footerText: source.footerText }
        summary.push(`Schlusstext: „${clip(source.footerText)}“`)
      }
      return done(result)
    }

    case 'insert_article': {
      const input = rawInput as AssistantActionInput<'insert_article'>
      const article = ctx.article
      if (!article) throw new ActionError('Der Artikel ist nicht geladen.')
      checkQuantity(input.quantity)
      if (article.deleted) warnings.push('Der Artikel ist im Katalog als gelöscht markiert.')
      const pricing: Pricing = input.pricing
        ? {
            mode: input.pricing.mode,
            percent: input.pricing.percent,
            ...(input.pricing.unitPriceEuro !== undefined ? { unitPriceCents: cents(input.pricing.unitPriceEuro, 'Preis') } : {}),
          }
        : article.purchasePriceCents !== null
          ? { mode: 'markup', percent: DEFAULT_MARKUP_PERCENT }
          : { mode: 'list' }
      let position
      try {
        position = catalogPosition(article, { pricing, quantity: input.quantity ?? 1, date: ctx.today })
      } catch (error) {
        throw new ActionError(error instanceof Error ? error.message : 'Kein Preis für diesen Artikel.')
      }
      const fields: Partial<LineFields> = position
      let next: DocumentItem[]
      let id: string
      if (input.alternativeOf) {
        const parent = resolveRef(items, input.alternativeOf)
        if (parent.kind === 'group') throw new ActionError('Alternativen gibt es nur zu Positionen.')
        const result = addAlternative(items, parent.kind === 'alternative' ? parent.position.id : parent.position.id, ctx.newId)!
        next = updateLine(result.items, result.id, fields)
        id = result.id
        summary.push(`Als Alternative zu ${describeRef(items, parent.position.id)}:`)
      } else if (input.replaceRef) {
        const target = resolveRef(items, input.replaceRef)
        if (target.kind === 'group') throw new ActionError('Eine Gruppe lässt sich nicht durch einen Artikel ersetzen.')
        id = target.kind === 'position' ? target.position.id : target.alternative.id
        next = updateLine(items, id, fields)
        summary.push(`${describeRef(items, id)} wird ersetzt durch:`)
      } else {
        const after = anchorId(items, input.afterRef, ctx.selectedId)
        const inserted = insertLines(items, after, [fields], ctx.newId)
        next = inserted.items
        id = inserted.ids[0]!
        summary.push(`Neue Position${after ? ` nach ${describeRef(items, after)}` : ' am Ende'}:`)
      }
      marks[id] = input.replaceRef ? 'changed' : 'added'
      const line = findItem(next, id)
      const shown = line?.kind === 'position' ? line.position : line?.kind === 'alternative' ? line.alternative : null
      if (shown) summary.push(`- ${lineText(shown)}`)
      const source = position.priceSource
      const how =
        pricing.mode === 'markup'
          ? `Einkauf ${formatMoney(source.purchasePriceCents ?? 0)} + ${formatPercent(pricing.percent ?? 0)} % Aufschlag`
          : pricing.mode === 'list'
            ? 'Listenpreis'
            : pricing.mode === 'hiddenDiscount'
              ? `Liste − ${formatPercent(pricing.percent ?? 0)} %`
              : pricing.mode === 'visibleDiscount'
                ? `Liste mit ${formatPercent(pricing.percent ?? 0)} % Rabatt (sichtbar)`
                : 'eigener Preis'
      const per = (article.unitQuantity ?? 1) > 1 ? ` je ${article.catalogUnit} (die Menge zählt in dieser Einheit)` : ''
      summary.push(`- ${source.supplierName} ${source.articleNo} · Preis: ${how}${per}`)
      return done({ ...draft, items: next })
    }

    case 'update_document': {
      const input = rawInput as AssistantActionInput<'update_document'>
      const changes = input.changes
      let next: Draft = { ...draft }
      const entries = Object.entries(changes).filter(([, v]) => v !== undefined)
      if (entries.length === 0) throw new ActionError('Keine Änderung angegeben.')
      for (const [key, value] of entries) {
        const label = HEADER_LABELS[key] ?? key
        switch (key) {
          case 'status': {
            const allowed: readonly string[] = draft.type === 'OFFER' ? OFFER_STATUSES : INVOICE_STATUSES
            if (!allowed.includes(value as string)) throw new ActionError(`Status ${String(value)} gibt es bei ${draft.type === 'OFFER' ? 'Angeboten' : 'Rechnungen'} nicht.`)
            const labels: Record<string, string> = draft.type === 'OFFER' ? OFFER_STATUS_LABELS : INVOICE_STATUS_LABELS
            next = { ...next, status: value as Draft['status'] }
            summary.push(`${label}: ${labels[draft.status] ?? draft.status} → **${labels[value as string]}**`)
            break
          }
          case 'validUntil': {
            if (draft.type !== 'OFFER') throw new ActionError('„Gültig bis“ gibt es nur bei Angeboten.')
            next = { ...next, validUntil: value as string | null }
            summary.push(`${label}: ${draft.validUntil ?? '–'} → **${(value as string | null) ?? '–'}**`)
            break
          }
          case 'customerId': {
            const customer = ctx.customer
            if (!customer) throw new ActionError('Der Kunde ist nicht geladen.')
            next = {
              ...next,
              customerId: customer.id,
              customer: { name: customer.name, address: customer.address, uid: customer.uid, customerNumber: customer.customerNumber, isBusiness: customer.isBusiness },
              ...(draft.customerId !== customer.id && changes.siteId === undefined ? { siteId: null, site: null } : {}),
            }
            summary.push(`${label}: ${clip(draft.customer.name.split('\n')[0] ?? '') || '–'} → **${clip(customer.name.split('\n')[0] ?? '')}**`)
            break
          }
          case 'siteId': {
            const site = ctx.site ?? null
            if (value !== null && !site) throw new ActionError('Der Standort ist nicht geladen.')
            next = { ...next, siteId: site?.id ?? null, site: site ? { name: site.name, address: site.address } : null }
            summary.push(`${label}: ${draft.site?.name ?? '–'} → **${site?.name ?? '(keiner)'}**`)
            break
          }
          case 'servicePeriod': {
            next = { ...next, servicePeriod: value as ServicePeriod | null }
            summary.push(`${label}: ${periodText(draft.servicePeriod)} → **${periodText(value as ServicePeriod | null)}**`)
            break
          }
          case 'vatRate':
          case 'discountPercent': {
            const n = value as number
            if (!hasMaxDecimals(n, 2)) throw new ActionError(`${label}: höchstens 2 Nachkommastellen.`)
            next = { ...next, [key]: n }
            summary.push(`${label}: ${formatPercent(draft[key])} % → **${formatPercent(n)} %**`)
            break
          }
          default: {
            const before = String((draft as unknown as Record<string, unknown>)[key] ?? '')
            next = { ...next, [key]: value }
            summary.push(`${label}: ${textChange(before, String(value ?? ''))}`)
          }
        }
      }
      headline = summary.join('; ').replace(/\*\*/g, '')
      return done(next)
    }
  }
}

/** „Menge 3 → 5 Stunden, Preis 65,00 € → 70,00 €“ */
function lineDiff(before: Alternative, after: Alternative): string {
  const parts: string[] = []
  if (before.title !== after.title) parts.push(`Bezeichnung „${after.title}“`)
  if (before.quantity !== after.quantity || before.unit !== after.unit)
    parts.push(`Menge ${formatQuantity(before.quantity)} → ${formatQuantity(after.quantity)} ${unitText(after.unit, after.quantity)}`)
  if (before.unitPriceCents !== after.unitPriceCents) parts.push(`Preis ${formatMoney(before.unitPriceCents)} → ${formatMoney(after.unitPriceCents)}`)
  if (before.discountPercent !== after.discountPercent) parts.push(`Rabatt ${formatPercent(before.discountPercent)} % → ${formatPercent(after.discountPercent)} %`)
  if (before.text !== after.text) parts.push('Zusatztext')
  if (JSON.stringify(before.priceSource ?? null) !== JSON.stringify(after.priceSource ?? null)) parts.push('Einkauf')
  return parts.join(', ') || 'geändert'
}

function collectIds(items: readonly DocumentItem[]): string[] {
  return items.flatMap((item) => (item.type === 'POSITION' ? [item.id, ...item.alternatives.map((a) => a.id)] : [item.id]))
}

/** Outline of lines for the tool result (what the model needs to continue: ids and position numbers). */
export function outlineOf(items: readonly DocumentItem[], ids: readonly string[]): { id: string; pos: string; title: string }[] {
  const index = positionIndex(items)
  const byId = new Map([...index.entries()].map(([pos, id]) => [id, pos]))
  return ids.flatMap((id) => {
    const found = findItem(items, id)
    if (!found) return []
    const title = found.kind === 'group' ? found.group.title : found.kind === 'position' ? found.position.title : found.alternative.title
    return [{ id, pos: byId.get(id) ?? '', title }]
  })
}
