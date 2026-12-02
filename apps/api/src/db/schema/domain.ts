// Domain tables: customers, documents (offers/invoices), number reservations, number ranges, company settings.
// The document content (items, customer snapshot, service period) is stored as jsonb in the shapes of
// `@hte/shared`; totals are denormalized (cents) for listing/search and recomputed on every write.
import type { Company, CustomerSnapshot, DocumentItem, DocumentType, ServicePeriod } from '@hte/shared'
import { sql } from 'drizzle-orm'
import {
  bigint,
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
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}

const cents = (name: string) => bigint(name, { mode: 'number' }).notNull().default(0)

export const customers = pgTable(
  'customers',
  {
    id: text('id').primaryKey(),
    /** Displayed customer number (e.g. `K-0412`), unique when set. */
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
    subject: text('subject').notNull().default(''),
    /** Internal project designation (search/lists only, not printed). */
    projectName: text('project_name').notNull().default(''),
    headline: text('headline').notNull().default(''),
    headerText: text('header_text').notNull().default(''),
    footerText: text('footer_text').notNull().default(''),
    vatRate: numeric('vat_rate', { precision: 5, scale: 2, mode: 'number' }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 5, scale: 2, mode: 'number' }).notNull().default(0),
    servicePeriod: jsonb('service_period').$type<ServicePeriod>(),
    validUntil: date('valid_until', { mode: 'string' }),
    /** Shared `DocumentItems` (groups, positions, alternatives). */
    items: jsonb('items').$type<DocumentItem[]>().notNull().default([]),
    positionsSumCents: cents('positions_sum_cents'),
    discountCents: cents('discount_cents'),
    netCents: cents('net_cents'),
    vatCents: cents('vat_cents'),
    grossCents: cents('gross_cents'),
    sourceDocumentId: text('source_document_id'),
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
    index('documents_source_document_id_idx').on(t.sourceDocumentId),
    check('documents_type_check', sql`${t.type} in ('OFFER', 'INVOICE')`),
  ],
)

/**
 * Number reservations: a number of a document type belongs to exactly one document, also after the document
 * was soft-deleted (so the number is never reused). Changing a document's number moves its reservation.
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

/** Number pattern per document type; missing rows fall back to `DEFAULT_NUMBER_RANGES` from `@hte/shared`. */
export const numberRanges = pgTable('number_ranges', {
  type: text('type').$type<DocumentType>().primaryKey(),
  pattern: text('pattern').notNull(),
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
