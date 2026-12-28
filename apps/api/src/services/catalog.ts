// Supplier catalogs: wholesalers, Datanorm import, article search, price comparison and the installer's discount groups
// (plan: docs/lieferanten-integration.md). Reading is open to everyone incl. agents; changing suppliers, conditions and
// importing catalogs is done by people.
import {
  DatanormReader,
  PricingError,
  catalogPosition,
  catalogPrices,
  compareExactCents,
  createDatanormDecoder,
  datanormUnit,
  detectDatanormEncoding,
  formatDate,
  isoDateInTimeZone,
  joinTextLines,
  offeredUnit,
  positionMargin,
  promoActive,
  randomId,
} from '@hte/shared'
import type {
  CatalogPrices,
  DatanormAction,
  DatanormArticle,
  DatanormDiscountRecord,
  DatanormEncoding,
  DatanormGroupRecord,
  DatanormHeader,
  DatanormLongText,
  DatanormPriceItem,
} from '@hte/shared'
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { Unzip, UnzipInflate } from 'fflate'
import { setImmediate as nextTurn } from 'node:timers/promises'
import {
  catalogArticles,
  catalogGroups,
  catalogImports,
  catalogNetPrices,
  catalogTexts,
  mailboxMessages,
  supplierAccounts,
  supplierDiscountGroups,
  supplierFetchRuns,
  suppliers,
} from '../db/schema/index.ts'
import type { CatalogImportStats, CatalogPromo } from '../db/schema/index.ts'
import {
  ArticlePositionInputSchema,
  ArticleRefSchema,
  ArticleSearchFilterSchema,
  CatalogImportModeSchema,
  DiscountGroupSchema,
  DiscountGroupsInputSchema,
  SupplierInputSchema,
  SupplierUpdateInputSchema,
} from './catalogSchemas.ts'
import type {
  Article,
  ArticlePosition,
  ArticlePositionInput,
  ArticleRef,
  ArticleSearchFilter,
  ArticleSearchResult,
  CatalogImport,
  DiscountGroup,
  DiscountGroupsInput,
  PriceComparison,
  Supplier,
  SupplierDataStatus,
  SupplierInput,
  SupplierUpdateInput,
} from './catalogSchemas.ts'
import type { ServiceContext, Tx } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, isUniqueViolation, notFound, parseOrThrow } from './errors.ts'
import { forbidAgent, requireAdmin } from './permissions.ts'
import { containsPattern, searchWords } from './search.ts'
import { storable } from './text.ts'

// ---------- Suppliers ----------

type ImportRow = typeof catalogImports.$inferSelect

function toImport(row: ImportRow): CatalogImport {
  return {
    id: row.id,
    supplierId: row.supplierId,
    fileName: row.fileName,
    mode: row.mode ?? null,
    status: row.status,
    catalogDate: row.catalogDate,
    info: row.info,
    stats: row.stats
      ? { discountGroups: 0, listPrices: 0, netPrices: 0, discountGroupsRemoved: 0, netPricesRemoved: 0, ...row.stats }
      : null,
    errors: row.errors,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  }
}

async function supplierRow(db: Tx, id: string) {
  const [row] = await db.select().from(suppliers).where(eq(suppliers.id, id))
  if (!row) throw notFound('Lieferant nicht gefunden.')
  return row
}

