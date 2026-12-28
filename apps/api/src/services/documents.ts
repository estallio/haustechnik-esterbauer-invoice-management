// Documents (offers and invoices): list, get, create, update, delete (permanently), duplicate, convert offer →
// invoice, checks. Domain rules (validation, totals, numbers, conversion, checks) come from @hte/shared; this module
// handles persistence, number reservation and optimistic locking. Issuing (number + frozen PDF): see `issue.ts`.
//
// Principle „frei bearbeitbar + Prüfungen“: saving only fails for structurally invalid input, a number taken by
// another document (409) or a stale version (409). Everything else is reported as checks in the result (e.g. an
// invoice marked as sent/paid that was never issued → warning `STATUS_NOT_ISSUED`).
// Hard rules (legal state of issued invoices): deleting or renumbering an issued invoice only with `confirm: true` by an
// admin (409 otherwise; audit log), issued numbers are never reissued (`issued_numbers`). The content of an issued
// document (everything except the status) is only changed by admins (audit log `edit`; the list marks it „nach
// Ausstellung geändert“ until it is issued again); the status stays free for everyone. Agents (MCP/API keys) only work
// on drafts that were never issued (see `permissions.ts`).
import {
  DOCUMENT_TYPE_LABELS,
  DocumentItemsSchema,
  DocumentSchema,
  MAX_DOCUMENT_TOTAL_CENTS,
  calculateDocumentTotals,
  checkDocumentDeletion,
  convertOfferToInvoice,
  createEmptyDocument,
  formatMoney,
  hasErrors,
  isoDateInTimeZone,
  issuedInvoiceChangeCheck,
  randomId,
  runChecks,
  statusLabel,
} from '@hte/shared'
import type { CalculableDocument } from '@hte/shared'
import type { Check, CustomerSnapshot, Document, DocumentItem, DocumentType, Offer, SiteSnapshot } from '@hte/shared'
import { and, count, desc, eq, getTableColumns, gte, ilike, lte, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { documents } from '../db/schema/index.ts'
import { appendAudit } from './audit.ts'
import type { ServiceContext } from './context.ts'
import { actorOf, nowOf } from './context.ts'
import { assertCustomerExists, customerSnapshot } from './customers.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { deleteDocumentUploads, removeBlobs } from './files.ts'
import { recordIssuedNumber, releaseReservation, reserveManualNumber, reserveNextNumber, usedNumbers } from './numbers.ts'
import { forbidAgent, forbidden, isAgent, requireAdmin } from './permissions.ts'
import { findSiteRow, siteSnapshot } from './sites.ts'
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
    site: row.site ?? null,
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
    issuedAt: row.issuedAt ? iso(row.issuedAt) : null,
    customerId: row.customerId,
    siteId: row.siteId,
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

export function toSummary(row: DocumentRow, changedAfterIssue = false): DocumentSummary {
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
    siteId: stored.siteId,
    site: stored.site,
    subject: stored.subject,
    projectName: stored.projectName,
    totals: stored.totals,
    sourceDocumentId: stored.sourceDocumentId,
    version: stored.version,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    issuedAt: stored.issuedAt,
    changedAfterIssue,
  }
}

/**
 * Issued, and its content or number was changed since it was issued the last time (audit `edit` or `renumber` newer than
 * the last `issue`; entries from before the rename say `export`).
 */
const changedAfterIssueSql = sql<boolean>`("documents"."issued_at" is not null and exists (
  select 1 from "audit_log" e where e.document_id = "documents"."id" and e.action in ('edit', 'renumber') and e.id > coalesce(
    (select max(i.id) from "audit_log" i where i.document_id = "documents"."id" and i.action in ('issue', 'export')), 0)))`
