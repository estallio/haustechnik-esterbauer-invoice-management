// Read-only analyses for the assistant: gaps in the number ranges, a customer overview and a search for reusable
// positions, alternatives and texts across all documents.
import { formatDocumentNumber, isoDateInTimeZone, parseDocumentNumber, statusLabel, yearOf } from '@hte/shared'
import type { DocumentItem, Offer } from '@hte/shared'
import { and, asc, count, desc, eq, ilike, isNotNull, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { auditLog, documents, files, issuedNumbers } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { getCustomer } from './customers.ts'
import { itemTextMatches, toSummary } from './documents.ts'
import { parseOrThrow } from './errors.ts'
import { containsPattern, searchWords } from './search.ts'
import { ItemSearchInputSchema, NumberGapsInputSchema } from './schemas.ts'
import type { CustomerOverview, ItemHit, ItemSearchInput, ItemSearchResult, NumberGapsInput, NumberGapsResult } from './schemas.ts'
import { listSites } from './sites.ts'
import { getNumberRange } from './settings.ts'

// ---------- Number gaps ----------

type YearReport = NumberGapsResult['years'][number]

/** Missing numbers listed per year; one mistyped number (2026-5000000) would otherwise list millions. */
const MISSING_LIMIT = 500

/**
 * Gaps of a number range per year: numbers below the highest one that were never used nor issued (skipped), issued
 * numbers whose document was deleted (with time and reason from the audit log) and issued numbers that were replaced by
 * renumbering. Numbers that don't match the current pattern are listed separately. At most `MISSING_LIMIT` skipped
 * numbers per year are listed (the lowest ones; `missingTruncated`), `missingCount` counts all.
 */
export async function findNumberGaps(ctx: ServiceContext, input: NumberGapsInput = {}): Promise<NumberGapsResult> {
  const { type, year: onlyYear } = parseOrThrow(NumberGapsInputSchema, input, 'Nummernlücken')
  const { pattern } = await getNumberRange(ctx.db, type)
  const [current, issued, deletions] = await Promise.all([
    ctx.db
      .select({ id: documents.id, number: documents.number })
      .from(documents)
      .where(and(eq(documents.type, type), isNotNull(documents.number))),
    ctx.db.select().from(issuedNumbers).where(eq(issuedNumbers.type, type)),
    ctx.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'delete'), eq(auditLog.documentType, type), isNotNull(auditLog.number)))
      .orderBy(asc(auditLog.at)),
  ])
  const numberOfDocument = new Map(current.map((row) => [row.id, row.number]))
  const deletionOf = new Map(deletions.map((entry) => [entry.number!, entry]))

  const buckets = new Map<number | null, { seqs: Set<number>; inUse: number; report: YearReport }>()
  const unmatched = new Set<string>()
  const bucketOf = (number: string) => {
    const parsed = parseDocumentNumber(pattern, number)
    if (!parsed) {
      unmatched.add(number)
      return null
    }
    let bucket = buckets.get(parsed.year)
    if (!bucket) {
      bucket = {
        seqs: new Set(),
        inUse: 0,
        report: {
          year: parsed.year,
          lastNumber: '',
          inUse: 0,
          missing: [],
          missingCount: 0,
          missingTruncated: false,
          deleted: [],
          retired: [],
        },
      }
      buckets.set(parsed.year, bucket)
    }
    bucket.seqs.add(parsed.seq)
    return bucket
  }

  for (const row of current) {
    const bucket = bucketOf(row.number!)
    if (bucket) bucket.inUse++
  }
  for (const row of issued) {
    const bucket = bucketOf(row.number)
    if (!bucket) continue
    if (row.documentId === null) {
      const deletion = deletionOf.get(row.number)
      bucket.report.deleted.push({
        number: row.number,
        deletedAt: deletion ? deletion.at.toISOString() : null,
        reason: deletion?.reason ?? null,
        documentId: deletion?.documentId ?? null,
      })
    } else if (numberOfDocument.get(row.documentId) !== row.number) {
      bucket.report.retired.push({ number: row.number, documentId: row.documentId, currentNumber: numberOfDocument.get(row.documentId) ?? null })
    }
  }

  const fallbackYear = yearOf(isoDateInTimeZone(nowOf(ctx)))
  const years = [...buckets.values()]
    .filter((bucket) => onlyYear === undefined || bucket.report.year === onlyYear)
    .map(({ seqs, inUse, report }) => {
      const format = (seq: number) => formatDocumentNumber(pattern, { year: report.year ?? fallbackYear, seq })
      const max = Math.max(...seqs)
      const missing: string[] = []
      const missingCount = max - seqs.size
      for (let seq = 1; seq < max && missing.length < MISSING_LIMIT; seq++) if (!seqs.has(seq)) missing.push(format(seq))
      const bySeq = (a: { number: string }, b: { number: string }) =>
        (parseDocumentNumber(pattern, a.number)?.seq ?? 0) - (parseDocumentNumber(pattern, b.number)?.seq ?? 0)
      return {
        ...report,
        lastNumber: format(max),
        inUse,
        missing,
        missingCount,
        missingTruncated: missing.length < missingCount,
        deleted: report.deleted.sort(bySeq),
        retired: report.retired.sort(bySeq),
      }
    })
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
  return { type, pattern, years, unmatched: [...unmatched].sort() }
}