async function toSupplier(db: Tx, row: typeof suppliers.$inferSelect): Promise<Supplier> {
  const [[articles], [groups], [netPrices], [account], imports, [lastFetch]] = await Promise.all([
    db
      .select({ n: count() })
      .from(catalogArticles)
      .where(and(eq(catalogArticles.supplierId, row.id), isNull(catalogArticles.deletedAt))),
    db
      .select({
        n: count(),
        updatedAt: sql<Date | null>`max(${supplierDiscountGroups.updatedAt})`.mapWith(supplierDiscountGroups.updatedAt),
      })
      .from(supplierDiscountGroups)
      .where(eq(supplierDiscountGroups.supplierId, row.id)),
    db.select({ n: count() }).from(catalogNetPrices).where(eq(catalogNetPrices.supplierId, row.id)),
    db.select({ id: supplierAccounts.supplierId }).from(supplierAccounts).where(eq(supplierAccounts.supplierId, row.id)),
    db
      .select()
      .from(catalogImports)
      .where(eq(catalogImports.supplierId, row.id))
      .orderBy(desc(catalogImports.startedAt))
      .limit(STATUS_IMPORTS),
    db
      .select()
      .from(supplierFetchRuns)
      .where(eq(supplierFetchRuns.supplierId, row.id))
      .orderBy(desc(supplierFetchRuns.startedAt))
      .limit(1),
  ])
  return {
    id: row.id,
    name: row.name,
    notes: row.notes,
    articleCount: articles?.n ?? 0,
    discountGroupCount: groups?.n ?? 0,
    lastImport: imports[0] ? toImport(imports[0]) : null,
    dataStatus: dataStatus(imports, { count: groups?.n ?? 0, updatedAt: groups?.updatedAt ?? null }, netPrices?.n ?? 0),
    hasAccount: account !== undefined,
    source: row.source,
    autoFetch: row.autoFetch,
    mailSenders: row.mailSenders,
    lastFetch: lastFetch
      ? {
          id: lastFetch.id,
          supplierId: lastFetch.supplierId,
          source: lastFetch.source,
          trigger: lastFetch.trigger,
          status: lastFetch.status,
          message: lastFetch.message,
          files: lastFetch.files,
          startedAt: lastFetch.startedAt.toISOString(),
          finishedAt: lastFetch.finishedAt?.toISOString() ?? null,
        }
      : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** Imports looked at for the data status (newest first) – enough for years of monthly files. */
const STATUS_IMPORTS = 200

/**
 * What data a supplier has and from when: the newest successful import per kind (Artikelstamm, Änderungen,
 * Rabatte, Nettopreise). Discount groups edited by hand after the last discount file count as their own state.
 */
function dataStatus(
  imports: ImportRow[],
  discountGroups: { count: number; updatedAt: Date | null },
  netPriceCount: number,
): SupplierDataStatus {
  const done = imports.filter((i) => i.status === 'done' && i.stats && i.finishedAt)
  const mark = (row: ImportRow | undefined, count: (s: CatalogImportStats) => number | undefined) =>
    row
      ? {
          importId: row.id,
          fileName: row.fileName,
          importedAt: row.finishedAt!.toISOString(),
          catalogDate: row.catalogDate,
          count: count(row.stats!) ?? 0,
        }
      : null
  const catalogRow = done.find((i) => i.mode === 'full' && i.stats!.articles > 0)
  const changesRow = done.find((i) => i.mode === 'changes' && i.stats!.articles + i.stats!.deleted > 0)
  const discountRow = done.find((i) => (i.stats!.discountGroups ?? 0) > 0)
  const netPriceRow = done.find((i) => (i.stats!.netPrices ?? 0) > 0)
  let discounts: SupplierDataStatus['discounts'] = mark(discountRow, (s) => s.discountGroups)
  const editedAt = discountGroups.updatedAt
  if (discountGroups.count > 0 && editedAt && (!discountRow || editedAt > discountRow.finishedAt!)) {
    discounts = { importId: null, fileName: null, importedAt: editedAt.toISOString(), catalogDate: null, count: discountGroups.count }
  }
  return {
    catalog: mark(catalogRow, (s) => s.articles),
    changes:
      changesRow && (!catalogRow || changesRow.startedAt > catalogRow.startedAt) ? mark(changesRow, (s) => s.articles + s.deleted) : null,
    discounts: discountGroups.count > 0 ? discounts : null,
    netPrices: netPriceCount > 0 ? mark(netPriceRow, (s) => s.netPrices) : null,
    netPriceCount,
  }
}

function duplicateName(name: string | undefined, error: unknown): never {
  if (isUniqueViolation(error)) throw new ServiceError('conflict', `Einen Lieferanten „${name ?? ''}“ gibt es bereits.`)
  throw error
}

export async function listSuppliers(ctx: ServiceContext): Promise<{ items: Supplier[] }> {
  const rows = await ctx.db.select().from(suppliers).orderBy(asc(suppliers.name))
  return { items: await Promise.all(rows.map((row) => toSupplier(ctx.db, row))) }
}

export async function getSupplier(ctx: ServiceContext, id: string): Promise<Supplier> {
  return toSupplier(ctx.db, await supplierRow(ctx.db, id))
}

export async function createSupplier(ctx: ServiceContext, input: SupplierInput): Promise<Supplier> {
  forbidAgent(ctx, 'Lieferanten anlegen')
  const data = parseOrThrow(SupplierInputSchema, input, 'Lieferant')
  const [row] = await ctx.db
    .insert(suppliers)
    .values({ id: randomId(), name: data.name, notes: data.notes ?? '' })
    .returning()
    .catch((error: unknown) => duplicateName(data.name, error))
  return toSupplier(ctx.db, row!)
}

export async function updateSupplier(ctx: ServiceContext, id: string, input: SupplierUpdateInput): Promise<Supplier> {
  forbidAgent(ctx, 'Lieferanten ändern')
  const data = parseOrThrow(SupplierUpdateInputSchema, input, 'Lieferant')
  const current = await supplierRow(ctx.db, id)
  if (data.source !== undefined || data.autoFetch !== undefined) requireAdmin(ctx, 'Automatischen Abruf einstellen')
  const source = data.source !== undefined ? data.source : current.source
  if (data.autoFetch && !source) throw new ServiceError('validation_error', 'Für den täglichen Abruf zuerst eine Quelle wählen.')
  const autoFetch = source ? (data.autoFetch ?? current.autoFetch) : false
  const [row] = await ctx.db
    .update(suppliers)
    .set({ ...data, source, autoFetch, updatedAt: nowOf(ctx) })
    .where(eq(suppliers.id, id))
    .returning()
    .catch((error: unknown) => duplicateName(data.name, error))
  if (data.mailSenders !== undefined && data.mailSenders !== current.mailSenders) await recheckUnknownSenders(ctx)
  return toSupplier(ctx.db, row!)
}

/** After the known senders changed: the next mailbox check looks at the mails without a known sender again. */
export async function recheckUnknownSenders(ctx: ServiceContext): Promise<void> {
  await ctx.db.delete(mailboxMessages).where(eq(mailboxMessages.senderUnknown, true))
}

/** Deletes the supplier with its whole catalog, conditions and import log. */
export async function deleteSupplier(ctx: ServiceContext, id: string): Promise<Supplier> {
  forbidAgent(ctx, 'Lieferanten löschen')
  const supplier = await getSupplier(ctx, id)
  if (supplier.lastImport?.status === 'running') {
    throw new ServiceError('conflict', 'Für diesen Lieferanten läuft gerade ein Import.')
  }
  await ctx.db.delete(suppliers).where(eq(suppliers.id, id))
  return supplier
}

// ---------- Discount groups ----------

export async function listDiscountGroups(ctx: ServiceContext, supplierId: string): Promise<{ items: DiscountGroup[] }> {
  await supplierRow(ctx.db, supplierId)
  const rows = await ctx.db
    .select()
    .from(supplierDiscountGroups)
    .where(eq(supplierDiscountGroups.supplierId, supplierId))
    .orderBy(asc(supplierDiscountGroups.discountGroup))
  return { items: rows.map((r) => ({ discountGroup: r.discountGroup, percent: r.percent, label: r.label })) }
}

/**
 * Parses discount groups from text: one group per line, `Rabattgruppe;Prozent;Bezeichnung` (`;`, tab, or spaces
 * between group and percent), decimal comma allowed, `%` optional. A header line (no number) at the top is skipped.
 */
export function parseDiscountGroupsText(text: string): DiscountGroup[] {
  const groups: DiscountGroup[] = []
  const issues: string[] = []
  const lines = text.split(/\r?\n/)
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (!line) return
    const fields = line.includes(';') ? line.split(';') : line.includes('\t') ? line.split('\t') : line.split(/\s+/)
    const [group = '', percentRaw = '', ...rest] = fields.map((f) => f.trim())
    const percent = Number(percentRaw.replace('%', '').replace(',', '.').trim())
    if (!group || percentRaw === '' || !Number.isFinite(percent)) {
      if (groups.length === 0 && issues.length === 0) return // header line
      issues.push(`Zeile ${index + 1}: „${line}“ – erwartet „Rabattgruppe;Prozent“`)
      return
    }
    const parsed = DiscountGroupSchema.safeParse({ discountGroup: group, percent, label: rest.join(' ').trim() })
    if (!parsed.success) issues.push(`Zeile ${index + 1}: Rabatt ${percentRaw} ist ungültig (0–100 %, höchstens 2 Nachkommastellen)`)
    else groups.push(parsed.data)
  })
  if (issues.length) {
    throw new ServiceError('validation_error', `Rabattgruppen: ${issues.length} Zeile(n) nicht lesbar. ${issues.slice(0, 5).join('; ')}`)
  }
  return groups
}

