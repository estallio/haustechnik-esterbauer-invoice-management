// Documents (offers and invoices): list, get, create, update, soft delete, duplicate, convert offer → invoice.
// Domain rules (validation, totals, numbers, conversion) come from @hte/shared; this module handles
// persistence, number reservation and optimistic locking.
import {
  DOCUMENT_TYPE_LABELS,
  DocumentItemsSchema,
  DocumentSchema,
  calculateDocumentTotals,
  checkDocument,
  convertOfferToInvoice,
  createEmptyDocument,
  isoDateInTimeZone,
  randomId,
  statusLabel,
} from '@hte/shared'
import type { CustomerSnapshot, Document, DocumentItem, Offer } from '@hte/shared'
import { and, count, desc, eq, gte, ilike, isNull, lte, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { documents } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { assertCustomerExists, customerSnapshot } from './customers.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { releaseReservation, reserveManualNumber, reserveNextNumber } from './numbers.ts'
import {
  ConvertInputSchema,
  DocumentCreateInputSchema,
  DocumentListFilterSchema,
  DocumentUpdateInputSchema,
  DuplicateInputSchema,
  TotalsPreviewInputSchema,
} from './schemas.ts'
import type {
  ConvertInput,
  DocumentCreateInput,
  DocumentListFilter,
  DocumentListResult,
  DocumentSummary,
  DocumentUpdateInput,
  DuplicateInput,
  ItemsInput,
  StoredDocument,
  TotalsPreview,
  TotalsPreviewInput,
  Warning,
} from './schemas.ts'
import { containsPattern, nonEmpty, searchWords } from './search.ts'

type DocumentRow = typeof documents.$inferSelect

export interface DocumentWriteResult {
  document: StoredDocument
  /** Hints (manually set number, missing recipient UID); never blocking. */
  warnings: Warning[]
}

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

function toStored(row: DocumentRow): StoredDocument {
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
    items: row.items,
    sourceDocumentId: row.sourceDocumentId,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    deletedAt: row.deletedAt ? iso(row.deletedAt) : null,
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
    deletedAt: stored.deletedAt,
  }
}

/** Domain document (shared `Document`) from a stored document. */
export function toDomainDocument(stored: StoredDocument): Document {
  const { customerId: _c, version: _v, createdBy: _b, statusLabel: _s, totals: _t, ...document } = stored
  return document as Document
}

/** Column values for a validated document, incl. recomputed totals. */
export function documentRowValues(document: Document) {
  const totals = calculateDocumentTotals(document)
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
    deletedAt: document.deletedAt ? new Date(document.deletedAt) : null,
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

/** Document checks of @hte/shared (e.g. missing recipient UID) for a stored document. */
function documentWarnings(stored: StoredDocument): Warning[] {
  return checkDocument({ type: stored.type, customer: stored.customer, grossCents: stored.totals.grossCents })
}

// ---------- Reading ----------

async function findRow(db: Db, id: string, options: { forUpdate?: boolean; includeDeleted?: boolean } = {}): Promise<DocumentRow> {
  const where = options.includeDeleted ? eq(documents.id, id) : and(eq(documents.id, id), isNull(documents.deletedAt))
  const query = db.select().from(documents).where(where)
  const [row] = options.forUpdate ? await query.for('update') : await query
  if (!row) throw notFound(`Beleg ${id} nicht gefunden.`)
  return row
}

export async function getDocument(
  ctx: Pick<ServiceContext, 'db'>,
  id: string,
  options: { includeDeleted?: boolean } = {},
): Promise<StoredDocument> {
  return toStored(await findRow(ctx.db, id, options))
}

/** Lists documents (newest first) with the filters of the old app plus free text and paging. */
export async function listDocuments(ctx: Pick<ServiceContext, 'db'>, filter: DocumentListFilter = {}): Promise<DocumentListResult> {
  const f = parseOrThrow(DocumentListFilterSchema, filter, 'Suche')
  const conditions: SQL[] = []
  if (!f.includeDeleted) conditions.push(isNull(documents.deletedAt))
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
        sql`${documents.items}::text ilike ${pattern}`,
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

const numberModeOf = (number: string | null | undefined): NumberMode =>
  number === undefined ? { kind: 'auto' } : number === null ? { kind: 'none' } : { kind: 'manual', number }

/** Inserts a validated document and reserves its number in the same transaction. */
async function insertDocument(
  tx: Db,
  ctx: ServiceContext,
  document: Document,
  options: { customerId: string | null; numberMode: NumberMode },
): Promise<DocumentWriteResult> {
  await tx.insert(documents).values({
    id: document.id,
    ...documentRowValues({ ...document, number: null }),
    customerId: options.customerId,
    createdBy: ctx.userId,
    version: 1,
  })
  let number: string | null = null
  let warnings: Warning[] = []
  const mode = options.numberMode
  if (mode.kind === 'auto') {
    number = await reserveNextNumber(tx, document.type, document.id, document.date)
  } else if (mode.kind === 'manual') {
    warnings = await reserveManualNumber(tx, {
      type: document.type,
      documentId: document.id,
      number: mode.number,
      previousNumber: null,
      date: document.date,
    })
    number = mode.number
  }
  const [row] = number
    ? await tx.update(documents).set({ number }).where(eq(documents.id, document.id)).returning()
    : await tx.select().from(documents).where(eq(documents.id, document.id))
  const stored = toStored(row!)
  return { document: stored, warnings: [...warnings, ...documentWarnings(stored)] }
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
 * Creates an offer or invoice. Without `number` the next number of the number range is assigned and
 * reserved; a manual `number` is checked (hints in `warnings`, already taken → `number_conflict`);
 * `number: null` creates a document without number. Missing fields get the defaults of the old app.
 */
export async function createDocument(ctx: ServiceContext, input: DocumentCreateInput): Promise<DocumentWriteResult> {
  const data = parseOrThrow(DocumentCreateInputSchema, input, 'Beleg')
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
    })
    return insertDocument(tx, ctx, document, { customerId: customerId ?? null, numberMode: numberModeOf(number) })
  })
}

