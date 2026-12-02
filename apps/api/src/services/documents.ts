// Documents (offers and invoices): list, get, create, update, delete (permanently), duplicate, convert offer →
// invoice, checks. Domain rules (validation, totals, numbers, conversion, checks) come from @hte/shared; this module
// handles persistence, number reservation and optimistic locking. Export (number + PDF): see `export.ts`.
//
// Principle „frei bearbeitbar + Prüfungen“: saving only fails for structurally invalid input, a number taken by
// another document (409) or a stale version (409). Everything else is reported as checks in the result.
// Hard rules (legal state of invoices): invoice status SENT/PAID/CANCELLED only after the export (422), deleting or
// renumbering an exported invoice only with `confirm: true` by an admin (409 otherwise; audit log), exported numbers
// are never reissued (`issued_numbers`). Agents (MCP/API keys) only work on drafts (see `permissions.ts`).
import {
  DOCUMENT_TYPE_LABELS,
  DocumentItemsSchema,
  DocumentSchema,
  INVOICE_STATUSES_REQUIRING_EXPORT,
  MAX_DOCUMENT_TOTAL_CENTS,
  calculateDocumentTotals,
  checkDocumentDeletion,
  convertOfferToInvoice,
  createEmptyDocument,
  exportedInvoiceChangeCheck,
  formatMoney,
  hasErrors,
  isoDateInTimeZone,
  offerOverbillingCheck,
  randomId,
  runChecks,
  statusLabel,
  statusRequiresExportCheck,
} from '@hte/shared'
import type { CalculableDocument, InvoiceStatus } from '@hte/shared'
import type { Check, CustomerSnapshot, Document, DocumentItem, DocumentType, Invoice, Offer } from '@hte/shared'
import { and, asc, count, desc, eq, gte, ilike, lte, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { documents } from '../db/schema/index.ts'
import { appendAudit } from './audit.ts'
import type { ServiceContext } from './context.ts'
import { actorOf, nowOf } from './context.ts'
import { assertCustomerExists, customerSnapshot } from './customers.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { recordIssuedNumber, releaseReservation, reserveManualNumber, reserveNextNumber, usedNumbers } from './numbers.ts'
import { forbidAgent, forbidden, isAgent, requireAdmin } from './permissions.ts'
import {
  ConvertInputSchema,
  DeleteOptionsSchema,
  DocumentCreateInputSchema,
  DocumentListFilterSchema,
  DocumentUpdateInputSchema,
  DuplicateInputSchema,
  TotalsPreviewInputSchema,
} from './schemas.ts'
import { getCompanySettings, getNumberRange } from './settings.ts'
import type {
  ConvertInput,
  DocumentChecksResult,
  DeleteOptions,
  DocumentCreateInput,
  DocumentDeleteResult,
  DocumentListFilter,
  DocumentListResult,
  DocumentResult,
  DocumentSummary,
  DocumentUpdateInput,
  DuplicateInput,
  ItemsInput,
  OfferInvoicing,
  StoredDocument,
  TotalsPreview,
  TotalsPreviewInput,
} from './schemas.ts'
import { containsPattern, nonEmpty, searchWords } from './search.ts'

type DocumentRow = typeof documents.$inferSelect

// ---------- Mapping ----------

const iso = (date: Date) => date.toISOString()

function totalsOf(row: DocumentRow) {
  return {
    positionsSumCents: row.positionsSumCents,
    discountCents: row.discountCents,
    netCents: row.netCents,
    vatCents: row.vatCents,
    grossCents: row.grossCents,
  }
}

export function toStored(row: DocumentRow): StoredDocument {
  const base = {
    id: row.id,
    number: row.number,
    date: row.date,
    servicePeriod: row.servicePeriod ?? null,
    customer: row.customer,
    subject: row.subject,
    projectName: row.projectName,
    headline: row.headline,
    headerText: row.headerText,
    footerText: row.footerText,
    vatRate: row.vatRate,
    discountPercent: row.discountPercent,
    reverseCharge: row.reverseCharge,
    items: row.items,
    sourceDocumentId: row.sourceDocumentId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    exportedAt: row.exportedAt ? iso(row.exportedAt) : null,
    customerId: row.customerId,
    version: row.version,
    createdBy: row.createdBy,
    totals: totalsOf(row),
  }
  if (row.type === 'OFFER') {
    const status = row.status as Offer['status']
    return { ...base, type: 'OFFER', status, validUntil: row.validUntil, statusLabel: statusLabel({ type: 'OFFER', status }) }
  }
  const status = row.status as Extract<Document, { type: 'INVOICE' }>['status']
  return { ...base, type: 'INVOICE', status, statusLabel: statusLabel({ type: 'INVOICE', status }) }
}

function toSummary(row: DocumentRow): DocumentSummary {
  const stored = toStored(row)
  return {
    id: stored.id,
    type: stored.type,
    number: stored.number,
    status: stored.status,
    statusLabel: stored.statusLabel,
    date: stored.date,
    validUntil: stored.type === 'OFFER' ? stored.validUntil : null,
    customerId: stored.customerId,
    customer: stored.customer,
    subject: stored.subject,
    projectName: stored.projectName,
    totals: stored.totals,
    sourceDocumentId: stored.sourceDocumentId,
    version: stored.version,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    exportedAt: stored.exportedAt,
  }
}

/** Domain document (shared `Document`) from a stored document. */
export function toDomainDocument(stored: StoredDocument): Document {
  const { customerId: _c, version: _v, createdBy: _b, statusLabel: _s, totals: _t, ...document } = stored
  return document as Document
}

/**
 * Totals of a document; amounts beyond `MAX_DOCUMENT_TOTAL_CENTS` (10 Mrd. €) are input errors (422) – they would
 * overflow the database columns.
 */
export function boundedTotals(document: CalculableDocument) {
  const totals = calculateDocumentTotals(document)
  const largest = Math.max(Math.abs(totals.positionsSumCents), Math.abs(totals.netCents), Math.abs(totals.grossCents))
  if (!Number.isSafeInteger(largest) || largest > MAX_DOCUMENT_TOTAL_CENTS) {
    throw new ServiceError(
      'validation_error',
      `Die Belegsumme ist zu groß (höchstens ${formatMoney(MAX_DOCUMENT_TOTAL_CENTS)}) – bitte Mengen und Preise prüfen.`,
      { issues: [{ path: ['items'], message: 'Belegsumme zu groß' }] },
    )
  }
  return totals
}

/** Column values for a validated document, incl. recomputed totals. */
export function documentRowValues(document: Document) {
  const totals = boundedTotals(document)
  return {
    type: document.type,
    number: document.number,
    status: document.status,
    date: document.date,
    customer: document.customer,
    subject: document.subject,
    projectName: document.projectName,
    headline: document.headline,
    headerText: document.headerText,
    footerText: document.footerText,
    vatRate: document.vatRate,
    discountPercent: document.discountPercent,
    reverseCharge: document.reverseCharge,
    servicePeriod: document.servicePeriod,
    validUntil: document.type === 'OFFER' ? document.validUntil : null,
    items: document.items,
    positionsSumCents: totals.positionsSumCents,
    discountCents: totals.documentDiscountCents,
    netCents: totals.netCents,
    vatCents: totals.vatCents,
    grossCents: totals.grossCents,
    sourceDocumentId: document.sourceDocumentId,
    createdAt: new Date(document.createdAt),
    updatedAt: new Date(document.updatedAt),
    exportedAt: document.exportedAt ? new Date(document.exportedAt) : null,
  }
}

/** Fills missing item/alternative IDs. */
function withItemIds(items: ItemsInput): unknown[] {
  return items.map((item) =>
    item.type === 'GROUP'
      ? { ...item, id: item.id ?? randomId() }
      : {
          ...item,
          id: item.id ?? randomId(),
          alternatives: (item.alternatives ?? []).map((alternative) => ({ ...alternative, id: alternative.id ?? randomId() })),
        },
  )
}

/** Fresh IDs for all items (copies). */
function renewItemIds(items: DocumentItem[]): DocumentItem[] {
  return items.map((item) =>
    item.type === 'GROUP'
      ? { ...item, id: randomId() }
      : { ...item, id: randomId(), alternatives: item.alternatives.map((alternative) => ({ ...alternative, id: randomId() })) },
  )
}

function validateDocument(candidate: unknown): Document {
  return parseOrThrow(DocumentSchema, candidate, 'Beleg')
}

/** Removes keys whose value is `undefined` (= "not provided"). */
function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>
}