/** Sets the installer's discount per discount group (insert/update; with `replace`, other groups are removed). */
export async function setDiscountGroups(ctx: ServiceContext, supplierId: string, input: DiscountGroupsInput) {
  forbidAgent(ctx, 'Rabattgruppen ändern')
  const data = parseOrThrow(DiscountGroupsInputSchema, input, 'Rabattgruppen')
  await supplierRow(ctx.db, supplierId)
  const byGroup = new Map<string, DiscountGroup>()
  for (const g of [...(data.groups ?? []), ...(data.text !== undefined ? parseDiscountGroupsText(data.text) : [])]) {
    byGroup.set(g.discountGroup, g)
  }
  const groups = [...byGroup.values()]
  const now = nowOf(ctx)
  await ctx.db.transaction(async (tx) => {
    if (data.replace) {
      const keep = groups.map((g) => g.discountGroup)
      await tx
        .delete(supplierDiscountGroups)
        .where(
          and(
            eq(supplierDiscountGroups.supplierId, supplierId),
            keep.length ? sql`${supplierDiscountGroups.discountGroup} not in ${keep}` : undefined,
          ),
        )
    }
    for (let i = 0; i < groups.length; i += 1000) {
      await tx
        .insert(supplierDiscountGroups)
        .values(groups.slice(i, i + 1000).map((g) => ({ supplierId, ...g, updatedAt: now })))
        .onConflictDoUpdate({
          target: [supplierDiscountGroups.supplierId, supplierDiscountGroups.discountGroup],
          set: { percent: sql`excluded.percent`, label: sql`excluded.label`, updatedAt: now },
        })
    }
  })
  return listDiscountGroups(ctx, supplierId)
}

// ---------- Articles ----------

const articleColumns = {
  article: catalogArticles,
  supplierName: suppliers.name,
  discountPercent: supplierDiscountGroups.percent,
  netPriceCents: catalogNetPrices.priceCents,
  groupName: catalogGroups.name,
  priceDate: catalogImports.catalogDate,
}

type ArticleRow = {
  article: typeof catalogArticles.$inferSelect
  supplierName: string
  discountPercent: number | null
  netPriceCents: number | null
  groupName: string | null
  priceDate: string | null
}

function articleQuery(db: Tx) {
  return db
    .select(articleColumns)
    .from(catalogArticles)
    .innerJoin(suppliers, eq(suppliers.id, catalogArticles.supplierId))
    .leftJoin(
      supplierDiscountGroups,
      and(
        eq(supplierDiscountGroups.supplierId, catalogArticles.supplierId),
        eq(supplierDiscountGroups.discountGroup, catalogArticles.discountGroup),
      ),
    )
    .leftJoin(
      catalogNetPrices,
      and(eq(catalogNetPrices.supplierId, catalogArticles.supplierId), eq(catalogNetPrices.articleNo, catalogArticles.articleNo)),
    )
    .leftJoin(
      catalogGroups,
      and(
        eq(catalogGroups.supplierId, catalogArticles.supplierId),
        eq(catalogGroups.mainGroup, catalogArticles.mainGroup),
        eq(catalogGroups.group, catalogArticles.productGroup),
      ),
    )
    .leftJoin(catalogImports, eq(catalogImports.id, catalogArticles.importId))
}

/** Personal net price (price file) wins over the discount group; a catalog net price needs no discount. */
function pricesOf({ article: a, netPriceCents, discountPercent }: ArticleRow): CatalogPrices {
  return catalogPrices({
    priceCents: a.priceCents,
    priceUnit: a.priceUnit,
    priceKind: a.priceKind,
    netPriceCents,
    discountPercent,
    promoPriceCents: a.promo?.priceCents ?? null,
  })
}

function toArticle(row: ArticleRow, today: string, longText: string | null = null): Article {
  const a = row.article
  const prices = pricesOf(row)
  const { unitQuantity, catalogPriceCents } = prices
  const promo: CatalogPromo | null = a.promo ?? null
  return {
    supplierId: a.supplierId,
    supplierName: row.supplierName,
    articleNo: a.articleNo,
    shortText1: a.shortText1,
    shortText2: a.shortText2,
    extraText: a.extraText,
    longText,
    catalogUnit: offeredUnit(a.unit, unitQuantity),
    unit: unitQuantity > 1 ? 'UNIT' : datanormUnit(a.unit),
    unitQuantity,
    catalogPriceCents,
    priceKind: a.priceKind,
    listPriceCents: a.priceKind === 'list' && catalogPriceCents ? catalogPriceCents : null,
    discountPercent: row.discountPercent ?? null,
    netPriceCents: prices.netPriceCents,
    purchasePriceCents: prices.purchasePriceCents,
    discountGroup: a.discountGroup,
    mainGroup: a.mainGroup,
    productGroup: a.productGroup,
    groupName: row.groupName ?? null,
    ean: a.ean,
    promo: promo
      ? {
          label: promo.label,
          priceKind: promo.priceKind,
          priceCents: prices.promoPriceCents ?? 0,
          validFrom: promo.validFrom,
          validTo: promo.validTo,
          active: promoActive(promo, today),
        }
      : null,
    priceDate: row.priceDate ?? null,
    deleted: a.deletedAt !== null,
    updatedAt: a.updatedAt.toISOString(),
  }
}

const todayOf = (ctx: ServiceContext) => isoDateInTimeZone(nowOf(ctx))

/**
 * Searches the catalogs: every word must appear in article number, short texts, matchcode or EAN. Exact article
 * number/EAN hits come first, then alphabetically. Deleted articles are not listed.
 */
export async function searchArticles(ctx: ServiceContext, filter: ArticleSearchFilter): Promise<ArticleSearchResult> {
  const f = parseOrThrow(ArticleSearchFilterSchema, filter, 'Artikelsuche')
  const words = searchWords(f.q.toLowerCase())
  const conditions: (SQL | undefined)[] = [
    isNull(catalogArticles.deletedAt),
    f.supplierId ? eq(catalogArticles.supplierId, f.supplierId) : undefined,
    ...words.map((word) => sql`${catalogArticles.searchText} like ${containsPattern(word)}`),
  ]
  const exact = sql`(${catalogArticles.articleNo} = ${f.q} or ${catalogArticles.ean} = ${f.q})`
  const rows = await articleQuery(ctx.db)
    .where(and(...conditions))
    .orderBy(desc(exact), asc(catalogArticles.shortText1), asc(catalogArticles.articleNo))
    .limit(f.limit + 1)
    .offset(f.offset)
  const today = todayOf(ctx)
  return {
    items: rows.slice(0, f.limit).map((row) => toArticle(row, today)),
    hasMore: rows.length > f.limit,
    limit: f.limit,
    offset: f.offset,
  }
}

