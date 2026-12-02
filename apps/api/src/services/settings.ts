// Settings: company data (PDF header/footer) and number ranges.
import { CompanySchema, DEFAULT_NUMBER_RANGES, DOCUMENT_TYPES } from '@hte/shared'
import type { Company, DocumentType, NumberRanges } from '@hte/shared'
import { eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { companySettings, numberRanges } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { NumberRangesUpdateSchema } from './schemas.ts'
import type { NumberRangesUpdate } from './schemas.ts'

// ---------- Company ----------

/** Company data, or `null` if not configured yet. */
export async function getCompanySettings(ctx: Pick<ServiceContext, 'db'>): Promise<Company | null> {
  const [row] = await ctx.db.select().from(companySettings).where(eq(companySettings.id, 1))
  return row ? row.data : null
}

/** Company data; throws `company_not_configured` if missing. */
export async function requireCompanySettings(ctx: Pick<ServiceContext, 'db'>): Promise<Company> {
  const company = await getCompanySettings(ctx)
  if (!company) {
    throw new ServiceError(
      'company_not_configured',
      'Die Firmendaten fehlen. Bitte zuerst unter Einstellungen → Firma hinterlegen.',
    )
  }
  return company
}

export async function updateCompanySettings(ctx: ServiceContext, input: unknown): Promise<Company> {
  const company = parseOrThrow(CompanySchema, input, 'Firmendaten')
  const updatedAt = nowOf(ctx)
  await ctx.db
    .insert(companySettings)
    .values({ id: 1, data: company, updatedAt })
    .onConflictDoUpdate({ target: companySettings.id, set: { data: company, updatedAt } })
  return company
}

// ---------- Number ranges ----------

export async function getNumberRanges(ctx: Pick<ServiceContext, 'db'>): Promise<NumberRanges> {
  const rows = await ctx.db.select().from(numberRanges)
  const ranges: NumberRanges = { OFFER: { ...DEFAULT_NUMBER_RANGES.OFFER }, INVOICE: { ...DEFAULT_NUMBER_RANGES.INVOICE } }
  for (const row of rows) {
    if (row.type === 'OFFER' || row.type === 'INVOICE') ranges[row.type] = { pattern: row.pattern }
  }
  return ranges
}

/** Pattern of one type (stored or default). */
export async function getNumberPattern(db: Db, type: DocumentType): Promise<string> {
  const [row] = await db.select({ pattern: numberRanges.pattern }).from(numberRanges).where(eq(numberRanges.type, type))
  return row?.pattern ?? DEFAULT_NUMBER_RANGES[type].pattern
}

/** Sets the pattern of one or both types (validated: placeholders `{YYYY}`, `{YY}`, `{SEQ}`, `{SEQ:n}`). */
export async function updateNumberRanges(ctx: ServiceContext, input: NumberRangesUpdate): Promise<NumberRanges> {
  const update = parseOrThrow(NumberRangesUpdateSchema, input, 'Nummernkreis')
  const updatedAt = nowOf(ctx)
  for (const type of DOCUMENT_TYPES) {
    const range = update[type]
    if (!range) continue
    await ctx.db
      .insert(numberRanges)
      .values({ type, pattern: range.pattern, updatedAt })
      .onConflictDoUpdate({ target: numberRanges.type, set: { pattern: sql`excluded.pattern`, updatedAt } })
  }
  return getNumberRanges(ctx)
}