// ---------- Checks and offer invoicing ----------

/** The number of this document was just set/changed/removed: previous number (for the change hints). */
export interface NumberChange {
  previousNumber: string | null
  /** The previous number was exported and stays consumed (`NUMBER_RETIRED` instead of „wird frei“). */
  previousNumberRetired?: boolean
}

/**
 * Checks of @hte/shared for a stored document, with company settings and the number range of its type.
 * Without `numberChange` the stored number is checked; with it, the hints of a number change apply.
 */
export async function documentChecks(db: Db, stored: StoredDocument, options: { numberChange?: NumberChange } = {}): Promise<Check[]> {
  const company = await getCompanySettings({ db })
  const { pattern } = await getNumberRange(db, stored.type)
  const used = await usedNumbers(db, stored.type, stored.id)
  const checks = runChecks(toDomainDocument(stored), {
    company,
    numbers: { pattern, usedNumbers: used, ...(options.numberChange ? { change: options.numberChange } : {}) },
  })
  const overbilled = await overbillingCheck(db, stored)
  return overbilled ? [...checks, overbilled] : checks
}

/**
 * Partial invoices: warning `OFFER_OVERBILLED` on an offer and on its invoices if the (non-cancelled) invoices
 * together exceed the offer total.
 */
async function overbillingCheck(db: Db, stored: StoredDocument): Promise<Check | null> {
  let offer: StoredDocument | undefined = stored.type === 'OFFER' ? stored : undefined
  if (!offer && stored.sourceDocumentId) {
    const [row] = await db.select().from(documents).where(eq(documents.id, stored.sourceDocumentId))
    if (row?.type === 'OFFER') offer = toStored(row)
  }
  if (!offer) return null
  const invoicing = await offerInvoicing(db, offer)
  return offerOverbillingCheck({ offerNumber: offer.number, offerGrossCents: offer.totals.grossCents, invoicedGrossCents: invoicing.invoicedGrossCents })
}