/** Loads one article with its long text (also deleted ones – the response says so). */
export async function getArticle(ctx: ServiceContext, ref: ArticleRef): Promise<Article> {
  return (await loadArticle(ctx, ref)).article
}

async function loadArticle(ctx: ServiceContext, ref: ArticleRef): Promise<{ article: Article; prices: CatalogPrices }> {
  const r = parseOrThrow(ArticleRefSchema, ref, 'Artikel')
  const [row] = await articleQuery(ctx.db).where(
    and(eq(catalogArticles.supplierId, r.supplierId), eq(catalogArticles.articleNo, r.articleNo)),
  )
  if (!row) throw notFound(`Artikel ${r.articleNo} nicht gefunden.`)
  let longText: string | null = null
  if (row.article.longTextKey) {
    const [text] = await ctx.db
      .select({ text: catalogTexts.text })
      .from(catalogTexts)
      .where(and(eq(catalogTexts.supplierId, r.supplierId), eq(catalogTexts.textKey, row.article.longTextKey)))
    longText = text?.text ?? null
  }
  return { article: toArticle(row, todayOf(ctx), longText), prices: pricesOf(row) }
}

/**
 * The same article at all suppliers (matched by EAN), cheapest purchase price first – compared exactly per single unit,
 * also when one supplier prices per piece and another per 100. Articles without EAN are not matched (no guessing): then
 * only the article itself is returned.
 */
export async function comparePrices(ctx: ServiceContext, ref: ArticleRef): Promise<PriceComparison> {
  const own = await loadArticle(ctx, ref)
  const { article } = own
  const today = todayOf(ctx)
  const offers = article.ean
    ? (await articleQuery(ctx.db).where(and(eq(catalogArticles.ean, article.ean), isNull(catalogArticles.deletedAt)))).map((row) => ({
        article: toArticle(row, today),
        prices: pricesOf(row),
      }))
    : [own]
  if (!offers.some((o) => o.article.supplierId === article.supplierId && o.article.articleNo === article.articleNo)) offers.push(own)
  /** Known prices first, cheapest first. */
  const byPrice = (key: 'exactPurchasePrice' | 'exactCatalogPrice') => (a: CatalogPrices, b: CatalogPrices) =>
    a[key] && b[key] ? compareExactCents(a[key], b[key]) : Number(b[key] !== null) - Number(a[key] !== null)
  const byPurchase = byPrice('exactPurchasePrice')
  const byCatalog = byPrice('exactCatalogPrice')
  offers.sort(
    (a, b) =>
      byPurchase(a.prices, b.prices) ||
      (a.prices.exactPurchasePrice ? 0 : byCatalog(a.prices, b.prices)) ||
      a.article.supplierName.localeCompare(b.article.supplierName, 'de'),
  )
  const cheapest = offers.findIndex((o) => o.prices.exactPurchasePrice !== null)
  return { ean: article.ean, offers: offers.map((o) => o.article), cheapestIndex: cheapest === -1 ? null : cheapest }
}

/**
 * A ready position for an offer/invoice from a catalog article, priced by `pricing` (list price, hidden or visible
 * discount, markup on the purchase price, own price), with the price source (internal, never printed) and the margin.
 */
export async function articlePosition(ctx: ServiceContext, input: ArticlePositionInput): Promise<ArticlePosition> {
  const data = parseOrThrow(ArticlePositionInputSchema, input, 'Position aus Artikel')
  const article = await getArticle(ctx, data)
  try {
    const priced = catalogPosition(article, {
      pricing: data.pricing,
      quantity: data.quantity,
      date: article.priceDate ?? article.updatedAt.slice(0, 10),
    })
    return { position: { type: 'POSITION', ...priced, alternatives: [] }, margin: positionMargin(priced) }
  } catch (error) {
    if (error instanceof PricingError) throw new ServiceError('validation_error', error.message)
    throw error
  }
}

// ---------- Import ----------

/** Imports that run in this process (id → promise), for status and tests. */
const runningImports = new Map<string, Promise<CatalogImport>>()

/** A running import older than this is considered aborted (e.g. server restart). */
const STALE_IMPORT_MS = 2 * 60 * 60 * 1000

export type CatalogSource = Uint8Array | Blob | AsyncIterable<Uint8Array>

export interface CatalogImportInput {
  supplierId: string
  fileName: string
  /** ZIP (with Datanorm files and `datanorm.wrg`) or a single Datanorm file. */
  data: CatalogSource
  mode?: 'auto' | 'full' | 'changes'
  /**
   * For the automatic fetch: a change file older than the articles already imported is not taken over – the import
   * rejects with `OutdatedCatalogError` and leaves no log entry.
   */
  skipOutdated?: boolean
  /** Most bytes a ZIP may unpack to (default 1 GB). */
  maxInflatedBytes?: number
}

export class OutdatedCatalogError extends Error {
  constructor(
    readonly date: string,
    readonly newest: string,
  ) {
    super(`Stand ${formatDate(date)} ist älter als der Katalog (${formatDate(newest)})`)
  }
}

/** Newest state („Stand“) of the articles and list prices of a supplier; condition files (discounts, net prices) do not count. */
async function newestCatalogDate(db: Tx, supplierId: string): Promise<string | null> {
  const rows = await db
    .select({ date: catalogImports.catalogDate, stats: catalogImports.stats })
    .from(catalogImports)
    .where(and(eq(catalogImports.supplierId, supplierId), eq(catalogImports.status, 'done'), isNotNull(catalogImports.catalogDate)))
  const dates = rows.filter(({ stats: s }) => s && s.articles + s.deleted + s.promos + (s.listPrices ?? 0) > 0).map((r) => r.date!)
  return dates.length ? dates.reduce((a, b) => (a > b ? a : b)) : null
}

/** At server start: imports still marked as running were cut off. */
export async function failInterruptedImports(ctx: ServiceContext): Promise<void> {
  await ctx.db
    .update(catalogImports)
    .set({ status: 'failed', finishedAt: nowOf(ctx), errors: ['Abgebrochen (Server neu gestartet).'] })
    .where(eq(catalogImports.status, 'running'))
}

const importRunning = () => new ServiceError('conflict', 'Für diesen Lieferanten läuft bereits ein Import.')

