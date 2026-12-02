// Settings: company data (PDF header/footer) and number ranges (offers, invoices, customers).
import { CompanySchema, DEFAULT_NUMBER_ASSIGNMENT, DEFAULT_NUMBER_RANGES, DOCUMENT_TYPES } from '@hte/shared'
import type { Company, NumberAssignment, NumberRangeType, NumberRanges } from '@hte/shared'
import { eq, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { appSettings, companySettings, numberRanges } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { requireAdmin } from './permissions.ts'
import { AppSettingsUpdateSchema, NumberRangesUpdateSchema } from './schemas.ts'
import type { AppSettings, AppSettingsUpdate, NumberRangesUpdate } from './schemas.ts'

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

/** Saves the company data (admins only). */
export async function updateCompanySettings(ctx: ServiceContext, input: unknown): Promise<Company> {
  requireAdmin(ctx, 'Firmendaten ändern')
  const company = parseOrThrow(CompanySchema, input, 'Firmendaten')
  const updatedAt = nowOf(ctx)
  await ctx.db
    .insert(companySettings)
    .values({ id: 1, data: company, updatedAt })
    .onConflictDoUpdate({ target: companySettings.id, set: { data: company, updatedAt } })
  return company
}

// ---------- Number ranges ----------

type RangeRow = typeof numberRanges.$inferSelect

/** Stored values merged over the defaults of @hte/shared. */
function rangesFrom(rows: RangeRow[]): NumberRanges {
  const ranges: NumberRanges = {
    OFFER: { ...DEFAULT_NUMBER_RANGES.OFFER },
    INVOICE: { ...DEFAULT_NUMBER_RANGES.INVOICE },
    CUSTOMER: { ...DEFAULT_NUMBER_RANGES.CUSTOMER },
  }
  for (const row of rows) {
    if (row.type === 'OFFER' || row.type === 'INVOICE') {
      ranges[row.type] = { pattern: row.pattern, assignOn: row.assignOn ?? DEFAULT_NUMBER_ASSIGNMENT[row.type] }
    } else if (row.type === 'CUSTOMER') {
      ranges.CUSTOMER = { pattern: row.pattern }
    }
  }
  return ranges
}

export async function getNumberRanges(ctx: Pick<ServiceContext, 'db'>): Promise<NumberRanges> {
  return rangesFrom(await ctx.db.select().from(numberRanges))
}

/** Number range of one type (stored or default). */
export async function getNumberRange<T extends NumberRangeType>(db: Db, type: T): Promise<NumberRanges[T]> {
  const rows = await db.select().from(numberRanges).where(eq(numberRanges.type, type))
  return rangesFrom(rows)[type]
}

/** Pattern of one type (stored or default). */
export async function getNumberPattern(db: Db, type: NumberRangeType): Promise<string> {
  return (await getNumberRange(db, type)).pattern
}

/**
 * Changes pattern and/or assignment time (`assignOn`) of the given types (patterns validated: placeholders
 * `{YYYY}`, `{YY}`, `{SEQ}`, `{SEQ:n}`). Existing numbers stay as they are. Admins only.
 */
export async function updateNumberRanges(ctx: ServiceContext, input: NumberRangesUpdate): Promise<NumberRanges> {
  requireAdmin(ctx, 'Nummernkreise ändern')
  const update = parseOrThrow(NumberRangesUpdateSchema, input, 'Nummernkreis')
  const updatedAt = nowOf(ctx)
  await ctx.db.transaction(async (tx) => {
    const current = rangesFrom(await tx.select().from(numberRanges))
    const values: { type: NumberRangeType; pattern: string; assignOn: NumberAssignment | null }[] = []
    for (const type of DOCUMENT_TYPES) {
      const change = update[type]
      if (change) values.push({ type, pattern: change.pattern ?? current[type].pattern, assignOn: change.assignOn ?? current[type].assignOn })
    }
    if (update.CUSTOMER) values.push({ type: 'CUSTOMER', pattern: update.CUSTOMER.pattern, assignOn: null })
    for (const { type, pattern, assignOn } of values) {
      await tx
        .insert(numberRanges)
        .values({ type, pattern, assignOn, updatedAt })
        .onConflictDoUpdate({ target: numberRanges.type, set: { pattern: sql`excluded.pattern`, assignOn: sql`excluded.assign_on`, updatedAt } })
    }
  })
  return getNumberRanges(ctx)
}

// ---------- App settings ----------

const DEFAULT_APP_SETTINGS: AppSettings = { agentsMayExport: false }

export async function getAppSettings(ctx: Pick<ServiceContext, 'db'>): Promise<AppSettings> {
  const [row] = await ctx.db.select().from(appSettings).where(eq(appSettings.id, 1))
  return row ? { agentsMayExport: row.agentsMayExport } : { ...DEFAULT_APP_SETTINGS }
}

/** Changes app settings (admins only), e.g. `agentsMayExport`. */
export async function updateAppSettings(ctx: ServiceContext, input: AppSettingsUpdate): Promise<AppSettings> {
  requireAdmin(ctx, 'App-Einstellungen ändern')
  const update = parseOrThrow(AppSettingsUpdateSchema, input, 'App-Einstellungen')
  const next = { ...(await getAppSettings(ctx)), ...Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined)) }
  const updatedAt = nowOf(ctx)
  await ctx.db
    .insert(appSettings)
    .values({ id: 1, agentsMayExport: next.agentsMayExport, updatedAt })
    .onConflictDoUpdate({ target: appSettings.id, set: { agentsMayExport: next.agentsMayExport, updatedAt } })
  return next
}