/** Invoices created from an offer and the amount invoiced (cancelled invoices don't count). */
export async function offerInvoicing(db: Db, offer: StoredDocument): Promise<OfferInvoicing> {
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.sourceDocumentId, offer.id), eq(documents.type, 'INVOICE')))
    .orderBy(asc(documents.date), asc(documents.createdAt))
  const invoices = rows.map((row) => {
    const status = row.status as Invoice['status']
    return {
      id: row.id,
      number: row.number,
      status,
      statusLabel: statusLabel({ type: 'INVOICE', status }),
      date: row.date,
      netCents: row.netCents,
      grossCents: row.grossCents,
      exportedAt: row.exportedAt ? iso(row.exportedAt) : null,
    }
  })
  const counted = invoices.filter((invoice) => invoice.status !== 'CANCELLED')
  const invoicedGrossCents = counted.reduce((sum, invoice) => sum + invoice.grossCents, 0)
  return {
    invoices,
    invoicedNetCents: counted.reduce((sum, invoice) => sum + invoice.netCents, 0),
    invoicedGrossCents,
    offerNetCents: offer.totals.netCents,
    offerGrossCents: offer.totals.grossCents,
    remainingGrossCents: offer.totals.grossCents - invoicedGrossCents,
  }
}

/** Document + checks + (for offers) invoicing information. */
export async function documentResult(db: Db, stored: StoredDocument, options: { numberChange?: NumberChange } = {}): Promise<DocumentResult> {
  const checks = await documentChecks(db, stored, options)
  const invoicing = stored.type === 'OFFER' ? await offerInvoicing(db, stored) : null
  return { document: stored, checks, invoicing }
}