export async function listCatalogImports(ctx: ServiceContext, supplierId?: string): Promise<{ items: CatalogImport[] }> {
  const rows = await ctx.db
    .select()
    .from(catalogImports)
    .where(supplierId ? eq(catalogImports.supplierId, supplierId) : undefined)
    .orderBy(desc(catalogImports.startedAt))
    .limit(50)
  return { items: rows.map(toImport) }
}

export async function getCatalogImport(ctx: ServiceContext, id: string): Promise<CatalogImport> {
  const [row] = await ctx.db.select().from(catalogImports).where(eq(catalogImports.id, id))
  if (!row) throw notFound('Import nicht gefunden.')
  return toImport(row)
}

/** Waits for an import of this process to finish (returns the current state if it is not running here). */
export async function waitForCatalogImport(ctx: ServiceContext, id: string): Promise<CatalogImport> {
  return (await runningImports.get(id)) ?? getCatalogImport(ctx, id)
}

/**
 * Starts a catalog import and returns its log entry right away (`status: running`); the import continues in the
 * background (`waitForCatalogImport`, `getCatalogImport`). With `wait: true` it returns the finished entry.
 * One import per supplier at a time.
 */
export async function startCatalogImport(ctx: ServiceContext, input: CatalogImportInput, options: { wait?: boolean } = {}) {
  forbidAgent(ctx, 'Kataloge importieren')
  const mode = parseOrThrow(CatalogImportModeSchema, input.mode, 'Importart')
  await supplierRow(ctx.db, input.supplierId)
  const now = nowOf(ctx)
  // Imports that were cut off (restart) count as failed.
  await ctx.db
    .update(catalogImports)
    .set({ status: 'failed', finishedAt: now, errors: ['Abgebrochen (Server neu gestartet?).'] })
    .where(and(eq(catalogImports.status, 'running'), lt(catalogImports.startedAt, new Date(now.getTime() - STALE_IMPORT_MS))))
  const running = await ctx.db
    .select({ id: catalogImports.id })
    .from(catalogImports)
    .where(and(eq(catalogImports.supplierId, input.supplierId), eq(catalogImports.status, 'running')))
  if (running.length) throw importRunning()

  // Two at the same moment both get here: the unique index lets only one in.
  const [row] = await ctx.db
    .insert(catalogImports)
    .values({ id: randomId(), supplierId: input.supplierId, fileName: storable(input.fileName), startedAt: now, createdBy: ctx.userId })
    .returning()
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? importRunning() : error
    })
  const id = row!.id
  const job = runImport(ctx, id, input, mode).finally(() => runningImports.delete(id))
  runningImports.set(id, job)
  if (options.wait) return job
  job.catch(() => {}) // the outcome is stored in the log entry
  return toImport(row!)
}

async function runImport(ctx: ServiceContext, id: string, input: CatalogImportInput, requested: 'auto' | 'full' | 'changes') {
  const importer = new CatalogImporter(input.supplierId, id, nowOf(ctx), input.maxInflatedBytes)
  try {
    await ctx.db.transaction(async (tx) => {
      importer.activeBefore = await activeArticleCount(tx, input.supplierId)
      await importer.read(tx, input.data)
      const mode = requested !== 'auto' ? requested : importer.detectMode(input.fileName)
      importer.mode = mode
      const date = importer.header?.date
      if (input.skipOutdated && mode === 'changes' && date) {
        const newest = await newestCatalogDate(tx, input.supplierId)
        if (newest && date < newest) throw new OutdatedCatalogError(date, newest)
      }
      if (mode === 'full') await importer.markMissingDeleted(tx)
    })
    const [row] = await ctx.db
      .update(catalogImports)
      .set({
        status: 'done',
        mode: importer.mode,
        catalogDate: importer.header?.date ?? null,
        info: importer.header?.info ?? '',
        stats: importer.stats,
        errors: importer.errors,
        finishedAt: nowOf(ctx),
      })
      .where(eq(catalogImports.id, id))
      .returning()
    return toImport(row!)
  } catch (error) {
    if (error instanceof OutdatedCatalogError) {
      await ctx.db.delete(catalogImports).where(eq(catalogImports.id, id))
      throw error
    }
    const message = storable(error instanceof Error ? error.message : String(error))
    const [row] = await ctx.db
      .update(catalogImports)
      .set({ status: 'failed', errors: [`Import fehlgeschlagen: ${message}`, ...importer.errors].slice(0, 100), finishedAt: nowOf(ctx) })
      .where(eq(catalogImports.id, id))
      .returning()
    return toImport(row!)
  }
}

async function activeArticleCount(db: Tx, supplierId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(catalogArticles)
    .where(and(eq(catalogArticles.supplierId, supplierId), isNull(catalogArticles.deletedAt)))
  return row?.n ?? 0
}

/** Input in slices of at most 4 KB: even a ZIP bomb (factor ≈ 1000) inflates a slice to 4 MB at most. */
const SLICE = 4 * 1024
/** Most bytes a ZIP may unpack to (the largest real catalog has 165 MB). */
const MAX_INFLATED_BYTES = 1024 ** 3

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

async function* chunksOf(source: CatalogSource): AsyncIterable<Uint8Array> {
  const chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array> =
    source instanceof Uint8Array ? [source] : source instanceof Blob ? (source.stream() as unknown as AsyncIterable<Uint8Array>) : source
  // The first slice has at least 4 bytes (ZIP signature), also when a download starts with a tiny chunk.
  let head: Uint8Array | null = new Uint8Array(0)
  for await (const chunk of chunks) {
    const bytes: Uint8Array = head?.length ? concat(head, chunk) : chunk
    if (head && bytes.length < 4) {
      head = bytes
      continue
    }
    head = null
    for (let i = 0; i < bytes.length; i += SLICE) yield bytes.subarray(i, i + SLICE)
  }
  if (head?.length) yield head
}

const BATCH = 1000

/** Bytes from the first non-ASCII byte on that decide the encoding. */
const ENCODING_SAMPLE = 64 * 1024

/** One file (or ZIP entry): decoder (encoding detected from the first non-ASCII byte on) + Datanorm reader. */
class CatalogFile {
  private encoding: DatanormEncoding | null = null
  /** From the first non-ASCII byte on, until there is enough to detect the encoding. */
  private sample: Uint8Array | null = null
  private decoder = createDatanormDecoder('cp850')
  readonly reader: DatanormReader

