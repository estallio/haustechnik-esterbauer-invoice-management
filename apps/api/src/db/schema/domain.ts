// Domain tables: customers and their sites, documents (offers/invoices), number reservations, issued (consumed)
// numbers, files (uploads and frozen issued PDFs; content in the file storage), the append-only audit log, number
// ranges, company and app settings.
// Deleting is permanent (no soft delete): a deleted document takes its number reservation and uploads with it – but a
// number that was issued once stays consumed in `issued_numbers` (never reissued, § 11 UStG) and its issued PDFs stay
// in `files` (retention, BAO).
// The document content (items, customer snapshot, service period) is stored as jsonb in the shapes of
// `@hte/shared`; totals are denormalized (cents) for listing/search and recomputed on every write.
import type { Company, CustomerSnapshot, DocumentItem, DocumentType, NumberAssignment, NumberRangeType, ServicePeriod, SiteSnapshot } from '@hte/shared'
import { sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { user } from './auth.ts'

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}

const cents = (name: string) => bigint(name, { mode: 'number' }).notNull().default(0)

export const customers = pgTable(
  'customers',
  {
    id: text('id').primaryKey(),
    /** Customer number (e.g. `K-0412`), assigned from the `CUSTOMER` number range, editable, unique when set. */
    customerNumber: text('customer_number').unique(),
    name: text('name').notNull(),
    /** Multi-line postal address. */
    address: text('address').notNull().default(''),
    /** Business customer (may have a UID); private customers have none. */
    isBusiness: boolean('is_business').notNull().default(false),
    uid: text('uid'),
    email: text('email'),
    phone: text('phone'),
    notes: text('notes').notNull().default(''),
    ...timestamps,
  },
  (t) => [index('customers_name_idx').on(t.name)],
)

/** Sites (Standorte: construction sites/addresses) of a customer; documents keep a snapshot (`documents.site`). */
export const customerSites = pgTable(
  'customer_sites',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Multi-line address. */
    address: text('address').notNull().default(''),
    notes: text('notes').notNull().default(''),
    ...timestamps,
  },
  (t) => [index('customer_sites_customer_id_idx').on(t.customerId)],
)

export const documents = pgTable(
  'documents',
  {
    id: text('id').primaryKey(),
    type: text('type').$type<DocumentType>().notNull(),
    /** Current number (`null` for drafts without number). Uniqueness is enforced via `document_numbers`. */
    number: text('number'),
    status: text('status').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** Customer data as printed on the document (shared `CustomerSnapshot`). */
    customer: jsonb('customer').$type<CustomerSnapshot>().notNull(),
    /** Linked site of the customer (`null` = none or deleted); `site` keeps the snapshot. */
    siteId: text('site_id').references(() => customerSites.id, { onDelete: 'set null' }),
    /** Site as stored on the document (shared `SiteSnapshot`). */
    site: jsonb('site').$type<SiteSnapshot>(),
    subject: text('subject').notNull().default(''),
    /** Internal project designation (search/lists only, not printed). */
    projectName: text('project_name').notNull().default(''),
    headline: text('headline').notNull().default(''),
    headerText: text('header_text').notNull().default(''),
    footerText: text('footer_text').notNull().default(''),
    vatRate: numeric('vat_rate', { precision: 5, scale: 2, mode: 'number' }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
    /** Übergang der Steuerschuld (§ 19 Abs. 1a UStG): VAT 0. */
    reverseCharge: boolean('reverse_charge').notNull().default(false),
    servicePeriod: jsonb('service_period').$type<ServicePeriod>(),
    validUntil: date('valid_until', { mode: 'string' }),
    /** Shared `DocumentItems` (groups, positions, alternatives). */
    items: jsonb('items').$type<DocumentItem[]>().notNull().default([]),
    positionsSumCents: cents('positions_sum_cents'),
    discountCents: cents('discount_cents'),
    netCents: cents('net_cents'),
    vatCents: cents('vat_cents'),
    grossCents: cents('gross_cents'),
    /** Origin, e.g. the offer an invoice was created from (an offer can be invoiced several times). */
    sourceDocumentId: text('source_document_id').references((): AnyPgColumn => documents.id, { onDelete: 'set null' }),
    /** First issue (final PDF frozen in `files`); `null` = not issued yet. */
    issuedAt: timestamp('issued_at', { withTimezone: true }),
    /** Optimistic locking: incremented on every write. */
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    ...timestamps,
  },
  (t) => [
    index('documents_type_date_idx').on(t.type, t.date),
    index('documents_date_idx').on(t.date),
    index('documents_number_idx').on(t.number),
    index('documents_customer_id_idx').on(t.customerId),
    index('documents_site_id_idx').on(t.siteId),
    index('documents_source_document_id_idx').on(t.sourceDocumentId),
    check('documents_type_check', sql`${t.type} in ('OFFER', 'INVOICE')`),
  ],
)

/**
 * Number reservations: a number of a document type belongs to exactly one document. Changing a document's number
 * moves its reservation; deleting the document (permanently) frees the number.
 */
export const documentNumbers = pgTable(
  'document_numbers',
  {
    type: text('type').$type<DocumentType>().notNull(),
    number: text('number').notNull(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.type, t.number] }), uniqueIndex('document_numbers_document_id_idx').on(t.documentId)],
)