// ---------- Customer overview ----------

/** Documents, open invoices, sums, sites and last activity of a customer (linked documents only). */
export async function customerOverview(ctx: Pick<ServiceContext, 'db'>, customerId: string): Promise<CustomerOverview> {
  const customer = await getCustomer(ctx, customerId)
  const [{ items: sites }, rows, [fileRow]] = await Promise.all([
    listSites(ctx, customerId),
    ctx.db.select().from(documents).where(eq(documents.customerId, customerId)).orderBy(desc(documents.updatedAt), desc(documents.id)),
    ctx.db.select({ value: count() }).from(files).where(eq(files.customerId, customerId)),
  ])
  const summaries = rows.map((row) => toSummary(row))
  const counts = (type: 'OFFER' | 'INVOICE') => {
    const ofType = summaries.filter((doc) => doc.type === type)
    const byStatus: Record<string, number> = {}
    for (const doc of ofType) byStatus[doc.status] = (byStatus[doc.status] ?? 0) + 1
    return { ofType, count: ofType.length, byStatus }
  }
  const sum = (docs: typeof summaries) => docs.reduce((total, doc) => total + doc.totals.grossCents, 0)
  const offers = counts('OFFER')
  const invoices = counts('INVOICE')
  const open = invoices.ofType.filter((doc) => doc.status === 'SENT').sort((a, b) => a.date.localeCompare(b.date))
  const timestamps = [customer.updatedAt, ...sites.map((site) => site.updatedAt), ...summaries.map((doc) => doc.updatedAt)]
  return {
    customer,
    sites,
    offers: { count: offers.count, byStatus: offers.byStatus, openGrossCents: sum(offers.ofType.filter((doc) => doc.status === 'SENT')) },
    invoices: {
      count: invoices.count,
      byStatus: invoices.byStatus,
      invoicedGrossCents: sum(invoices.ofType.filter((doc) => doc.status === 'SENT' || doc.status === 'PAID')),
      paidGrossCents: sum(invoices.ofType.filter((doc) => doc.status === 'PAID')),
      openGrossCents: sum(open),
    },
    openInvoices: open,
    recentDocuments: summaries.slice(0, 10),
    fileCount: fileRow?.value ?? 0,
    lastActivityAt: timestamps.reduce((latest, at) => (at > latest ? at : latest)),
  }
}

// ---------- Item search ----------

/** Documents scanned per search (newest first); enough for one installer's history. */
const SEARCH_DOCUMENT_LIMIT = 300
const SNIPPET_LENGTH = 160

const normalize = (text: string) => text.toLowerCase()