function versionConflict(row: DocumentRow, expected: number): ServiceError {
  return new ServiceError(
    'version_conflict',
    `Der Beleg wurde inzwischen geändert (Version ${row.version}, erwartet ${expected}). Bitte neu laden.`,
    { details: { currentVersion: row.version } },
  )
}

/**
 * Changes a document (only the provided fields; `items` replaces all items). Requires the current
 * `version`. A changed number is checked and its reservation moved atomically.
 */
export async function updateDocument(ctx: ServiceContext, id: string, input: DocumentUpdateInput): Promise<DocumentWriteResult> {
  const data = parseOrThrow(DocumentUpdateInputSchema, input, 'Änderung')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    if (row.version !== data.version) throw versionConflict(row, data.version)
    const current = toDomainDocument(toStored(row))
    if (current.type === 'INVOICE' && data.validUntil) {
      throw new ServiceError('validation_error', '„Gültig bis“ gibt es nur bei Angeboten.')
    }

    const customerIdChanged = data.customerId !== undefined && data.customerId !== row.customerId
    const customer = await resolveCustomer(
      tx,
      data.customerId,
      data.customer ?? (customerIdChanged ? undefined : current.customer),
    )
    const { version: _version, number, customerId, items, validUntil, ...fields } = data
    const now = iso(nowOf(ctx))
    const document = validateDocument({
      ...current,
      ...defined(fields),
      ...(current.type === 'OFFER' && validUntil !== undefined ? { validUntil } : {}),
      ...(customer ? { customer } : {}),
      ...(items ? { items: withItemIds(items) } : {}),
      updatedAt: now,
    })

    let warnings: Warning[] = []
    let nextNumber = row.number
    if (number !== undefined && number !== row.number) {
      if (number === null) {
        await releaseReservation(tx, id)
      } else {
        warnings = await reserveManualNumber(tx, {
          type: document.type,
          documentId: id,
          number,
          previousNumber: row.number,
          date: document.date,
        })
      }
      nextNumber = number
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
    const stored = toStored(updated)
    return { document: stored, warnings: [...warnings, ...documentWarnings(stored)] }
  })
}

/**
 * Soft delete. The number stays reserved (it is never reused). `version` is optional; if given, it must
 * match.
 */
export async function deleteDocument(ctx: ServiceContext, id: string, options: { version?: number } = {}): Promise<StoredDocument> {
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    if (options.version !== undefined && row.version !== options.version) throw versionConflict(row, options.version)
    const now = nowOf(ctx)
    const [updated] = await tx
      .update(documents)
      .set({ deletedAt: now, updatedAt: now, version: row.version + 1 })
      .where(eq(documents.id, id))
      .returning()
    return toStored(updated!)
  })
}

/** Copy of a document as new draft with the next number (date: today unless given). */
export async function duplicateDocument(ctx: ServiceContext, id: string, input: DuplicateInput = {}): Promise<DocumentWriteResult> {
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
      deletedAt: null,
    })
    return insertDocument(tx, ctx, document, { customerId: row.customerId, numberMode: { kind: 'auto' } })
  })
}

/**
 * Creates an invoice from an offer: for each position with alternatives, `selection` names the chosen
 * alternative (or `null` for the original position). The invoice gets the next invoice number, the offer
 * is marked `INVOICED`.
 */
export async function convertOffer(
  ctx: ServiceContext,
  offerId: string,
  input: ConvertInput = {},
): Promise<{ invoice: StoredDocument; offer: StoredDocument; warnings: Warning[] }> {
  const data = parseOrThrow(ConvertInputSchema, input, 'Umwandlung')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, offerId, { forUpdate: true })
    if (data.version !== undefined && row.version !== data.version) throw versionConflict(row, data.version)
    const offer = toDomainDocument(toStored(row))
    if (offer.type !== 'OFFER') {
      throw new ServiceError('validation_error', `Beleg ${offerId} ist kein Angebot – nur Angebote können verrechnet werden.`)
    }
    if (offer.status === 'INVOICED') {
      throw new ServiceError('conflict', `Das Angebot ${offer.number ?? offerId} wurde bereits verrechnet.`, {
        details: { offerId },
      })
    }
    const now = iso(nowOf(ctx))
    let invoice: Document
    try {
      invoice = convertOfferToInvoice(offer, data.selection, { now, ...(data.date ? { date: data.date } : {}) })
    } catch (error) {
      throw new ServiceError('validation_error', (error as Error).message, { cause: error })
    }
    const result = await insertDocument(tx, ctx, invoice, { customerId: row.customerId, numberMode: { kind: 'auto' } })
    const [updatedOffer] = await tx
      .update(documents)
      .set({ status: 'INVOICED', updatedAt: new Date(now), version: row.version + 1 })
      .where(eq(documents.id, offerId))
      .returning()
    return { invoice: result.document, offer: toStored(updatedOffer!), warnings: result.warnings }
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
  const result = calculateDocumentTotals({ items, vatRate: data.vatRate, discountPercent: data.discountPercent })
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