/**
 * Issued (consumed) numbers: every number a document had while it was issued (issue, renumbering of an issued
 * document, imported numbered legacy documents). Rows are never deleted – a number in here is never assigned to
 * another document, even after the document was deleted (`document_id` → `null`) or renumbered.
 */
export const issuedNumbers = pgTable(
  'issued_numbers',
  {
    type: text('type').$type<DocumentType>().notNull(),
    number: text('number').notNull(),
    documentId: text('document_id').references(() => documents.id, { onDelete: 'set null' }),
    issuedAt: timestamp('issued_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.type, t.number] }), index('issued_numbers_document_id_idx').on(t.documentId)],
)

export const FILE_KINDS = ['upload', 'issued_pdf'] as const
export type FileKind = (typeof FILE_KINDS)[number]

/**
 * Files of a document or a customer (exactly one of both). The content lives in the file storage (`storage_key`, see
 * `services/storage.ts`); this table holds the metadata. `issued_pdf` = the frozen PDF of an issue: read-only and kept
 * when the document is deleted (retention, BAO) – that's why `document_id` has no foreign key (like the audit log).
 * Uploads of a deleted document/customer are deleted with it.
 */
export const files = pgTable(
  'files',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<FileKind>().notNull().default('upload'),
    documentId: text('document_id'),
    customerId: text('customer_id').references(() => customers.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /** SHA-256 (hex) of the content. */
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull().unique(),
    createdBy: text('created_by'),
    ...timestamps,
  },
  (t) => [
    index('files_document_id_idx').on(t.documentId, t.createdAt),
    index('files_customer_id_idx').on(t.customerId, t.createdAt),
    check('files_owner_check', sql`num_nonnulls(${t.documentId}, ${t.customerId}) = 1`),
    check('files_kind_check', sql`${t.kind} = 'upload' or (${t.kind} = 'issued_pdf' and ${t.documentId} is not null)`),
  ],
)

/** `edit`: content of an issued document changed (admins; details: changed fields). */
export const AUDIT_ACTIONS = ['issue', 'renumber', 'delete', 'import', 'edit'] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

/**
 * Append-only audit log (UPDATE/DELETE/TRUNCATE are rejected by triggers, see migration `0006_audit_append_only`):
 * issues, renumbering and deletion of issued documents, imported issued numbers. No foreign keys, so entries
 * survive the deletion of documents and users. Deletions keep a snapshot of the document (`details.document`).
 */
export const auditLog = pgTable(
  'audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    at: timestamp('at', { withTimezone: true }).defaultNow().notNull(),
    action: text('action').$type<AuditAction>().notNull(),
    documentId: text('document_id'),
    documentType: text('document_type').$type<DocumentType>(),
    number: text('number'),
    previousNumber: text('previous_number'),
    userId: text('user_id'),
    /** `user` (session), `agent` (MCP / API key) or `system` (CLI, internal). */
    actor: text('actor').notNull(),
    reason: text('reason'),
    details: jsonb('details').$type<Record<string, unknown>>(),
  },
  (t) => [index('audit_log_document_id_idx').on(t.documentId), index('audit_log_at_idx').on(t.at)],
)

/** Singleton row (id = 1) with app settings (missing row = defaults). */
export const appSettings = pgTable(
  'app_settings',
  {
    id: integer('id').primaryKey().default(1),
    /** Agents (MCP, API keys) may issue documents (assign numbers, freeze the PDF). Default: false. */
    agentsMayIssue: boolean('agents_may_issue').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check('app_settings_singleton', sql`${t.id} = 1`)],
)

/**
 * Number range per type (`OFFER`, `INVOICE`, `CUSTOMER`); missing rows/values fall back to `DEFAULT_NUMBER_RANGES`
 * from `@hte/shared`.
 */
export const numberRanges = pgTable('number_ranges', {
  type: text('type').$type<NumberRangeType>().primaryKey(),
  pattern: text('pattern').notNull(),
  /** When documents get their number (`create` | `issue`); `null` = default of the type. Unused for customers. */
  assignOn: text('assign_on').$type<NumberAssignment>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/** Singleton row (id = 1) with the company data (shared `CompanySchema`) for PDF header/footer. */
export const companySettings = pgTable(
  'company_settings',
  {
    id: integer('id').primaryKey().default(1),
    data: jsonb('data').$type<Company>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check('company_settings_singleton', sql`${t.id} = 1`)],
)