/** Text around the first match, whitespace collapsed, at most `SNIPPET_LENGTH` characters. */
function snippetOf(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= SNIPPET_LENGTH) return flat
  const lower = normalize(flat)
  const first = Math.min(...words.map((word) => lower.indexOf(word)).filter((index) => index >= 0), flat.length)
  const start = Math.max(0, Math.min(first - 40, flat.length - SNIPPET_LENGTH))
  return `${start > 0 ? '…' : ''}${flat.slice(start, start + SNIPPET_LENGTH).trim()}${start + SNIPPET_LENGTH < flat.length ? '…' : ''}`
}

/**
 * Searches positions, alternatives, group titles and intro/closing texts of all documents (newest documents first)
 * for reuse: every word must occur in title or text. Hits carry prices and the source document (for `copy_items`).
 */
export async function searchItems(ctx: Pick<ServiceContext, 'db'>, input: ItemSearchInput): Promise<ItemSearchResult> {
  const f = parseOrThrow(ItemSearchInputSchema, input, 'Suche')
  const words = searchWords(f.q).map(normalize)
  const kinds = new Set(f.kinds ?? ['POSITION', 'ALTERNATIVE', 'GROUP', 'HEADER_TEXT', 'FOOTER_TEXT'])
  const conditions: SQL[] = words.map((word) => {
    const pattern = containsPattern(word)
    return or(itemTextMatches(pattern), ilike(documents.headerText, pattern), ilike(documents.footerText, pattern))!
  })
  if (f.documentType) conditions.push(eq(documents.type, f.documentType))
  if (f.customerId) conditions.push(eq(documents.customerId, f.customerId))
  const rows = await ctx.db
    .select()
    .from(documents)
    .where(and(...conditions))
    .orderBy(desc(documents.date), desc(documents.createdAt))
    .limit(SEARCH_DOCUMENT_LIMIT)

  const hits: ItemHit[] = []
  const matches = (...texts: string[]) => {
    const haystack = normalize(texts.join('\n'))
    return words.every((word) => haystack.includes(word))
  }
  for (const row of rows) {
    const doc = {
      documentId: row.id,
      documentType: row.type,
      documentNumber: row.number,
      documentDate: row.date,
      documentStatus: statusLabel({ type: row.type, status: row.status } as Pick<Offer, 'type' | 'status'>),
      customerName: row.customer.name.split('\n')[0]?.trim() ?? '',
    }
    const noPrice = { quantity: null, unit: null, unitPriceCents: null, discountPercent: null }
    const add = (hit: Omit<ItemHit, keyof typeof doc>) => {
      if (kinds.has(hit.kind)) hits.push({ ...doc, ...hit })
    }
    const line = (item: Extract<DocumentItem, { type: 'POSITION' }> | Extract<DocumentItem, { type: 'POSITION' }>['alternatives'][number]) => ({
      title: item.title,
      snippet: snippetOf(item.text || item.title, words),
      quantity: item.quantity,
      unit: item.unit,
      unitPriceCents: item.unitPriceCents,
      discountPercent: item.discountPercent,
    })
    for (const text of ['headerText', 'footerText'] as const) {
      if (row[text] && matches(row[text])) {
        add({ kind: text === 'headerText' ? 'HEADER_TEXT' : 'FOOTER_TEXT', itemId: null, positionId: null, title: '', snippet: snippetOf(row[text], words), ...noPrice })
      }
    }
    for (const item of row.items) {
      if (item.type === 'GROUP') {
        if (matches(item.title)) add({ kind: 'GROUP', itemId: item.id, positionId: null, title: item.title, snippet: item.title, ...noPrice })
        continue
      }
      if (matches(item.title, item.text)) add({ kind: 'POSITION', itemId: item.id, positionId: null, ...line(item) })
      for (const alternative of item.alternatives) {
        if (matches(alternative.title, alternative.text)) add({ kind: 'ALTERNATIVE', itemId: alternative.id, positionId: item.id, ...line(alternative) })
      }
    }
    if (hits.length > f.limit) break
  }
  return { items: hits.slice(0, f.limit), truncated: hits.length > f.limit }
}
