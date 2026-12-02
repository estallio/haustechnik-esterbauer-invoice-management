// Customers (basic master data). Documents keep a snapshot of the customer; `customerId` links the record.
import { randomId } from '@hte/shared'
import type { CustomerSnapshot } from '@hte/shared'
import { and, asc, count, eq, ilike, isNull, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { customers } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, isUniqueViolation, notFound, parseOrThrow } from './errors.ts'
import { CustomerInputSchema, CustomerListFilterSchema, CustomerUpdateInputSchema } from './schemas.ts'
import type { Customer, CustomerInput, CustomerListFilter, CustomerUpdateInput } from './schemas.ts'
import { containsPattern, searchWords } from './search.ts'

type CustomerRow = typeof customers.$inferSelect

function toCustomer(row: CustomerRow): Customer {
  return {
    id: row.id,
    customerNumber: row.customerNumber,
    name: row.name,
    address: row.address,
    isBusiness: row.isBusiness,
    uid: row.uid,
    email: row.email,
    phone: row.phone,
    notes: row.notes,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  }
}

const emptyToNull = (value: string | null | undefined) => (value === undefined ? undefined : value?.trim() || null)

function duplicateNumber(number: string | null | undefined, error: unknown): never {
  if (isUniqueViolation(error)) {
    throw new ServiceError('conflict', `Die Kundennummer ${number ?? ''} ist bereits vergeben.`, {
      details: { customerNumber: number },
    })
  }
  throw error
}

export async function listCustomers(ctx: ServiceContext, filter: CustomerListFilter = {}) {
  const f = parseOrThrow(CustomerListFilterSchema, filter, 'Suche')
  const conditions: SQL[] = []
  if (!f.includeDeleted) conditions.push(isNull(customers.deletedAt))
  for (const word of searchWords(f.q)) {
    const pattern = containsPattern(word)
    conditions.push(
      or(
        ilike(customers.name, pattern),
        ilike(customers.customerNumber, pattern),
        ilike(customers.address, pattern),
        ilike(customers.email, pattern),
      )!,
    )
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined
  const [rows, [total]] = await Promise.all([
    ctx.db.select().from(customers).where(where).orderBy(asc(customers.name), asc(customers.id)).limit(f.limit).offset(f.offset),
    ctx.db.select({ value: count() }).from(customers).where(where),
  ])
  return { items: rows.map(toCustomer), total: total?.value ?? 0, limit: f.limit, offset: f.offset }
}

async function findRow(db: Db, id: string, includeDeleted = false): Promise<CustomerRow> {
  const [row] = await db
    .select()
    .from(customers)
    .where(includeDeleted ? eq(customers.id, id) : and(eq(customers.id, id), isNull(customers.deletedAt)))
  if (!row) throw notFound(`Kunde ${id} nicht gefunden.`)
  return row
}

export async function getCustomer(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<Customer> {
  return toCustomer(await findRow(ctx.db, id))
}

/** Snapshot of a customer record as stored in documents. */
export async function customerSnapshot(db: Db, id: string): Promise<CustomerSnapshot> {
  const row = await findRow(db, id)
  return { name: row.name, address: row.address, uid: row.uid, customerNumber: row.customerNumber, isBusiness: row.isBusiness }
}

/** Throws `not_found` (as validation error for the referencing document) if the customer doesn't exist. */
export async function assertCustomerExists(db: Db, id: string): Promise<void> {
  const [row] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, id))
  if (!row) throw new ServiceError('validation_error', `Kunde ${id} gibt es nicht.`, { details: { customerId: id } })
}

export async function createCustomer(ctx: ServiceContext, input: CustomerInput): Promise<Customer> {
  const data = parseOrThrow(CustomerInputSchema, input, 'Kunde')
  const now = nowOf(ctx)
  try {
    const [row] = await ctx.db
      .insert(customers)
      .values({
        id: randomId(),
        customerNumber: emptyToNull(data.customerNumber) ?? null,
        name: data.name,
        address: data.address ?? '',
        isBusiness: data.isBusiness ?? false,
        uid: emptyToNull(data.uid) ?? null,
        email: emptyToNull(data.email) ?? null,
        phone: emptyToNull(data.phone) ?? null,
        notes: data.notes ?? '',
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return toCustomer(row!)
  } catch (error) {
    duplicateNumber(data.customerNumber, error)
  }
}

export async function updateCustomer(ctx: ServiceContext, id: string, input: CustomerUpdateInput): Promise<Customer> {
  const data = parseOrThrow(CustomerUpdateInputSchema, input, 'Kunde')
  await findRow(ctx.db, id)
  try {
    const [row] = await ctx.db
      .update(customers)
      .set({
        customerNumber: emptyToNull(data.customerNumber),
        name: data.name,
        address: data.address,
        isBusiness: data.isBusiness,
        uid: emptyToNull(data.uid),
        email: emptyToNull(data.email),
        phone: emptyToNull(data.phone),
        notes: data.notes,
        updatedAt: nowOf(ctx),
      })
      .where(eq(customers.id, id))
      .returning()
    return toCustomer(row!)
  } catch (error) {
    duplicateNumber(data.customerNumber, error)
  }
}

/** Soft delete; documents keep their snapshot and link. */
export async function deleteCustomer(ctx: ServiceContext, id: string): Promise<Customer> {
  await findRow(ctx.db, id)
  const now = nowOf(ctx)
  const [row] = await ctx.db.update(customers).set({ deletedAt: now, updatedAt: now }).where(eq(customers.id, id)).returning()
  return toCustomer(row!)
}
