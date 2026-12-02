// Customers (basic master data). Documents keep a snapshot of the customer; `customerId` links the record.
// Customer numbers come from the `CUSTOMER` number range (e.g. `K-{SEQ:4}`), stay editable and are unique.
// Deleting is permanent (with the customer's sites and files); documents keep their snapshot (the link is set to null).
import { randomId } from '@hte/shared'
import type { CustomerSnapshot } from '@hte/shared'
import { and, asc, count, eq, ilike, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { customers } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, isUniqueViolation, notFound, parseOrThrow } from './errors.ts'
import { customerFileKeys, removeBlobs } from './files.ts'
import { forbidAgent } from './permissions.ts'
import { nextCustomerNumber } from './numbers.ts'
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

async function findRow(db: Db, id: string): Promise<CustomerRow> {
  const [row] = await db.select().from(customers).where(eq(customers.id, id))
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

/**
 * Throws if the customer doesn't exist: a validation error (422) for references from documents, `not_found` (404)
 * with `{ notFound: true }` (sub-resources such as sites).
 */
export async function assertCustomerExists(db: Db, id: string, options: { notFound?: boolean } = {}): Promise<void> {
  const [row] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, id))
  if (row) return
  if (options.notFound) throw notFound(`Kunde ${id} nicht gefunden.`)
  throw new ServiceError('validation_error', `Kunde ${id} gibt es nicht.`, { details: { customerId: id } })
}

/**
 * Creates a customer. Without `customerNumber` the next number of the `CUSTOMER` number range is assigned;
 * `null` creates a customer without number; a manual number must be unique (409 otherwise).
 */
export async function createCustomer(ctx: ServiceContext, input: CustomerInput): Promise<Customer> {
  const data = parseOrThrow(CustomerInputSchema, input, 'Kunde')
  const now = nowOf(ctx)
  let customerNumber: string | null = emptyToNull(data.customerNumber) ?? null
  try {
    return await ctx.db.transaction(async (tx) => {
      if (data.customerNumber === undefined) customerNumber = await nextCustomerNumber(tx, now)
      const [row] = await tx
        .insert(customers)
        .values({
          id: randomId(),
          customerNumber,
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
    })
  } catch (error) {
    duplicateNumber(customerNumber, error)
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

/**
 * Deletes a customer permanently with its sites and files and returns its last state. Documents keep their customer
 * and site snapshots.
 */
export async function deleteCustomer(ctx: ServiceContext, id: string): Promise<Customer> {
  forbidAgent(ctx, 'Kunden löschen')
  const { row, storageKeys } = await ctx.db.transaction(async (tx) => {
    const storageKeys = await customerFileKeys(tx, id)
    const [row] = await tx.delete(customers).where(eq(customers.id, id)).returning()
    if (!row) throw notFound(`Kunde ${id} nicht gefunden.`)
    return { row, storageKeys }
  })
  await removeBlobs(ctx, storageKeys)
  return toCustomer(row)
}