/** Domain document (shared `Document`) from a stored document. */
export function toDomainDocument(stored: StoredDocument): Document {
  const { customerId: _c, siteId: _i, version: _v, createdBy: _b, statusLabel: _s, totals: _t, ...document } = stored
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
    site: document.site,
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
    issuedAt: document.issuedAt ? new Date(document.issuedAt) : null,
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

// ---------- Checks ----------

/** The number of this document was just set/changed/removed: previous number (for the change hints). */
export interface NumberChange {
  previousNumber: string | null
  /** The previous number was issued and stays consumed (`NUMBER_RETIRED` instead of „wird frei“). */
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
  return runChecks(toDomainDocument(stored), {
    company,
    numbers: { pattern, usedNumbers: used, ...(options.numberChange ? { change: options.numberChange } : {}) },
  })
}

/** Document + checks. */
export async function documentResult(db: Db, stored: StoredDocument, options: { numberChange?: NumberChange } = {}): Promise<DocumentResult> {
  return { document: stored, checks: await documentChecks(db, stored, options) }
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

/** Document with its checks. */
export async function getDocumentResult(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<DocumentResult> {
  return documentResult(ctx.db, toStored(await findRow(ctx.db, id)))
}

/** Checks of a document; `issuable` is false if a check with severity `error` blocks issuing. */
export async function getDocumentChecks(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<DocumentChecksResult> {
  const checks = await documentChecks(ctx.db, toStored(await findRow(ctx.db, id)))
  return { checks, issuable: !hasErrors(checks) }
}

/** Titles and texts of groups, positions and alternatives match the ILIKE pattern – never JSON keys or other values. */
export function itemTextMatches(pattern: string): SQL {
  return sql`exists (
    select 1 from jsonb_array_elements(${documents.items}) as item
    where item->>'title' ilike ${pattern} or item->>'text' ilike ${pattern}
      or exists (
        select 1 from jsonb_array_elements(coalesce(item->'alternatives', '[]'::jsonb)) as alternative
        where alternative->>'title' ilike ${pattern} or alternative->>'text' ilike ${pattern}
      )
  )`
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
        itemTextMatches(pattern),
      )!,
    )
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined
  const [rows, [total]] = await Promise.all([
    ctx.db
      .select({ ...getTableColumns(documents), changedAfterIssue: changedAfterIssueSql })
      .from(documents)
      .where(where)
      .orderBy(desc(documents.date), desc(documents.number), desc(documents.createdAt))
      .limit(f.limit)
      .offset(f.offset),
    ctx.db.select({ value: count() }).from(documents).where(where),
  ])
  return {
    items: rows.map(({ changedAfterIssue, ...row }) => toSummary(row, Boolean(changedAfterIssue))),
    total: total?.value ?? 0,
    limit: f.limit,
    offset: f.offset,
  }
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
  options: { customerId: string | null; siteId: string | null; numberMode: NumberMode },
): Promise<{ stored: StoredDocument; numberChange?: NumberChange }> {
  await tx.insert(documents).values({
    id: document.id,
    ...documentRowValues({ ...document, number: null }),
    customerId: options.customerId,
    siteId: options.siteId,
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

interface SiteChoice {
  siteId: string | null
  site: SiteSnapshot | null
}

/**
 * Site of a document. `siteId` links a site of the customer (snapshot from the record unless `site` is given) and must
 * belong to the document's customer; `siteId: null` removes the site (unless a free-text `site` is given); `site`
 * alone changes the snapshot (`null` removes link and snapshot). Without site input the current choice stays. If the
 * customer changed and the linked site belongs to another customer, the link is removed (without `site` also the snapshot).
 */
async function resolveSite(
  tx: Db,
  input: { siteId?: string | null | undefined; site?: SiteSnapshot | null | undefined },
  customerId: string | null,
  current: SiteChoice & { customerChanged: boolean },
): Promise<SiteChoice> {
  if (input.siteId) {
    const row = await findSiteRow(tx, input.siteId)
    if (customerId !== null && row.customerId !== customerId) {
      throw new ServiceError('validation_error', `Der Standort ${row.name} gehört zu einem anderen Kunden.`, {
        details: { siteId: row.id, customerId },
      })
    }
    return { siteId: row.id, site: input.site ?? siteSnapshot(row) }
  }
  if (input.siteId === null) return { siteId: null, site: input.site ?? null }
  if (input.site === null) return { siteId: null, site: null }
  if (current.customerChanged && current.siteId) {
    const row = await findSiteRow(tx, current.siteId).catch(() => null)
    if (!row || row.customerId !== customerId) return { siteId: null, site: input.site ?? null }
  }
  return { siteId: current.siteId, site: input.site ?? current.site }
}

/** Agents create drafts only and never set numbers. */
function assertAgentMayCreate(ctx: ServiceContext, data: { status?: unknown; number?: unknown }): void {
  if (!isAgent(ctx)) return
  if (data.status !== undefined && data.status !== 'DRAFT') throw forbidden('Agents legen nur Entwürfe an (Status DRAFT).')
  if (data.number !== undefined) throw forbidden('Agents dürfen keine Nummern setzen – Nummern vergibt das System.')
}

/**
 * Creates an offer or invoice. Without `number` the number is assigned according to the number range
 * (`assignOn: 'create'` → now, default for offers; `'issue'` → when issued, default for invoices). A manual
 * `number` is reserved (taken by another document → `number_conflict`); `number: null` creates a document
 * without number. Missing fields get the defaults of the old app. The result contains the checks.
 */
export async function createDocument(ctx: ServiceContext, input: DocumentCreateInput): Promise<DocumentResult> {
  const data = parseOrThrow(DocumentCreateInputSchema, input, 'Beleg')
  assertAgentMayCreate(ctx, data)
  return ctx.db.transaction(async (tx) => {
    const now = iso(nowOf(ctx))
    const empty = createEmptyDocument(data.type, { now, ...(data.date ? { date: data.date } : {}) })
    const { number, customerId: givenCustomerId, siteId: givenSiteId, site: givenSite, items, ...fields } = data
    // A site implies its customer.
    const customerId = givenCustomerId === undefined && givenSiteId ? (await findSiteRow(tx, givenSiteId)).customerId : (givenCustomerId ?? null)
    const customer = await resolveCustomer(tx, customerId, data.customer)
    const site = await resolveSite(tx, { siteId: givenSiteId, site: givenSite }, customerId, { siteId: null, site: null, customerChanged: false })
    const document = validateDocument({
      ...empty,
      ...defined(fields),
      ...(customer ? { customer } : {}),
      site: site.site,
      ...(items ? { items: withItemIds(items) } : {}),
      id: randomId(),
      number: null,
      sourceDocumentId: null,
      issuedAt: null,
    })
    const numberMode = await numberModeOf(tx, document.type, number)
    const { stored, numberChange } = await insertDocument(tx, ctx, document, { customerId, siteId: site.siteId, numberMode })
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

/**
 * Agents: only drafts that were never issued may be changed or deleted (`action`: „ändern“ / „löschen“); no number
 * changes; status only DRAFT. Checked on the locked row.
 */
function assertAgentMayChange(ctx: ServiceContext, row: DocumentRow, action: string, data: { number?: unknown; status?: unknown } = {}): void {
  if (!isAgent(ctx)) return
  if (row.status !== 'DRAFT' || row.issuedAt !== null) {
    const label = statusLabel({ type: row.type, status: row.status } as Pick<Offer, 'type' | 'status'>)
    throw forbidden(
      `Der Beleg ist „${label}“${row.issuedAt ? ' und wurde bereits ausgestellt' : ''} – Agents dürfen nur nie ausgestellte Entwürfe ${action}. Bitte in der App ${action}.`,
      { status: row.status, issued: row.issuedAt !== null },
    )
  }
  if (data.number !== undefined) throw forbidden('Agents dürfen Nummern nicht ändern – Nummern vergibt das System.')
  if (data.status !== undefined && data.status !== 'DRAFT') throw forbidden('Agents dürfen den Status nur auf DRAFT (In Arbeit) setzen.')
}

/** Issued invoice: deleting/renumbering needs `confirm: true` (409 with the check otherwise) and an admin. */
function assertIssuedInvoiceChange(ctx: ServiceContext, row: DocumentRow, action: 'delete' | 'renumber', confirm: boolean | undefined): void {
  if (row.type !== 'INVOICE' || row.issuedAt === null) return
  const check = issuedInvoiceChangeCheck(action, row.number)
  if (!confirm) {
    throw new ServiceError('confirmation_required', check.message, {
      checks: [check],
      details: { documentId: row.id, retryWith: { confirm: true } },
    })
  }
  requireAdmin(ctx, action === 'delete' ? 'Ausgestellte Rechnungen löschen' : 'Ausgestellte Rechnungen umnummerieren')
}

/** Fields of a document that are its content (printed or part of it); the status is not. */
const CONTENT_FIELDS = [
  'date',
  'customer',
  'site',
  'subject',
  'projectName',
  'headline',
  'headerText',
  'footerText',
  'vatRate',
  'discountPercent',
  'reverseCharge',
  'servicePeriod',
  'validUntil',
  'items',
] as const

/** JSON with sorted keys (jsonb columns come back with their keys reordered). */
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  )
}

/** Content fields that differ between two versions of a document (both normalized by the same schema). */
function changedContent(before: Document, after: Document): string[] {
  let normalized: Document = before
  try {
    normalized = validateDocument(before)
  } catch {
    // stored before a stricter rule – compare as stored
  }
  const a = normalized as unknown as Record<string, unknown>
  const b = after as unknown as Record<string, unknown>
  return CONTENT_FIELDS.filter((field) => stableJson(a[field] ?? null) !== stableJson(b[field] ?? null))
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
    assertAgentMayChange(ctx, row, 'ändern', data)
    const current = toDomainDocument(toStored(row))
    if (current.type === 'INVOICE' && data.validUntil) {
      throw new ServiceError('validation_error', '„Gültig bis“ gibt es nur bei Angeboten.')
    }
    const numberChanges = data.number !== undefined && data.number !== row.number
    if (numberChanges) assertIssuedInvoiceChange(ctx, row, 'renumber', data.confirm)

    const customerIdChanged = data.customerId !== undefined && data.customerId !== row.customerId
    const customer = await resolveCustomer(
      tx,
      data.customerId,
      data.customer ?? (customerIdChanged ? undefined : current.customer),
    )
    const nextCustomerId = data.customerId === undefined ? row.customerId : data.customerId
    const site = await resolveSite(tx, data, nextCustomerId, { siteId: row.siteId, site: current.site, customerChanged: customerIdChanged })
    const { version: _version, confirm: _confirm, reason, number, customerId: _customerId, siteId: _siteId, site: _site, items, validUntil, ...fields } = data
    const now = iso(nowOf(ctx))
    const document = validateDocument({
      ...current,
      ...defined(fields),
      ...(current.type === 'OFFER' && validUntil !== undefined ? { validUntil } : {}),
      ...(customer ? { customer } : {}),
      site: site.site,
      ...(items ? { items: withItemIds(items) } : {}),
      updatedAt: now,
    })

    // Issued documents: the status is free for everyone, the content only for admins (and logged).
    const contentChanges = [
      ...changedContent(current, document),
      ...(customerIdChanged ? ['customerId'] : []),
      ...(site.siteId !== row.siteId ? ['siteId'] : []),
    ]
    if (row.issuedAt !== null && (contentChanges.length > 0 || numberChanges)) {
      forbidAgent(ctx, 'Ausgestellte Belege ändern')
      if (actorOf(ctx).role !== 'admin') {
        throw forbidden(
          'Der Beleg wurde bereits ausgestellt – nur Administratoren dürfen ihn inhaltlich ändern. Den Status können alle setzen.',
          { issued: true, fields: contentChanges },
        )
      }
    }
    if (row.issuedAt !== null && contentChanges.length > 0) {
      await appendAudit(tx, ctx, {
        action: 'edit',
        documentId: id,
        documentType: document.type,
        number: data.number !== undefined ? data.number : row.number,
        reason: reason ?? null,
        details: { fields: contentChanges },
      })
    }

    let numberChange: NumberChange | undefined
    let nextNumber = row.number
    if (numberChanges && number !== undefined) {
      if (number === null) await releaseReservation(tx, id)
      else await reserveManualNumber(tx, { type: document.type, documentId: id, number })
      const issued = row.issuedAt !== null
      numberChange = { previousNumber: row.number, previousNumberRetired: issued && row.number !== null }
      nextNumber = number
      if (issued) {
        // The old number stays consumed (recorded when issued); the new one is consumed as well.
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
        customerId: nextCustomerId,
        siteId: site.siteId,
        version: row.version + 1,
      })
      .where(and(eq(documents.id, id), eq(documents.version, row.version)))
      .returning()
    if (!updated) throw versionConflict(row, data.version)
    return documentResult(tx, toStored(updated), numberChange ? { numberChange } : {})
  })
}

/**
 * Deletes a document permanently (no trash, no restore) together with its uploaded files. Its number reservation goes
 * with it: a number that was never issued is freed (`NUMBER_FREED`, e.g. „Rechnungsnummer 2027-018 wird frei – Lücke im
 * Nummernkreis“); the number of an issued document stays consumed (`NUMBER_RETIRED`) and its issued PDFs are kept
 * (retention, BAO; not listed anywhere any more). Deleting an **issued invoice** requires `confirm: true` and an admin
 * (409 `confirmation_required` with the check otherwise) and is logged in the audit log with a snapshot of the document.
 * Agents may only delete drafts that were never issued. Invoices created from a deleted offer keep existing (their
 * `sourceDocumentId` becomes `null`). `version` is optional; if given, it must match.
 */
export async function deleteDocument(ctx: ServiceContext, id: string, input: DeleteOptions = {}): Promise<DocumentDeleteResult> {
  const options = parseOrThrow(DeleteOptionsSchema, input, 'Löschen')
  const { result, storageKeys } = await ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    assertVersion(row, options.version)
    assertAgentMayChange(ctx, row, 'löschen')
    assertIssuedInvoiceChange(ctx, row, 'delete', options.confirm)
    const stored = toStored(row)
    const { pattern } = await getNumberRange(tx, stored.type)
    const checks = checkDocumentDeletion(stored, { pattern, usedNumbers: await usedNumbers(tx, stored.type, id) })
    if (row.issuedAt !== null) {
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
    const storageKeys = await deleteDocumentUploads(tx, id)
    await tx.delete(documents).where(eq(documents.id, id))
    return { result: { document: stored, checks }, storageKeys }
  })
  await removeBlobs(ctx, storageKeys)
  return result
}

/**
 * Copy of a document as new draft (date: today unless given); number according to the number range. Service period and
 * „gültig bis“ are not copied: they belong to the original and would be printed outdated.
 */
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
      servicePeriod: null,
      ...(source.type === 'OFFER' ? { validUntil: null } : {}),
      items: renewItemIds(source.items),
      sourceDocumentId: null,
      createdAt: now,
      updatedAt: now,
      issuedAt: null,
    })
    const numberMode = await numberModeOf(tx, document.type, undefined)
    const { stored, numberChange } = await insertDocument(tx, ctx, document, { customerId: row.customerId, siteId: row.siteId, numberMode })
    return documentResult(tx, stored, numberChange ? { numberChange } : {})
  })
}

/**
 * Creates an invoice draft from an offer: for each position with alternatives, `selection` names the chosen
 * alternative (or `null` for the original position). The offer is marked `INVOICED`. Converting again simply creates
 * another invoice (not blocked, no partial-invoice logic). The invoice gets its number according to the number range
 * (default: when issued).
 */
export async function convertOffer(
  ctx: ServiceContext,
  offerId: string,
  input: ConvertInput = {},
): Promise<{ invoice: StoredDocument; offer: StoredDocument; checks: Check[] }> {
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
    const { stored, numberChange } = await insertDocument(tx, ctx, invoice, { customerId: row.customerId, siteId: row.siteId, numberMode })
    let offerRow = row
    if (row.status !== 'INVOICED') {
      const [updatedOffer] = await tx
        .update(documents)
        .set({ status: 'INVOICED', updatedAt: new Date(now), version: row.version + 1 })
        .where(eq(documents.id, offerId))
        .returning()
      offerRow = updatedOffer!
    }
    return {
      invoice: stored,
      offer: toStored(offerRow),
      checks: await documentChecks(tx, stored, numberChange ? { numberChange } : {}),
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