// ---------- Reading ----------

export async function findRow(db: Db, id: string, options: { forUpdate?: boolean } = {}): Promise<DocumentRow> {
  const query = db.select().from(documents).where(eq(documents.id, id))
  const [row] = options.forUpdate ? await query.for('update') : await query
  if (!row) throw notFound(`Beleg ${id} nicht gefunden.`)
  return row
}

/** The stored document only (without checks). */
export async function getDocument(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<StoredDocument> {
  return toStored(await findRow(ctx.db, id))
}

/** Document with checks and (offers) the invoices created from it. */
export async function getDocumentResult(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<DocumentResult> {
  return documentResult(ctx.db, toStored(await findRow(ctx.db, id)))
}

/** Checks of a document; `exportable` is false if a check with severity `error` blocks the export. */
export async function getDocumentChecks(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<DocumentChecksResult> {
  const checks = await documentChecks(ctx.db, toStored(await findRow(ctx.db, id)))
  return { checks, exportable: !hasErrors(checks) }
}

/** Lists documents (newest first) with the filters of the old app plus free text and paging. */
export async function listDocuments(ctx: Pick<ServiceContext, 'db'>, filter: DocumentListFilter = {}): Promise<DocumentListResult> {
  const f = parseOrThrow(DocumentListFilterSchema, filter, 'Suche')
  const conditions: SQL[] = []
  if (f.type) conditions.push(eq(documents.type, f.type))
  if (f.status) conditions.push(eq(documents.status, f.status))
  if (f.customerId) conditions.push(eq(documents.customerId, f.customerId))
  const number = nonEmpty(f.number)
  if (number) conditions.push(ilike(documents.number, containsPattern(number)))
  const customerName = nonEmpty(f.customerName)
  if (customerName) conditions.push(sql`${documents.customer}->>'name' ilike ${containsPattern(customerName)}`)
  const subject = nonEmpty(f.subject)
  if (subject) conditions.push(ilike(documents.subject, containsPattern(subject)))
  const projectName = nonEmpty(f.projectName)
  if (projectName) conditions.push(ilike(documents.projectName, containsPattern(projectName)))
  if (f.dateFrom) conditions.push(gte(documents.date, f.dateFrom))
  if (f.dateTo) conditions.push(lte(documents.date, f.dateTo))
  if (f.netMinCents !== undefined) conditions.push(gte(documents.netCents, f.netMinCents))
  if (f.netMaxCents !== undefined) conditions.push(lte(documents.netCents, f.netMaxCents))
  for (const word of searchWords(f.q)) {
    const pattern = containsPattern(word)
    conditions.push(
      or(
        ilike(documents.number, pattern),
        ilike(documents.subject, pattern),
        ilike(documents.projectName, pattern),
        ilike(documents.headline, pattern),
        sql`${documents.customer}->>'name' ilike ${pattern}`,
        sql`${documents.customer}->>'address' ilike ${pattern}`,
        // Only titles and texts of positions/groups and alternatives – never JSON keys or other values.
        sql`exists (
          select 1 from jsonb_array_elements(${documents.items}) as item
          where item->>'title' ilike ${pattern} or item->>'text' ilike ${pattern}
            or exists (
              select 1 from jsonb_array_elements(coalesce(item->'alternatives', '[]'::jsonb)) as alternative
              where alternative->>'title' ilike ${pattern} or alternative->>'text' ilike ${pattern}
            )
        )`,
      )!,
    )
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined
  const [rows, [total]] = await Promise.all([
    ctx.db
      .select()
      .from(documents)
      .where(where)
      .orderBy(desc(documents.date), desc(documents.number), desc(documents.createdAt))
      .limit(f.limit)
      .offset(f.offset),
    ctx.db.select({ value: count() }).from(documents).where(where),
  ])
  return { items: rows.map(toSummary), total: total?.value ?? 0, limit: f.limit, offset: f.offset }
}

// ---------- Writing ----------

type NumberMode = { kind: 'auto' } | { kind: 'none' } | { kind: 'manual'; number: string }

/** Number of a new document: manual/none as given; omitted → automatic only if the range assigns on `create`. */
async function numberModeOf(db: Db, type: DocumentType, number: string | null | undefined): Promise<NumberMode> {
  if (number === null) return { kind: 'none' }
  if (number !== undefined) return { kind: 'manual', number }
  const { assignOn } = await getNumberRange(db, type)
  return assignOn === 'create' ? { kind: 'auto' } : { kind: 'none' }
}

/** Inserts a validated document and reserves its number in the same transaction. */
async function insertDocument(
  tx: Db,
  ctx: ServiceContext,
  document: Document,
  options: { customerId: string | null; numberMode: NumberMode },
): Promise<{ stored: StoredDocument; numberChange?: NumberChange }> {
  await tx.insert(documents).values({
    id: document.id,
    ...documentRowValues({ ...document, number: null }),
    customerId: options.customerId,
    createdBy: ctx.userId,
    version: 1,
  })
  let number: string | null = null
  const mode = options.numberMode
  if (mode.kind === 'auto') {
    number = await reserveNextNumber(tx, document.type, document.id, document.date)
  } else if (mode.kind === 'manual') {
    await reserveManualNumber(tx, { type: document.type, documentId: document.id, number: mode.number })
    number = mode.number
  }
  const [row] = number
    ? await tx.update(documents).set({ number }).where(eq(documents.id, document.id)).returning()
    : await tx.select().from(documents).where(eq(documents.id, document.id))
  return { stored: toStored(row!), ...(number ? { numberChange: { previousNumber: null } } : {}) }
}

async function resolveCustomer(
  tx: Db,
  customerId: string | null | undefined,
  customer: CustomerSnapshot | undefined,
): Promise<CustomerSnapshot | undefined> {
  if (customerId) {
    if (customer) {
      await assertCustomerExists(tx, customerId)
      return customer
    }
    return customerSnapshot(tx, customerId).catch((error: unknown) => {
      if (error instanceof ServiceError && error.code === 'not_found') {
        throw new ServiceError('validation_error', `Kunde ${customerId} gibt es nicht.`, { details: { customerId } })
      }
      throw error
    })
  }
  return customer
}

/**
 * Creates an offer or invoice. Without `number` the number is assigned according to the number range
 * (`assignOn: 'create'` → now, default for offers; `'export'` → at export, default for invoices). A manual
 * `number` is reserved (taken by another document → `number_conflict`); `number: null` creates a document
 * without number. Missing fields get the defaults of the old app. The result contains the checks.
 */
export async function createDocument(ctx: ServiceContext, input: DocumentCreateInput): Promise<DocumentResult> {
  const data = parseOrThrow(DocumentCreateInputSchema, input, 'Beleg')
  if (isAgent(ctx)) {
    if (data.status !== undefined && data.status !== 'DRAFT') throw forbidden('Agents legen nur Entwürfe an (Status DRAFT).')
    if (data.number !== undefined) throw forbidden('Agents dürfen keine Nummern setzen – Nummern vergibt das System.')
  }
  if (data.type === 'INVOICE' && data.status) assertInvoiceStatusAllowed(data.status, null)
  return ctx.db.transaction(async (tx) => {
    const now = iso(nowOf(ctx))
    const empty = createEmptyDocument(data.type, { now, ...(data.date ? { date: data.date } : {}) })
    const customer = await resolveCustomer(tx, data.customerId, data.customer)
    const { number, customerId, items, ...fields } = data
    const document = validateDocument({
      ...empty,
      ...defined(fields),
      ...(customer ? { customer } : {}),
      ...(items ? { items: withItemIds(items) } : {}),
      id: randomId(),
      number: null,
      sourceDocumentId: null,
      exportedAt: null,
    })
    const numberMode = await numberModeOf(tx, document.type, number)
    const { stored, numberChange } = await insertDocument(tx, ctx, document, { customerId: customerId ?? null, numberMode })
    return documentResult(tx, stored, numberChange ? { numberChange } : {})
  })
}

function versionConflict(row: DocumentRow, expected: number): ServiceError {
  return new ServiceError(
    'version_conflict',
    `Der Beleg wurde inzwischen geändert (Version ${row.version}, erwartet ${expected}). Bitte neu laden.`,
    { details: { currentVersion: row.version } },
  )
}

/** Throws `version_conflict` if `expected` is given and doesn't match. */
export function assertVersion(row: DocumentRow, expected: number | undefined): void {
  if (expected !== undefined && row.version !== expected) throw versionConflict(row, expected)
}

/** Invoices: SENT/PAID/CANCELLED only after the export (legal state) – otherwise 422 with `STATUS_REQUIRES_EXPORT`. */
function assertInvoiceStatusAllowed(status: InvoiceStatus, exportedAt: Date | null): void {
  if (exportedAt === null && INVOICE_STATUSES_REQUIRING_EXPORT.includes(status)) {
    const check = statusRequiresExportCheck(status)
    throw new ServiceError('status_requires_export', check.message, { checks: [check], details: { status } })
  }
}

/** Agents: only drafts that were never exported; no number changes; status only DRAFT. Checked on the locked row. */
function assertAgentMayEdit(ctx: ServiceContext, row: DocumentRow, data: { number?: unknown; status?: unknown }): void {
  if (!isAgent(ctx)) return
  if (row.status !== 'DRAFT' || row.exportedAt !== null) {
    const label = statusLabel({ type: row.type, status: row.status } as Pick<Offer, 'type' | 'status'>)
    throw forbidden(
      `Der Beleg ist „${label}“${row.exportedAt ? ' und wurde bereits exportiert' : ''} – Agents dürfen nur nie exportierte Entwürfe ändern. Bitte in der App ändern.`,
      { status: row.status, exported: row.exportedAt !== null },
    )
  }
  if (data.number !== undefined) throw forbidden('Agents dürfen Nummern nicht ändern – Nummern vergibt das System.')
  if (data.status !== undefined && data.status !== 'DRAFT') throw forbidden('Agents dürfen den Status nur auf DRAFT (In Arbeit) setzen.')
}

/** Exported invoice: deleting/renumbering needs `confirm: true` (409 with the check otherwise) and an admin. */
function assertExportedInvoiceChange(ctx: ServiceContext, row: DocumentRow, action: 'delete' | 'renumber', confirm: boolean | undefined): void {
  if (row.type !== 'INVOICE' || row.exportedAt === null) return
  const check = exportedInvoiceChangeCheck(action, row.number)
  if (!confirm) throw new ServiceError('confirmation_required', check.message, { checks: [check], details: { documentId: row.id } })
  requireAdmin(ctx, action === 'delete' ? 'Exportierte Rechnungen löschen' : 'Exportierte Rechnungen umnummerieren')
}

/**
 * Changes a document (only the provided fields; `items` replaces all items). Requires the current
 * `version`. A changed number is reserved (moving the reservation atomically; taken → `number_conflict`),
 * `number: null` frees it. Hints about the change are part of the checks.
 */
export async function updateDocument(ctx: ServiceContext, id: string, input: DocumentUpdateInput): Promise<DocumentResult> {
  const data = parseOrThrow(DocumentUpdateInputSchema, input, 'Änderung')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    assertVersion(row, data.version)
    assertAgentMayEdit(ctx, row, data)
    const current = toDomainDocument(toStored(row))
    if (current.type === 'INVOICE' && data.validUntil) {
      throw new ServiceError('validation_error', '„Gültig bis“ gibt es nur bei Angeboten.')
    }
    const numberChanges = data.number !== undefined && data.number !== row.number
    if (numberChanges) assertExportedInvoiceChange(ctx, row, 'renumber', data.confirm)

    const customerIdChanged = data.customerId !== undefined && data.customerId !== row.customerId
    const customer = await resolveCustomer(
      tx,
      data.customerId,
      data.customer ?? (customerIdChanged ? undefined : current.customer),
    )
    const { version: _version, confirm: _confirm, reason, number, customerId, items, validUntil, ...fields } = data
    const now = iso(nowOf(ctx))
    const document = validateDocument({
      ...current,
      ...defined(fields),
      ...(current.type === 'OFFER' && validUntil !== undefined ? { validUntil } : {}),
      ...(customer ? { customer } : {}),
      ...(items ? { items: withItemIds(items) } : {}),
      updatedAt: now,
    })
    if (document.type === 'INVOICE' && document.status !== row.status) assertInvoiceStatusAllowed(document.status, row.exportedAt)

    let numberChange: NumberChange | undefined
    let nextNumber = row.number
    if (numberChanges && number !== undefined) {
      if (number === null) await releaseReservation(tx, id)
      else await reserveManualNumber(tx, { type: document.type, documentId: id, number })
      const exported = row.exportedAt !== null
      numberChange = { previousNumber: row.number, previousNumberRetired: exported && row.number !== null }
      nextNumber = number
      if (exported) {
        // The old number stays consumed (recorded at export); the new one is issued as well.
        if (number !== null) await recordIssuedNumber(tx, document.type, number, id)
        await appendAudit(tx, ctx, {
          action: 'renumber',
          documentId: id,
          documentType: document.type,
          number,
          previousNumber: row.number,
          reason: reason ?? null,
        })
      }
    }

    const [updated] = await tx
      .update(documents)
      .set({
        ...documentRowValues({ ...document, number: nextNumber }),
        customerId: customerId === undefined ? row.customerId : customerId,
        version: row.version + 1,
      })
      .where(and(eq(documents.id, id), eq(documents.version, row.version)))
      .returning()
    if (!updated) throw versionConflict(row, data.version)
    return documentResult(tx, toStored(updated), numberChange ? { numberChange } : {})
  })
}

/**
 * Deletes a document permanently (no trash, no restore). Its number reservation goes with it: a number that was
 * never exported is freed (`NUMBER_FREED`, e.g. „Rechnungsnummer 2027-018 wird frei – Lücke im Nummernkreis“); the
 * number of an exported document stays consumed (`NUMBER_RETIRED`). Deleting an **exported invoice** requires
 * `confirm: true` and an admin (409 `confirmation_required` with the check otherwise) and is logged in the audit log
 * with a snapshot of the document. Agents may not delete. Invoices created from a deleted offer keep existing (their
 * `sourceDocumentId` becomes `null`). `version` is optional; if given, it must match.
 */
export async function deleteDocument(ctx: ServiceContext, id: string, input: DeleteOptions = {}): Promise<DocumentDeleteResult> {
  const options = parseOrThrow(DeleteOptionsSchema, input, 'Löschen')
  forbidAgent(ctx, 'Löschen')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    assertVersion(row, options.version)
    assertExportedInvoiceChange(ctx, row, 'delete', options.confirm)
    const stored = toStored(row)
    const { pattern } = await getNumberRange(tx, stored.type)
    const checks = checkDocumentDeletion(stored, { pattern, usedNumbers: await usedNumbers(tx, stored.type, id) })
    if (row.exportedAt !== null) {
      if (row.number) await recordIssuedNumber(tx, stored.type, row.number, id)
      await appendAudit(tx, ctx, {
        action: 'delete',
        documentId: id,
        documentType: stored.type,
        number: row.number,
        reason: options.reason ?? null,
        // Snapshot for retention (BAO): the document as it was when it was deleted.
        details: { document: stored, role: actorOf(ctx).role },
      })
    }
    await tx.delete(documents).where(eq(documents.id, id))
    return { document: stored, checks }
  })
}