  constructor(
    readonly name: string,
    importer: CatalogImporter,
  ) {
    this.reader = new DatanormReader({
      header: (h) => importer.onHeader(h),
      article: (a) => importer.pendingArticles.push(a),
      longText: (t) => importer.pendingTexts.push(t),
      group: (g) => importer.pendingGroups.push(g),
      promo: (p) => importer.pendingPromos.push(p),
      discount: (d) => importer.pendingDiscounts.push(d),
      price: (p) => importer.pendingPrices.push(p),
    })
  }

  push(bytes: Uint8Array) {
    if (this.encoding !== null) return this.decode(bytes)
    if (this.sample === null) {
      const first = bytes.findIndex((b) => b >= 0x80)
      if (first === -1) return this.decode(bytes)
      if (first > 0) this.decode(bytes.subarray(0, first))
      this.sample = bytes.slice(first)
    } else {
      this.sample = concat(this.sample, bytes)
    }
    if (this.sample.length >= ENCODING_SAMPLE) this.detect()
  }

  end() {
    this.detect()
    this.decode()
    this.reader.end()
  }

  private detect() {
    if (!this.sample) return
    const sample = this.sample
    this.sample = null
    this.encoding = detectDatanormEncoding(sample.subarray(0, ENCODING_SAMPLE))
    this.decoder = createDatanormDecoder(this.encoding)
    this.decode(sample)
  }

  private decode(bytes?: Uint8Array) {
    this.reader.push(this.decoder.decode(bytes).replaceAll('\u0000', ''))
  }
}

class CatalogImporter {
  pendingArticles: DatanormArticle[] = []
  pendingTexts: DatanormLongText[] = []
  pendingGroups: DatanormGroupRecord[] = []
  pendingPromos: { articleNo: string; promo: CatalogPromo | null }[] = []
  pendingDiscounts: DatanormDiscountRecord[] = []
  pendingPrices: (DatanormPriceItem & { action: DatanormAction })[] = []
  header: DatanormHeader | null = null
  stats: CatalogImportStats = {
    articles: 0,
    deleted: 0,
    texts: 0,
    promos: 0,
    groups: 0,
    discountGroups: 0,
    listPrices: 0,
    netPrices: 0,
    discountGroupsRemoved: 0,
    netPricesRemoved: 0,
    errors: 0,
  }
  /** Discount groups and net prices that came with this file (for replacing the old ones on a full import). */
  private sawDiscounts = false
  private sawNetPrices = false
  errors: string[] = []
  mode: 'full' | 'changes' | null = null
  activeBefore = 0
  private sawChanges = false
  private files: CatalogFile[] = []
  private inflated = 0

  constructor(
    readonly supplierId: string,
    readonly importId: string,
    readonly now: Date,
    private readonly maxInflatedBytes = MAX_INFLATED_BYTES,
  ) {}

  onHeader(header: DatanormHeader) {
    // The article file's header wins over the product group file's.
    if (!this.header || /artikel/i.test(header.info)) this.header = header
    if (header.version && header.version !== '04') {
      throw new ServiceError('validation_error', `Datanorm-Version ${header.version} wird noch nicht unterstützt (nur Datanorm 4).`)
    }
  }

  async read(tx: Tx, source: CatalogSource) {
    let zip: Unzip | null = null
    let plain: CatalogFile | null = null
    let zipError: Error | null = null
    const failOnZipError = () => {
      if (zipError)
        throw zipError instanceof ServiceError
          ? zipError
          : new ServiceError('validation_error', `ZIP-Datei nicht lesbar: ${zipError.message}`)
    }
    let first = true
    for await (const chunk of chunksOf(source)) {
      if (first) {
        first = false
        if (chunk[0] === 0x50 && chunk[1] === 0x4b && chunk[2] === 0x03 && chunk[3] === 0x04) {
          zip = new Unzip((entry) => {
            if (entry.name.endsWith('/')) return
            const file = new CatalogFile(storable(entry.name), this)
            this.files.push(file)
            entry.ondata = (error, data, final) => {
              if (zipError) return
              if (error) {
                zipError = error
                return
              }
              this.inflated += data.length
              if (this.inflated > this.maxInflatedBytes) {
                const mb = Math.round(this.maxInflatedBytes / 1024 ** 2)
                zipError = new ServiceError('validation_error', `Die ZIP-Datei ist entpackt zu groß (über ${mb} MB).`)
                return
              }
              file.push(data)
              if (final) file.end()
            }
            entry.start()
          })
          zip.register(UnzipInflate)
        } else {
          plain = new CatalogFile('', this)
          this.files.push(plain)
        }
      }
      if (zip) zip.push(chunk)
      else plain!.push(chunk)
      failOnZipError()
      await this.flush(tx, false)
      // Reading a large file must not block the other requests of the server.
      await nextTurn()
    }
    if (first) throw new ServiceError('validation_error', 'Die Datei ist leer.')
    if (zip) zip.push(new Uint8Array(0), true)
    else plain!.end()
    failOnZipError()
    await this.flush(tx, true)
    for (const file of this.files) {
      this.stats.errors += file.reader.errorCount
      for (const message of file.reader.errors) {
        if (this.errors.length < 100) this.errors.push(file.name ? `${file.name}: ${message}` : message)
      }
    }
    const s = this.stats
    if (
      s.articles + s.deleted + s.groups + s.texts + s.promos + (s.discountGroups ?? 0) + (s.listPrices ?? 0) + (s.netPrices ?? 0) === 0 &&
      !this.sawDiscounts &&
      !this.sawNetPrices
    ) {
      throw new ServiceError('validation_error', 'Keine Datanorm-Daten gefunden (erwartet: Datanorm 4, ZIP oder einzelne Datei).')
    }
  }

  detectMode(fileName: string): 'full' | 'changes' {
    const text = `${this.header?.info ?? ''} ${fileName}`
    return this.sawChanges || /(ä|ae)nderung|update|delta/i.test(text) ? 'changes' : 'full'
  }

