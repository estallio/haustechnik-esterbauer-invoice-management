// Schemas of the catalog services (suppliers, articles, discount groups, imports). Used by the services, the REST routes
// (OpenAPI) and the MCP tools.
import { AlternativeSchema, IdSchema, IsoDateSchema, IsoDateTimeSchema, PRICING_MODES, PriceSourceSchema, UnitSchema } from '@hte/shared'
import { z } from 'zod'

// ---------- Suppliers ----------

export const SupplierInputSchema = z.object({ name: z.string().trim().min(1, 'Der Name fehlt.'), notes: z.string().optional() })
export type SupplierInput = z.input<typeof SupplierInputSchema>

/** Download adapters of the automatic fetch (`services/supplierSources.ts`). */
export const SUPPLIER_SOURCES = ['holter', 'impex', 'hargassner', 'weinmann-schanz'] as const
export const SupplierSourceSchema = z.enum(SUPPLIER_SOURCES)

export const SupplierUpdateInputSchema = SupplierInputSchema.partial().extend({
  /** Download adapter; `null` = files only by hand. */
  source: SupplierSourceSchema.nullable().optional(),
  /** Fetch daily (needs a source). */
  autoFetch: z.boolean().optional(),
  /** Sender addresses or domains for the Datanorm mailbox, comma-separated (e.g. `impex.at`). */
  mailSenders: z.string().trim().max(500).optional(),
})
export type SupplierUpdateInput = z.input<typeof SupplierUpdateInputSchema>

export const CatalogImportStatsSchema = z.object({
  articles: z.int(),
  deleted: z.int(),
  texts: z.int(),
  promos: z.int(),
  groups: z.int(),
  /** Discount groups, list prices and net prices from R/P records (missing in older log entries). */
  discountGroups: z.int().default(0),
  listPrices: z.int().default(0),
  netPrices: z.int().default(0),
  /** Removed because a new complete list no longer has them (or `L` records). */
  discountGroupsRemoved: z.int().default(0),
  netPricesRemoved: z.int().default(0),
  errors: z.int(),
})

export const CatalogImportSchema = z
  .object({
    id: IdSchema,
    supplierId: IdSchema,
    fileName: z.string(),
    mode: z.enum(['full', 'changes']).nullable(),
    status: z.enum(['running', 'done', 'failed']),
    catalogDate: IsoDateSchema.nullable(),
    info: z.string(),
    stats: CatalogImportStatsSchema.nullable(),
    errors: z.array(z.string()),
    startedAt: IsoDateTimeSchema,
    finishedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'CatalogImport' })
export type CatalogImport = z.infer<typeof CatalogImportSchema>

export const CatalogImportListSchema = z.object({ items: z.array(CatalogImportSchema) }).meta({ id: 'CatalogImportList' })

export const SupplierFetchRunSchema = z
  .object({
    id: IdSchema,
    supplierId: IdSchema,
    source: z.string(),
    trigger: z.enum(['schedule', 'manual', 'mail']),
    status: z.enum(['running', 'done', 'failed']),
    /** „nichts Neues“, „2 Dateien eingelesen“ or the reason it failed. */
    message: z.string(),
    files: z.array(z.object({ name: z.string(), importId: z.string().nullable(), note: z.string().optional() })),
    startedAt: IsoDateTimeSchema,
    finishedAt: IsoDateTimeSchema.nullable(),
  })
  .meta({ id: 'SupplierFetchRun' })
export type SupplierFetchRun = z.infer<typeof SupplierFetchRunSchema>

/** One kind of data of a supplier: when it was imported, which state („Stand“) it has, how many rows. */
export const DataMarkSchema = z
  .object({
    importId: IdSchema.nullable(),
    fileName: z.string().nullable(),
    /** When the data came into the app (end of the import, or the last manual change). */
    importedAt: IsoDateTimeSchema,
    /** State of the file („Stand“ / „Preise per“) from its header, if it has one. */
    catalogDate: z.string().nullable(),
    count: z.int(),
  })
  .meta({ id: 'SupplierDataMark' })

export const SupplierDataStatusSchema = z
  .object({
    /** Last full article file (Artikelstamm). */
    catalog: DataMarkSchema.nullable(),
    /** Last change file with articles, if newer than the full file. */
    changes: DataMarkSchema.nullable(),
    /** Last discount groups (Rabattdatei or entered by hand). */
    discounts: DataMarkSchema.nullable(),
    /** Last personal net price list. */
    netPrices: DataMarkSchema.nullable(),
    netPriceCount: z.int(),
  })
  .meta({ id: 'SupplierDataStatus' })
