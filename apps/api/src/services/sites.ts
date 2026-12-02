// Customer sites (Standorte: construction sites / addresses). A customer can have several; documents link one
// (`siteId`) and keep a snapshot (`site`) like the customer. Deleting a site keeps the snapshots of its documents.
import { randomId } from '@hte/shared'
import type { SiteSnapshot } from '@hte/shared'
import { and, asc, eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { customerSites } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { assertCustomerExists } from './customers.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { forbidAgent } from './permissions.ts'
import { SiteInputSchema, SiteUpdateInputSchema } from './schemas.ts'
import type { Site, SiteInput, SiteUpdateInput } from './schemas.ts'

type SiteRow = typeof customerSites.$inferSelect

function toSite(row: SiteRow): Site {
  return {
    id: row.id,
    customerId: row.customerId,
    name: row.name,
    address: row.address,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** Snapshot of a site as stored in documents. */
export const siteSnapshot = (row: Pick<SiteRow, 'name' | 'address'>): SiteSnapshot => ({ name: row.name, address: row.address })

/** Site row for a document reference; a missing site is an input error (422). */
export async function findSiteRow(db: Db, id: string): Promise<SiteRow> {
  const [row] = await db.select().from(customerSites).where(eq(customerSites.id, id))
  if (!row) throw new ServiceError('validation_error', `Standort ${id} gibt es nicht.`, { details: { siteId: id } })
  return row
}

async function ownRow(db: Db, customerId: string, siteId: string): Promise<SiteRow> {
  const [row] = await db
    .select()
    .from(customerSites)
    .where(and(eq(customerSites.id, siteId), eq(customerSites.customerId, customerId)))
  if (!row) throw notFound(`Standort ${siteId} des Kunden ${customerId} nicht gefunden.`)
  return row
}

export async function listSites(ctx: Pick<ServiceContext, 'db'>, customerId: string): Promise<{ items: Site[] }> {
  await assertCustomerExists(ctx.db, customerId, { notFound: true })
  const rows = await ctx.db
    .select()
    .from(customerSites)
    .where(eq(customerSites.customerId, customerId))
    .orderBy(asc(customerSites.name), asc(customerSites.id))
  return { items: rows.map(toSite) }
}

export async function createSite(ctx: ServiceContext, customerId: string, input: SiteInput): Promise<Site> {
  const data = parseOrThrow(SiteInputSchema, input, 'Standort')
  await assertCustomerExists(ctx.db, customerId, { notFound: true })
  const now = nowOf(ctx)
  const [row] = await ctx.db
    .insert(customerSites)
    .values({ id: randomId(), customerId, name: data.name, address: data.address ?? '', notes: data.notes ?? '', createdAt: now, updatedAt: now })
    .returning()
  return toSite(row!)
}

/** Changes a site (only given fields). Documents keep their snapshot. */
export async function updateSite(ctx: ServiceContext, customerId: string, siteId: string, input: SiteUpdateInput): Promise<Site> {
  const data = parseOrThrow(SiteUpdateInputSchema, input, 'Standort')
  await ownRow(ctx.db, customerId, siteId)
  const [row] = await ctx.db
    .update(customerSites)
    .set({ name: data.name, address: data.address, notes: data.notes, updatedAt: nowOf(ctx) })
    .where(eq(customerSites.id, siteId))
    .returning()
  return toSite(row!)
}

/** Deletes a site permanently (not agents). Documents keep their snapshot; their link becomes `null`. */
export async function deleteSite(ctx: ServiceContext, customerId: string, siteId: string): Promise<Site> {
  forbidAgent(ctx, 'Standorte löschen')
  const row = await ownRow(ctx.db, customerId, siteId)
  await ctx.db.delete(customerSites).where(eq(customerSites.id, siteId))
  return toSite(row)
}