  /**
   * Full import: articles not contained in it are marked deleted – unless the file looks incomplete. A discount or net
   * price list (complete list per supplier) replaces the previous one the same way.
   */
  async markMissingDeleted(tx: Tx) {
    if (this.sawDiscounts) {
      this.stats.discountGroupsRemoved! += await this.replaceOld(
        tx,
        'Rabattgruppen',
        supplierDiscountGroups,
        supplierDiscountGroups.discountGroup,
        this.discountGroupsSeen,
      )
    }
    if (this.sawNetPrices) {
      this.stats.netPricesRemoved! += await this.replaceOld(
        tx,
        'Nettopreise',
        catalogNetPrices,
        catalogNetPrices.articleNo,
        this.netPricesSeen,
      )
    }
    // A file with only conditions (no articles) leaves the article list alone.
    if (this.stats.articles === 0 && this.stats.deleted === 0) return
    if (this.activeBefore > 0 && this.stats.articles < this.activeBefore / 2) {
      this.errors.unshift(
        `Vollimport mit nur ${this.stats.articles} von bisher ${this.activeBefore} Artikeln – fehlende Artikel wurden NICHT als gelöscht markiert (Änderungsdatei? Dann als „changes“ importieren).`,
      )
      return
    }
    const deleted = await tx
      .update(catalogArticles)
      .set({ deletedAt: this.now })
      .where(
        and(
          eq(catalogArticles.supplierId, this.supplierId),
          isNull(catalogArticles.deletedAt),
          or(isNull(catalogArticles.importId), ne(catalogArticles.importId, this.importId)),
        ),
      )
      .returning({ articleNo: catalogArticles.articleNo })
    this.stats.deleted += deleted.length
  }

  private discountGroupsSeen = new Set<string>()
  private netPricesSeen = new Set<string>()

  /**
   * Removes the supplier's rows whose key did not come with this file – unless the file holds less than half. Answers
   * with the number removed.
   */
  private async replaceOld(
    tx: Tx,
    what: string,
    table: typeof supplierDiscountGroups | typeof catalogNetPrices,
    key: typeof supplierDiscountGroups.discountGroup | typeof catalogNetPrices.articleNo,
    seen: Set<string>,
  ): Promise<number> {
    const rows = await tx.select({ key }).from(table).where(eq(table.supplierId, this.supplierId))
    const stale = rows.map((r) => r.key).filter((k) => !seen.has(k))
    if (!stale.length) return 0
    if (seen.size < rows.length / 2) {
      this.errors.unshift(
        `Nur ${seen.size} von bisher ${rows.length} ${what} in der Datei – die übrigen wurden NICHT entfernt (Teil-Liste?).`,
      )
      return 0
    }
    for (let i = 0; i < stale.length; i += BATCH) {
      await tx.delete(table).where(and(eq(table.supplierId, this.supplierId), inArray(key, stale.slice(i, i + BATCH))))
    }
    return stale.length
  }

  private async flush(tx: Tx, final: boolean) {
    const pending =
      this.pendingArticles.length +
      this.pendingTexts.length +
      this.pendingGroups.length +
      this.pendingPromos.length +
      this.pendingDiscounts.length +
      this.pendingPrices.length
    if (!final && pending < BATCH) return
    const articles = this.pendingArticles.splice(0)
    const texts = this.pendingTexts.splice(0)
    const groups = this.pendingGroups.splice(0)
    const promos = this.pendingPromos.splice(0)
    const discounts = this.pendingDiscounts.splice(0)
    const prices = this.pendingPrices.splice(0)

    // Keep the file order between upserts and deletions: process runs of the same kind.
    let run: DatanormArticle[] = []
    let runDelete = false
    const flushRun = async () => {
      if (run.length) await (runDelete ? this.deleteArticles(tx, run) : this.upsertArticles(tx, run))
      run = []
    }
    for (const article of articles) {
      if (article.action !== 'new') this.sawChanges = true
      const isDelete = article.action === 'delete'
      if (isDelete !== runDelete || run.length >= BATCH) {
        await flushRun()
        runDelete = isDelete
      }
      run.push(article)
    }
    await flushRun()

    for (let i = 0; i < texts.length; i += BATCH) await this.upsertTexts(tx, texts.slice(i, i + BATCH))
    for (let i = 0; i < groups.length; i += BATCH) await this.upsertGroups(tx, groups.slice(i, i + BATCH))
    if (promos.length) this.sawChanges = true
    for (const { articleNo, promo } of promos) {
      const updated = await tx
        .update(catalogArticles)
        .set({ promo, updatedAt: this.now })
        .where(and(eq(catalogArticles.supplierId, this.supplierId), eq(catalogArticles.articleNo, articleNo)))
        .returning({ articleNo: catalogArticles.articleNo })
      this.stats.promos += updated.length
    }
    for (let i = 0; i < discounts.length; i += BATCH) await this.upsertDiscounts(tx, discounts.slice(i, i + BATCH))
    const netPrices = prices.filter((p) => p.priceKind === 'net')
    const listPrices = prices.filter((p) => p.priceKind === 'list')
    for (let i = 0; i < netPrices.length; i += BATCH) await this.upsertNetPrices(tx, netPrices.slice(i, i + BATCH))
    for (let i = 0; i < listPrices.length; i += BATCH) await this.updateListPrices(tx, listPrices.slice(i, i + BATCH))
  }

  /** R records: the installer's discount per group (`L` removes the group). */
  private async upsertDiscounts(tx: Tx, batch: DatanormDiscountRecord[]) {
    this.sawDiscounts = true
    const removed = batch.filter((d) => d.action === 'delete').map((d) => d.discountGroup)
    const unique = [...new Map(batch.filter((d) => d.action !== 'delete').map((d) => [d.discountGroup, d])).values()]
    for (const d of unique) this.discountGroupsSeen.add(d.discountGroup)
    if (unique.length) {
      await tx
        .insert(supplierDiscountGroups)
        .values(
          unique.map((d) => ({
            supplierId: this.supplierId,
            discountGroup: d.discountGroup,
            percent: d.percent,
            label: d.label,
            updatedAt: this.now,
          })),
        )
        .onConflictDoUpdate({
          target: [supplierDiscountGroups.supplierId, supplierDiscountGroups.discountGroup],
          set: { percent: sql`excluded.percent`, label: sql`excluded.label`, updatedAt: sql`excluded.updated_at` },
        })
    }
    if (removed.length) {
      const rows = await tx
        .delete(supplierDiscountGroups)
        .where(and(eq(supplierDiscountGroups.supplierId, this.supplierId), inArray(supplierDiscountGroups.discountGroup, removed)))
        .returning({ key: supplierDiscountGroups.discountGroup })
      this.stats.discountGroupsRemoved! += rows.length
    }
    this.stats.discountGroups = (this.stats.discountGroups ?? 0) + unique.length
  }