export type SupplierDataStatus = z.infer<typeof SupplierDataStatusSchema>

export const SupplierSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    notes: z.string(),
    /** Active (not deleted) articles. */
    articleCount: z.int(),
    discountGroupCount: z.int(),
    lastImport: CatalogImportSchema.nullable(),
    /** What data the app has and from when (Artikelstamm, Änderungen, Rabatte, Nettopreise). */
    dataStatus: SupplierDataStatusSchema,
    /** A portal login is stored (Einstellungen → Lieferanten). */
    hasAccount: z.boolean(),
    /** Download adapter of the automatic fetch, `null` = by hand only. */
    source: z.string().nullable(),
    autoFetch: z.boolean(),
    /** Sender addresses or domains of its mails (Datanorm mailbox). */
    mailSenders: z.string(),
    /** Latest fetch (daily or by hand). */
    lastFetch: SupplierFetchRunSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Supplier' })
export type Supplier = z.infer<typeof SupplierSchema>

export const SupplierListSchema = z.object({ items: z.array(SupplierSchema) }).meta({ id: 'SupplierList' })

// ---------- Discount groups (the installer's conditions) ----------

export const DiscountGroupSchema = z.object({
  discountGroup: z.string().trim().min(1, 'Die Rabattgruppe fehlt.'),
  /** Discount off the list price in percent (0–100, max. 2 decimals). */
  percent: z.number().min(0).max(100).multipleOf(0.01),
  label: z.string().default(''),
})
export type DiscountGroup = z.infer<typeof DiscountGroupSchema>

export const DiscountGroupListSchema = z.object({ items: z.array(DiscountGroupSchema) }).meta({ id: 'DiscountGroupList' })

export const DiscountGroupsInputSchema = z
  .object({
    /** Groups to set (insert or update). */
    groups: z.array(DiscountGroupSchema).optional(),
    /**
     * Alternatively as text, one group per line: `Rabattgruppe;Prozent;Bezeichnung` (also tab- or comma-separated,
     * decimal comma allowed), e.g. pasted from Excel. A header line is skipped.
     */
    text: z.string().optional(),
    /** `true`: remove all groups that are not in this input. */
    replace: z.boolean().default(false),
  })
  .refine((v) => v.groups !== undefined || v.text !== undefined, { message: '`groups` oder `text` angeben.' })
export type DiscountGroupsInput = z.input<typeof DiscountGroupsInputSchema>

// ---------- Articles ----------

export const PromoSchema = z.object({
  label: z.string(),
  /** Promotion price in cents per unit. */
  priceCents: z.int(),
  priceKind: z.enum(['list', 'net']),
  validFrom: IsoDateSchema.nullable(),
  validTo: IsoDateSchema.nullable(),
  /** Valid today. */
  active: z.boolean(),
})