/** Copy of a document as new draft (date: today unless given); number according to the number range. */
export async function duplicateDocument(ctx: ServiceContext, id: string, input: DuplicateInput = {}): Promise<DocumentResult> {
  const data = parseOrThrow(DuplicateInputSchema, input, 'Duplizieren')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id)
    const source = toDomainDocument(toStored(row))
    const now = iso(nowOf(ctx))
    const document = validateDocument({
      ...source,
      id: randomId(),
      number: null,
      status: 'DRAFT',
      date: data.date ?? isoDateInTimeZone(now),
      items: renewItemIds(source.items),
      sourceDocumentId: null,
      createdAt: now,
      updatedAt: now,
      exportedAt: null,
    })
    const numberMode = await numberModeOf(tx, document.type, undefined)
    const { stored, numberChange } = await insertDocument(tx, ctx, document, { customerId: row.customerId, numberMode })
    return documentResult(tx, stored, numberChange ? { numberChange } : {})
  })
}

/**
 * Creates an invoice draft from an offer: for each position with alternatives, `selection` names the chosen
 * alternative (or `null` for the original position). An offer can be converted several times (partial
 * invoices); the offer is marked `INVOICED` after the first conversion, `invoicing` lists all its invoices and
 * the amount invoiced. The invoice gets its number according to the number range (default: at export).
 */
