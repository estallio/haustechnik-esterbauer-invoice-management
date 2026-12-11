// Schemas of the catalog services (suppliers, articles, discount groups, imports). Used by the services, the REST routes
// (OpenAPI) and the MCP tools.
import {
  AlternativeSchema,
  IdSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  PRICING_MODES,
  PriceSourceSchema,
  UnitSchema,
} from '@hte/shared';
import { z } from 'zod';

// ---------- Suppliers ----------

export const SupplierInputSchema = z.object({
  name: z.string().trim().min(1, 'Der Name fehlt.'),
  notes: z.string().optional(),
});
export type SupplierInput = z.input<typeof SupplierInputSchema>;

export const SupplierUpdateInputSchema = SupplierInputSchema.partial();
export type SupplierUpdateInput = z.input<typeof SupplierUpdateInputSchema>;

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
  errors: z.int(),
});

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
  .meta({ id: 'CatalogImport' });
export type CatalogImport = z.infer<typeof CatalogImportSchema>;

export const CatalogImportListSchema = z
  .object({ items: z.array(CatalogImportSchema) })
  .meta({ id: 'CatalogImportList' });

export const SupplierSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    notes: z.string(),
    /** Active (not deleted) articles. */
    articleCount: z.int(),
    discountGroupCount: z.int(),
    lastImport: CatalogImportSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'Supplier' });
export type Supplier = z.infer<typeof SupplierSchema>;

export const SupplierListSchema = z
  .object({ items: z.array(SupplierSchema) })
  .meta({ id: 'SupplierList' });

// ---------- Discount groups (the installer's conditions) ----------

export const DiscountGroupSchema = z.object({
  discountGroup: z.string().trim().min(1, 'Die Rabattgruppe fehlt.'),
  /** Discount off the list price in percent (0–100, max. 2 decimals). */
  percent: z.number().min(0).max(100).multipleOf(0.01),
  label: z.string().default(''),
});
export type DiscountGroup = z.infer<typeof DiscountGroupSchema>;

export const DiscountGroupListSchema = z
  .object({ items: z.array(DiscountGroupSchema) })
  .meta({ id: 'DiscountGroupList' });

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
  .refine((v) => v.groups !== undefined || v.text !== undefined, {
    message: '`groups` oder `text` angeben.',
  });
export type DiscountGroupsInput = z.input<typeof DiscountGroupsInputSchema>;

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
});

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
    /** Unit as in the catalog (`Stk`, `lfm`, …) and as unit of the app. */
    catalogUnit: z.string(),
    unit: UnitSchema,
    /** Catalog price in cents for one unit (list or net price, see `priceKind`). */
    catalogPriceCents: z.int(),
    priceKind: z.enum(['list', 'net']),
    /** List price per unit (null when the catalog only has net prices). */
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
  .meta({ id: 'Article' });
export type Article = z.infer<typeof ArticleSchema>;

export const ArticleSearchFilterSchema = z.object({
  /** Words in article number, short texts, matchcode or EAN (every word must match). */
  q: z.string().trim().min(2, 'Mindestens 2 Zeichen suchen.'),
  supplierId: IdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ArticleSearchFilter = z.input<typeof ArticleSearchFilterSchema>;

export const ArticleSearchResultSchema = z
  .object({
    items: z.array(ArticleSchema),
    /** More hits exist after `offset + limit`. */
    hasMore: z.boolean(),
    limit: z.int(),
    offset: z.int(),
  })
  .meta({ id: 'ArticleSearchResult' });
export type ArticleSearchResult = z.infer<typeof ArticleSearchResultSchema>;

export const ArticleRefSchema = z.object({
  supplierId: IdSchema,
  articleNo: z.string().min(1),
});
export type ArticleRef = z.infer<typeof ArticleRefSchema>;

export const PriceComparisonSchema = z
  .object({
    /** EAN used for matching (null: the article has none – only the article itself is listed). */
    ean: z.string().nullable(),
    /** Same article at all suppliers, cheapest purchase price first (unknown purchase prices last). */
    offers: z.array(ArticleSchema),
    /** Index of the cheapest offer with a known purchase price, or null. */
    cheapestIndex: z.int().nullable(),
  })
  .meta({ id: 'PriceComparison' });
export type PriceComparison = z.infer<typeof PriceComparisonSchema>;

// ---------- Import ----------

export const CatalogImportModeSchema = z
  .enum(['auto', 'full', 'changes'])
  .default('auto')
  .describe(
    '`full`: kompletter Artikelstamm (fehlende Artikel werden als gelöscht markiert), `changes`: Änderungsdatei, `auto`: aus Dateikopf/Dateiname erkennen',
  );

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
  .default({ mode: 'list' });

export const ArticlePositionInputSchema = ArticleRefSchema.extend({
  quantity: z.number().positive().max(1_000_000).default(1),
  pricing: PricingSchema,
});
export type ArticlePositionInput = z.input<typeof ArticlePositionInputSchema>;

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
  .meta({ id: 'ArticlePosition' });
export type ArticlePosition = z.infer<typeof ArticlePositionSchema>;