export const ArticleSchema = z
  .object({
    supplierId: IdSchema,
    supplierName: z.string(),
    articleNo: z.string(),
    shortText1: z.string(),
    shortText2: z.string(),
    /** Additional article text (Datanorm D records). */
    extraText: z.string(),
    /** Long text (Datanorm T records); only filled by `get_article`. */
    longText: z.string().nullable(),
    /**
     * Unit the prices are for, as in the catalog (`Stk`, `lfm`, …) and as unit of the app. When the price of one piece
     * cannot be given in whole cents, the article is offered per price unit: `100 Stk`, `UNIT`, `unitQuantity` 100.
     */
    catalogUnit: z.string().describe('Einheit, für die alle Preise gelten, z. B. `Stk` oder `100 Stk`; Mengen zählen in dieser Einheit'),
    unit: UnitSchema,
    unitQuantity: z.int().describe('Stück (bzw. Meter …) je Einheit: 1, oder 10/100/1000, wenn die Preise je 10/100/1000 gelten'),
    /** Catalog price in cents for one unit (list or net price, see `priceKind`); 0 = unknown. */
    catalogPriceCents: z.int(),
    priceKind: z.enum(['list', 'net']),
    /** List price per unit (null when the catalog only has net prices or no price). */
    listPriceCents: z.int().nullable(),
    /** The installer's discount for the discount group (null: not configured). */
    discountPercent: z.number().nullable(),
    /** The installer's personal net price per unit (price file of the supplier); wins over the discount group. */
    netPriceCents: z.int().nullable(),
    /** Purchase price per unit (net price, or list price minus discount); null if the discount group is missing. */
    purchasePriceCents: z.int().nullable(),
    discountGroup: z.string(),
    mainGroup: z.string(),
    productGroup: z.string(),
    /** Name of the product group (`datanorm.wrg`), if known. */
    groupName: z.string().nullable(),
    ean: z.string().nullable(),
    promo: PromoSchema.nullable(),
    /** Date of the catalog data (Datanorm header of the import that last changed the article). */
    priceDate: IsoDateSchema.nullable(),
    deleted: z.boolean(),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Article' })
export type Article = z.infer<typeof ArticleSchema>

export const ArticleSearchFilterSchema = z.object({
  /** Words in article number, short texts, matchcode or EAN (every word must match). */
  q: z.string().trim().min(2, 'Mindestens 2 Zeichen suchen.'),
  supplierId: IdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
})
export type ArticleSearchFilter = z.input<typeof ArticleSearchFilterSchema>

export const ArticleSearchResultSchema = z
  .object({
    items: z.array(ArticleSchema),
    /** More hits exist after `offset + limit`. */
    hasMore: z.boolean(),
    limit: z.int(),
    offset: z.int(),
  })
  .meta({ id: 'ArticleSearchResult' })
export type ArticleSearchResult = z.infer<typeof ArticleSearchResultSchema>

export const ArticleRefSchema = z.object({ supplierId: IdSchema, articleNo: z.string().min(1) })
export type ArticleRef = z.infer<typeof ArticleRefSchema>

export const PriceComparisonSchema = z
  .object({
    /** EAN used for matching (null: the article has none – only the article itself is listed). */
    ean: z.string().nullable(),
    /** Same article at all suppliers, cheapest purchase price first (unknown purchase prices last). */
    offers: z.array(ArticleSchema),
    /** Index of the cheapest offer with a known purchase price, or null. */
    cheapestIndex: z.int().nullable(),
  })
  .meta({ id: 'PriceComparison' })
export type PriceComparison = z.infer<typeof PriceComparisonSchema>

// ---------- Import ----------

export const CatalogImportModeSchema = z
  .enum(['auto', 'full', 'changes'])
  .default('auto')
  .describe(
    '`full`: kompletter Artikelstamm (fehlende Artikel werden als gelöscht markiert), `changes`: Änderungsdatei, `auto`: aus Dateikopf/Dateiname erkennen',
  )

// ---------- Article → position ----------

export const PricingSchema = z
  .object({
    mode: z
      .enum(PRICING_MODES)
      .describe(
        '`list` Listenpreis · `hiddenDiscount` Liste − percent % (Kunde sieht nur den Preis) · `visibleDiscount` Liste mit ' +
          'Positionsrabatt percent % (gedruckt) · `markup` Einkaufspreis + percent % · `custom` eigener Preis unitPriceCents',
      ),
    percent: z.number().min(0).max(1000).multipleOf(0.01).optional(),
    unitPriceCents: z.int().optional(),
  })
  .default({ mode: 'list' })

export const ArticlePositionInputSchema = ArticleRefSchema.extend({
  quantity: z
    .number()
    .positive()
    .max(1_000_000)
    .default(1)
    .describe('Menge in der Einheit des Artikels (`catalogUnit`): bei „100 Stk“ sind 200 Stück die Menge 2'),
  pricing: PricingSchema,
})
export type ArticlePositionInput = z.input<typeof ArticlePositionInputSchema>

export const ArticlePositionSchema = z
  .object({
    position: z.object({
      type: z.literal('POSITION'),
      title: z.string(),
      text: z.string(),
      quantity: z.number(),
      unit: UnitSchema,
      unitPriceCents: z.int(),
      discountPercent: z.number(),
      priceSource: PriceSourceSchema,
      alternatives: z.array(AlternativeSchema),
    }),
    /** Margin per unit after the position discount (null: purchase price unknown). */
    margin: z
      .object({
        netUnitPriceCents: z.int(),
        purchasePriceCents: z.int(),
        marginCents: z.int(),
        marginPercent: z.number().nullable(),
        belowListPercent: z.number().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'ArticlePosition' })
export type ArticlePosition = z.infer<typeof ArticlePositionSchema>

// ---------- Portal login (access data, admins only) ----------

export const SupplierAccountSchema = z
  .object({
    supplierId: IdSchema,
    loginUrl: z.string(),
    username: z.string(),
    /** Always true when an account exists – the password itself never leaves the server. */
    hasPassword: z.boolean(),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'SupplierAccount' })
export type SupplierAccount = z.infer<typeof SupplierAccountSchema>

export const SupplierAccountInputSchema = z
  .object({
    loginUrl: z
      .string()
      .trim()
      .max(500)
      .refine((v) => v === '' || /^https?:\/\//i.test(v), 'Die Adresse muss mit http:// oder https:// beginnen.')
      .optional(),
    username: z.string().trim().min(1, 'Der Benutzername fehlt.').max(200),
    /** Leave out to keep the stored password. */
    password: z.string().min(1, 'Das Passwort fehlt.').max(500).optional(),
  })
  .meta({ id: 'SupplierAccountInput' })
export type SupplierAccountInput = z.infer<typeof SupplierAccountInputSchema>

// ---------- Automatic fetch ----------


export const SupplierSourceInfoSchema = z
  .object({ id: z.string(), label: z.string(), description: z.string(), needsLogin: z.boolean(), canTestLogin: z.boolean() })
  .meta({ id: 'SupplierSourceInfo' })
export type SupplierSourceInfo = z.infer<typeof SupplierSourceInfoSchema>

export const LoginTestInputSchema = z
  .object({
    loginUrl: z.string().trim().max(500).optional(),
    username: z.string().trim().max(200).optional(),
    /** Leave out to test with the stored password. */
    password: z.string().max(500).optional(),
  })
  .meta({ id: 'LoginTestInput' })
export type LoginTestInput = z.infer<typeof LoginTestInputSchema>

export const LoginTestResultSchema = z
  .object({
    result: z.enum(['ok', 'failed', 'unsupported']),
    /** German, for the person: what happened. */
    message: z.string(),
  })
  .meta({ id: 'LoginTestResult' })
export type LoginTestResult = z.infer<typeof LoginTestResultSchema>

// ---------- Datanorm mailbox ----------

export const MailboxSettingsSchema = z
  .object({
    host: z.string(),
    port: z.int(),
    secure: z.boolean(),
    username: z.string(),
    folder: z.string(),
    /** Addresses or domains that forward supplier mails; only for them the original sender counts. */
    forwarders: z.string(),
    enabled: z.boolean(),
    hasPassword: z.boolean(),
    lastCheckAt: IsoDateTimeSchema.nullable(),
    lastCheckStatus: z.enum(['done', 'failed']).nullable(),
    lastCheckMessage: z.string(),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'MailboxSettings' })
export type MailboxSettings = z.infer<typeof MailboxSettingsSchema>

export const MailboxSettingsInputSchema = z
  .object({
    host: z.string().trim().min(1, 'Der Server fehlt.').max(200),
    port: z.int().min(1).max(65535).optional(),
    /** TLS from the start (993); `false` = STARTTLS (143). */
    secure: z.boolean().optional(),
    username: z.string().trim().min(1, 'Der Benutzername fehlt.').max(200),
    /** Leave out to keep the stored password (not possible with another host, port or username). */
    password: z.string().min(1).max(500).optional(),
    folder: z.string().trim().max(200).optional(),
    /** Addresses or domains, comma-separated (e.g. `chef@firma.at`); leave out to keep them. */
    forwarders: z.string().trim().max(500).optional(),
    /** Check regularly. */
    enabled: z.boolean().optional(),
  })
  .meta({ id: 'MailboxSettingsInput' })
export type MailboxSettingsInput = z.infer<typeof MailboxSettingsInputSchema>

export const MailboxTestInputSchema = z
  .object({
    host: z.string().trim().max(200).optional(),
    port: z.int().min(1).max(65535).optional(),
    secure: z.boolean().optional(),
    username: z.string().trim().max(200).optional(),
    password: z.string().max(500).optional(),
    folder: z.string().trim().max(200).optional(),
  })
  .meta({ id: 'MailboxTestInput' })

export const MailboxMessageSchema = z
  .object({
    id: IdSchema,
    sender: z.string(),
    subject: z.string(),
    receivedAt: IsoDateTimeSchema.nullable(),
    supplierId: z.string().nullable(),
    supplierName: z.string().nullable(),
    action: z.enum(['imported', 'fetch', 'ignored', 'unrecognized', 'failed']),
    note: z.string(),
    files: z.array(z.object({ name: z.string(), importId: z.string().nullable(), status: z.string() })),
    processedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'MailboxMessage' })
export type MailboxMessage = z.infer<typeof MailboxMessageSchema>
