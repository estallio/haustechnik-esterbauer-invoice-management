// Supplier catalogs (docs/lieferanten-integration.md): wholesalers, their Datanorm articles, long texts, product
// groups, the installer's discount groups (conditions) and the import log.
// Articles are keyed by (supplier, article number). Imports upsert; deletions (Datanorm `L`, or articles missing from a
// full import) only set `deleted_at`, so the history stays readable. Offer/invoice positions keep their own price
// snapshot and never reference these rows by foreign key.
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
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

export type PriceKind = 'list' | 'net'

export interface CatalogPromo {
  label: string
  priceKind: PriceKind
  priceCents: number
  validFrom: string | null
  validTo: string | null
}

export interface CatalogImportStats {
  articles: number
  deleted: number
  texts: number
  promos: number
  groups: number
  /** Discount groups from R records (`datanorm.rab`). Optional: older log entries lack it. */
  discountGroups?: number
  /** Prices from P records: new list prices and personal net prices. */
  listPrices?: number
  netPrices?: number
  /** Discount groups and net prices that were removed (a new complete list replaces the old one, or `L` records). */
  discountGroupsRemoved?: number
  netPricesRemoved?: number
  /** Lines that could not be read. */
  errors: number
}

/** Wholesalers (IMPEX, Holter, …). */
export const suppliers = pgTable('suppliers', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  notes: text('notes').notNull().default(''),
  /** Download adapter for the automatic fetch (`services/supplierSources.ts`), e.g. `holter`; null = by hand only. */
  source: text('source'),
  /** Fetch new files daily (only with a source). */
  autoFetch: boolean('auto_fetch').notNull().default(false),
  /** Sender addresses or domains of the Datanorm mailbox (comma-separated, e.g. `impex.at`). */
  mailSenders: text('mail_senders').notNull().default(''),
  ...timestamps,
})

/** Catalog articles (one row per supplier and article number). */
export const catalogArticles = pgTable(
  'catalog_articles',
  {
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    articleNo: text('article_no').notNull(),
    shortText1: text('short_text1').notNull().default(''),
    shortText2: text('short_text2').notNull().default(''),
    /** Additional article text (Datanorm D records). */
    extraText: text('extra_text').notNull().default(''),
    /** Key into `catalog_texts` (Datanorm T records, shared by several articles). */
    longTextKey: text('long_text_key').notNull().default(''),
    /** Unit as in the file (`Stk`, `lfm`, …). */
    unit: text('unit').notNull().default(''),
    /** Price in cents for `price_unit` units. */
    priceCents: bigint('price_cents', { mode: 'number' }).notNull().default(0),
    priceUnit: integer('price_unit').notNull().default(1),
    /** `list` (before the installer's discount) or `net`. */
    priceKind: text('price_kind').$type<PriceKind>().notNull().default('list'),
    discountGroup: text('discount_group').notNull().default(''),
    mainGroup: text('main_group').notNull().default(''),
    productGroup: text('product_group').notNull().default(''),
    matchcode: text('matchcode').notNull().default(''),
    ean: text('ean'),
    promo: jsonb('promo').$type<CatalogPromo>(),
    /** Lower-case text for the search (article number, texts, matchcode, EAN). */
    searchText: text('search_text')
      .notNull()
      .generatedAlwaysAs(
        sql`lower(article_no || ' ' || short_text1 || ' ' || short_text2 || ' ' || matchcode || ' ' || coalesce(ean, ''))`,
      ),
    importId: text('import_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.supplierId, t.articleNo] }),
    index('catalog_articles_ean_idx').on(t.ean),
    index('catalog_articles_import_idx').on(t.supplierId, t.importId),
    // Trigram index on search_text: created in the migration only where pg_trgm is available.
  ],
)

/** Long texts (Datanorm T records) per supplier and key. */
export const catalogTexts = pgTable(
  'catalog_texts',
  {
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    textKey: text('text_key').notNull(),
    text: text('text').notNull(),
  },
  (t) => [primaryKey({ columns: [t.supplierId, t.textKey] })],
)

/** Product group names (`datanorm.wrg`). `group` is empty for a main group. */
export const catalogGroups = pgTable(
  'catalog_groups',
  {
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    mainGroup: text('main_group').notNull(),
    group: text('group').notNull().default(''),
    name: text('name').notNull(),
  },
  (t) => [primaryKey({ columns: [t.supplierId, t.mainGroup, t.group] })],
)

/** The installer's conditions: discount in percent per supplier discount group (Rabattgruppe). */
export const supplierDiscountGroups = pgTable(
  'supplier_discount_groups',
  {
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    discountGroup: text('discount_group').notNull(),
    percent: numeric('percent', { precision: 5, scale: 2, mode: 'number' }).notNull(),
    label: text('label').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.supplierId, t.discountGroup] })],
)

/**
 * The installer's personal net prices per article (Datanorm price files, e.g. IMPEX `Datpreis.001`). Kept apart from
 * the articles so a new full catalog does not wipe them; they win over the discount group when computing the purchase
 * price. Price in cents for the article's price unit.
 */
export const catalogNetPrices = pgTable(
  'catalog_net_prices',
  {
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    articleNo: text('article_no').notNull(),
    priceCents: bigint('price_cents', { mode: 'number' }).notNull(),
    importId: text('import_id'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.supplierId, t.articleNo] })],
)