export async function convertOffer(
  ctx: ServiceContext,
  offerId: string,
  input: ConvertInput = {},
): Promise<{ invoice: StoredDocument; offer: StoredDocument; checks: Check[]; invoicing: OfferInvoicing }> {
  const data = parseOrThrow(ConvertInputSchema, input, 'Umwandlung')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, offerId, { forUpdate: true })
    assertVersion(row, data.version)
    const offer = toDomainDocument(toStored(row))
    if (offer.type !== 'OFFER') {
      throw new ServiceError('validation_error', `Beleg ${offerId} ist kein Angebot – nur Angebote können verrechnet werden.`)
    }
    const now = iso(nowOf(ctx))
    let invoice: Document
    try {
      invoice = convertOfferToInvoice(offer, data.selection, { now, ...(data.date ? { date: data.date } : {}) })
    } catch (error) {
      throw new ServiceError('validation_error', (error as Error).message, { cause: error })
    }
    const numberMode = await numberModeOf(tx, 'INVOICE', undefined)
    const { stored, numberChange } = await insertDocument(tx, ctx, invoice, { customerId: row.customerId, numberMode })
    let offerRow = row
    if (row.status !== 'INVOICED') {
      const [updatedOffer] = await tx
        .update(documents)
        .set({ status: 'INVOICED', updatedAt: new Date(now), version: row.version + 1 })
        .where(eq(documents.id, offerId))
        .returning()
      offerRow = updatedOffer!
    }
    const storedOffer = toStored(offerRow)
    return {
      invoice: stored,
      offer: storedOffer,
      checks: await documentChecks(tx, stored, numberChange ? { numberChange } : {}),
      invoicing: await offerInvoicing(tx, storedOffer),
    }
  })
}

/** Label for file names etc.: „Rechnung 2027-018“. */
export function documentTitle(document: Pick<Document, 'type' | 'number'>): string {
  return `${DOCUMENT_TYPE_LABELS[document.type]} ${document.number ?? 'Entwurf'}`
}

/** Pure preview of the totals for items (no database, nothing is stored). Same calculation as for stored documents. */
export function calculateTotalsPreview(input: TotalsPreviewInput): TotalsPreview {
  const data = parseOrThrow(TotalsPreviewInputSchema, input, 'Positionen')
  const items = parseOrThrow(DocumentItemsSchema, withItemIds(data.items), 'Positionen')
  const result = boundedTotals({ items, vatRate: data.vatRate, discountPercent: data.discountPercent, reverseCharge: data.reverseCharge })
  return {
    totals: {
      positionsSumCents: result.positionsSumCents,
      discountCents: result.documentDiscountCents,
      netCents: result.netCents,
      vatCents: result.vatCents,
      grossCents: result.grossCents,
    },
    groups: result.groups,
    positions: result.positions,
  }
}