  /** P records with net prices: the installer's personal price per article (`L` removes it). */
  private async upsertNetPrices(tx: Tx, batch: (DatanormPriceItem & { action: DatanormAction })[]) {
    this.sawNetPrices = true
    const removed = batch.filter((p) => p.action === 'delete').map((p) => p.articleNo)
    const unique = [...new Map(batch.filter((p) => p.action !== 'delete').map((p) => [p.articleNo, p])).values()]
    for (const p of unique) this.netPricesSeen.add(p.articleNo)
    if (unique.length) {
      await tx
        .insert(catalogNetPrices)
        .values(
          unique.map((p) => ({
            supplierId: this.supplierId,
            articleNo: p.articleNo,
            priceCents: p.priceCents,
            importId: this.importId,
            updatedAt: this.now,
          })),
        )
        .onConflictDoUpdate({
          target: [catalogNetPrices.supplierId, catalogNetPrices.articleNo],
          set: { priceCents: sql`excluded.price_cents`, importId: sql`excluded.import_id`, updatedAt: sql`excluded.updated_at` },
        })
    }
    if (removed.length) {
      const rows = await tx
        .delete(catalogNetPrices)
        .where(and(eq(catalogNetPrices.supplierId, this.supplierId), inArray(catalogNetPrices.articleNo, removed)))
        .returning({ key: catalogNetPrices.articleNo })
      this.stats.netPricesRemoved! += rows.length
    }
    this.stats.netPrices = (this.stats.netPrices ?? 0) + unique.length
  }

  /** P records with list prices: new list price for articles already in the catalog (price unit stays). */
  private async updateListPrices(tx: Tx, batch: (DatanormPriceItem & { action: DatanormAction })[]) {
    const unique = [...new Map(batch.filter((p) => p.action !== 'delete').map((p) => [p.articleNo, p])).values()]
    if (!unique.length) return
    const values = sql.join(
      unique.map((p) => sql`(${p.articleNo}, ${p.priceCents}::bigint, ${p.discountGroup ?? null}::text)`),
      sql`, `,
    )
    const updated = await tx.execute<{ article_no: string }>(sql`
      update ${catalogArticles}
      set price_cents = v.price, price_kind = 'list', discount_group = coalesce(v.discount_group, ${catalogArticles.discountGroup}),
        updated_at = ${this.now.toISOString()}::timestamptz
      from (values ${values}) as v(article_no, price, discount_group)
      where ${catalogArticles.supplierId} = ${this.supplierId} and ${catalogArticles.articleNo} = v.article_no
      returning ${catalogArticles.articleNo}`)
    this.stats.listPrices =
      (this.stats.listPrices ?? 0) + (Array.isArray(updated) ? updated.length : (updated as { rows: unknown[] }).rows.length)
  }

  private async upsertArticles(tx: Tx, batch: DatanormArticle[]) {
    // An article number twice in one statement is not allowed by ON CONFLICT: the last one wins.
    const unique = [...new Map(batch.map((a) => [a.articleNo, a])).values()]
    await tx
      .insert(catalogArticles)
      .values(
        unique.map((a) => ({
          supplierId: this.supplierId,
          articleNo: a.articleNo,
          shortText1: a.shortText1,
          shortText2: a.shortText2,
          extraText: a.extraText,
          longTextKey: a.longTextKey,
          unit: a.unit,
          priceCents: a.priceCents,
          priceUnit: a.priceUnit,
          priceKind: a.priceKind,
          discountGroup: a.discountGroup,
          mainGroup: a.mainGroup,
          productGroup: a.productGroup,
          matchcode: a.matchcode,
          ean: a.ean,
          promo: a.promo,
          importId: this.importId,
          deletedAt: null,
          updatedAt: this.now,
        })),
      )
      .onConflictDoUpdate({
        target: [catalogArticles.supplierId, catalogArticles.articleNo],
        set: {
          shortText1: sql`excluded.short_text1`,
          shortText2: sql`excluded.short_text2`,
          extraText: sql`excluded.extra_text`,
          longTextKey: sql`excluded.long_text_key`,
          unit: sql`excluded.unit`,
          priceCents: sql`excluded.price_cents`,
          priceUnit: sql`excluded.price_unit`,
          priceKind: sql`excluded.price_kind`,
          discountGroup: sql`excluded.discount_group`,
          mainGroup: sql`excluded.main_group`,
          productGroup: sql`excluded.product_group`,
          matchcode: sql`excluded.matchcode`,
          ean: sql`excluded.ean`,
          promo: sql`excluded.promo`,
          importId: sql`excluded.import_id`,
          deletedAt: null,
          updatedAt: sql`excluded.updated_at`,
        },
      })
    this.stats.articles += unique.length
    this.stats.promos += unique.filter((a) => a.promo).length
  }

  private async deleteArticles(tx: Tx, batch: DatanormArticle[]) {
    const deleted = await tx
      .update(catalogArticles)
      .set({ deletedAt: this.now, importId: this.importId, updatedAt: this.now })
      .where(
        and(
          eq(catalogArticles.supplierId, this.supplierId),
          inArray(
            catalogArticles.articleNo,
            batch.map((a) => a.articleNo),
          ),
          isNull(catalogArticles.deletedAt),
        ),
      )
      .returning({ articleNo: catalogArticles.articleNo })
    this.stats.deleted += deleted.length
  }

  private async upsertTexts(tx: Tx, batch: DatanormLongText[]) {
    const byKey = new Map<string, string>()
    const removed: string[] = []
    for (const t of batch) {
      if (t.action === 'delete') removed.push(t.key)
      else byKey.set(t.key, joinTextLines(t.lines))
    }
    if (byKey.size) {
      await tx
        .insert(catalogTexts)
        .values([...byKey].map(([textKey, text]) => ({ supplierId: this.supplierId, textKey, text })))
        .onConflictDoUpdate({ target: [catalogTexts.supplierId, catalogTexts.textKey], set: { text: sql`excluded.text` } })
    }
    if (removed.length) {
      await tx.delete(catalogTexts).where(and(eq(catalogTexts.supplierId, this.supplierId), inArray(catalogTexts.textKey, removed)))
    }
    this.stats.texts += byKey.size
  }

  private async upsertGroups(tx: Tx, batch: DatanormGroupRecord[]) {
    const unique = [...new Map(batch.filter((g) => g.mainGroup && g.name).map((g) => [`${g.mainGroup}\u0000${g.group}`, g])).values()]
    if (!unique.length) return
    await tx
      .insert(catalogGroups)
      .values(unique.map((g) => ({ supplierId: this.supplierId, mainGroup: g.mainGroup, group: g.group, name: g.name })))
      .onConflictDoUpdate({
        target: [catalogGroups.supplierId, catalogGroups.mainGroup, catalogGroups.group],
        set: { name: sql`excluded.name` },
      })
    this.stats.groups += unique.length
  }
}