/**
 * Login of the installer at a supplier's portal (download of Datanorm files, later live search). The password is stored
 * encrypted (`services/secrets.ts`, AES-256-GCM) and never returned by the API.
 */
export const supplierAccounts = pgTable('supplier_accounts', {
  supplierId: text('supplier_id')
    .primaryKey()
    .references(() => suppliers.id, { onDelete: 'cascade' }),
  /** Portal address where the login happens. */
  loginUrl: text('login_url').notNull().default(''),
  username: text('username').notNull(),
  passwordEncrypted: text('password_encrypted').notNull(),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  ...timestamps,
})

/** One automatic (daily or manual) fetch of a supplier's source. */
export const supplierFetchRuns = pgTable(
  'supplier_fetch_runs',
  {
    id: text('id').primaryKey(),
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    source: text('source').notNull(),
    trigger: text('trigger', { enum: ['schedule', 'manual', 'mail'] }).notNull(),
    status: text('status', { enum: ['running', 'done', 'failed'] }).notNull().default('running'),
    /** Short German result, e.g. „2 Dateien eingelesen“ or „nichts Neues“. */
    message: text('message').notNull().default(''),
    /** Files that were imported in this run. */
    files: jsonb('files').$type<{ name: string; importId: string | null; note?: string }[]>().notNull().default([]),
    /** Cut off by a restart (status `failed`): the daily fetch tries again the same day. */
    interrupted: boolean('interrupted').notNull().default(false),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('supplier_fetch_runs_supplier_idx').on(t.supplierId, t.startedAt),
    // One running fetch per supplier.
    uniqueIndex('supplier_fetch_runs_running_idx')
      .on(t.supplierId)
      .where(sql`${t.status} = 'running'`),
  ],
)

/** Files a fetch already took (by address and version) – each version is imported once. */
export const supplierFetchedFiles = pgTable(
  'supplier_fetched_files',
  {
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    fileKey: text('file_key').notNull(),
    /** ETag / Last-Modified + size of the server, or the SHA-256 when it sends neither. */
    version: text('version').notNull(),
    sha256: text('sha256'),
    importId: text('import_id'),
    /** Why it was not imported (e.g. contained in the full file of the same run). */
    note: text('note'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.supplierId, t.fileKey, t.version] })],
)

/**
 * The Datanorm mailbox (IMAP, one row `default`): mails of the suppliers are forwarded there; the server reads them,
 * imports attachments and starts fetches on notices. The password is encrypted like the portal logins.
 */
export const datanormMailbox = pgTable('datanorm_mailbox', {
  id: text('id').primaryKey(),
  host: text('host').notNull(),
  port: integer('port').notNull().default(993),
  /** TLS from the start (port 993); otherwise STARTTLS. */
  secure: boolean('secure').notNull().default(true),
  username: text('username').notNull(),
  passwordEncrypted: text('password_encrypted').notNull(),
  folder: text('folder').notNull().default('INBOX'),
  /** Addresses or domains that forward supplier mails (comma-separated): only then the original sender counts. */
  forwarders: text('forwarders').notNull().default(''),
  /** Check regularly (otherwise only by hand). */
  enabled: boolean('enabled').notNull().default(false),
  lastCheckAt: timestamp('last_check_at', { withTimezone: true }),
  lastCheckStatus: text('last_check_status', { enum: ['done', 'failed'] }),
  lastCheckMessage: text('last_check_message').notNull().default(''),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  ...timestamps,
})

/** Mails of the Datanorm mailbox that were looked at (by Message-ID): what was done with them. No mail bodies. */
export const mailboxMessages = pgTable(
  'mailbox_messages',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id').notNull().unique(),
    /** Sender that decided the supplier (address only). */
    sender: text('sender').notNull().default(''),
    subject: text('subject').notNull().default(''),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    supplierId: text('supplier_id').references(() => suppliers.id, { onDelete: 'set null' }),
    action: text('action', { enum: ['imported', 'fetch', 'ignored', 'unrecognized', 'failed'] }).notNull(),
    note: text('note').notNull().default(''),
    files: jsonb('files').$type<{ name: string; importId: string | null; status: string }[]>().notNull().default([]),
    /** No supplier found for the sender: looked at again after the senders or forwarders change. */
    senderUnknown: boolean('sender_unknown').notNull().default(false),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull(),
  },
  (t) => [index('mailbox_messages_processed_idx').on(t.processedAt)],
)

/** Import log: one row per imported file. */
export const catalogImports = pgTable(
  'catalog_imports',
  {
    id: text('id').primaryKey(),
    supplierId: text('supplier_id')
      .notNull()
      .references(() => suppliers.id, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    /** `full` (complete catalog: missing articles are marked deleted) or `changes`. */
    mode: text('mode').$type<'full' | 'changes'>(),
    status: text('status').$type<'running' | 'done' | 'failed'>().notNull().default('running'),
    /** Date of the data from the Datanorm header. */
    catalogDate: date('catalog_date', { mode: 'string' }),
    info: text('info').notNull().default(''),
    stats: jsonb('stats').$type<CatalogImportStats>(),
    /** First error messages (unreadable lines or the reason of a failed import). */
    errors: jsonb('errors').$type<string[]>().notNull().default([]),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  },
  (t) => [
    index('catalog_imports_supplier_idx').on(t.supplierId, t.startedAt),
    // One running import per supplier.
    uniqueIndex('catalog_imports_running_idx')
      .on(t.supplierId)
      .where(sql`${t.status} = 'running'`),
  ],
)
