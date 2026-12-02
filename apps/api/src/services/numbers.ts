// Number assignment. Document numbers are reserved in `document_numbers` (one row per type + number, bound to
// its document; deleting the document frees it). Numbers of exported documents are additionally recorded in
// `issued_numbers` and stay consumed forever (also after deletion or renumbering): they are never reserved for
// another document and count for the next number. Customer numbers are unique on `customers.customer_number`.
// All functions must run inside a transaction: they take a per-range advisory lock (serializes assignment) and
// rely on the primary key / unique index as the final guard against duplicates.
import { isoDateInTimeZone, nextDocumentNumber } from '@hte/shared'
import type { DocumentType, NumberRangeType, UsedNumber } from '@hte/shared'
import { and, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { customers, documentNumbers, documents, issuedNumbers } from '../db/schema/index.ts'
import { ServiceError } from './errors.ts'
import { getNumberPattern } from './settings.ts'

const MAX_ATTEMPTS = 5

/** Serializes number assignment per number range until the end of the transaction. */
export async function lockNumberRange(tx: Db, type: NumberRangeType): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`number_range:${type}`}))`)
}

/**
 * All used numbers of a type (optionally without one document): reserved numbers with document date plus consumed
 * numbers of exported documents (also deleted/renumbered ones; those of `exceptDocumentId` itself are left out).
 */
export async function usedNumbers(tx: Db, type: DocumentType, exceptDocumentId?: string): Promise<UsedNumber[]> {
  const reserved = await tx
    .select({ number: documentNumbers.number, date: documents.date })
    .from(documentNumbers)
    .innerJoin(documents, eq(documents.id, documentNumbers.documentId))
    .where(
      exceptDocumentId
        ? and(eq(documentNumbers.type, type), ne(documentNumbers.documentId, exceptDocumentId))
        : eq(documentNumbers.type, type),
    )
  const issued = await tx
    .select({ number: issuedNumbers.number })
    .from(issuedNumbers)
    .where(
      exceptDocumentId
        ? and(eq(issuedNumbers.type, type), or(isNull(issuedNumbers.documentId), ne(issuedNumbers.documentId, exceptDocumentId)))
        : eq(issuedNumbers.type, type),
    )
  const seen = new Set(reserved.map((row) => row.number))
  return [...reserved, ...issued.filter((row) => !seen.has(row.number))]
}

/** The document that consumed `number` (`null` = deleted document), or `undefined` if the number was never issued. */
async function issuedTo(tx: Db, type: DocumentType, number: string): Promise<{ documentId: string | null } | undefined> {
  const [row] = await tx
    .select({ documentId: issuedNumbers.documentId })
    .from(issuedNumbers)
    .where(and(eq(issuedNumbers.type, type), eq(issuedNumbers.number, number)))
  return row
}

/** Records the number of an exported document as consumed (idempotent; never deleted). */
export async function recordIssuedNumber(tx: Db, type: DocumentType, number: string, documentId: string): Promise<void> {
  await tx.insert(issuedNumbers).values({ type, number, documentId }).onConflictDoNothing()
}

/** Inserts the reservation; `false` if the number is already taken or was issued to another document. */
export async function tryReserve(tx: Db, type: DocumentType, number: string, documentId: string): Promise<boolean> {
  const issued = await issuedTo(tx, type, number)
  if (issued && issued.documentId !== documentId) return false
  const rows = await tx
    .insert(documentNumbers)
    .values({ type, number, documentId })
    .onConflictDoNothing()
    .returning({ number: documentNumbers.number })
  return rows.length > 0
}

export async function releaseReservation(tx: Db, documentId: string): Promise<void> {
  await tx.delete(documentNumbers).where(eq(documentNumbers.documentId, documentId))
}

const duplicateError = (type: DocumentType, number: string) =>
  new ServiceError('number_conflict', `Die Nummer ${number} ist bereits an einen anderen Beleg vergeben.`, {
    details: { type, number },
  })

const issuedError = (type: DocumentType, number: string) =>
  new ServiceError(
    'number_conflict',
    `Die Nummer ${number} wurde bereits für einen anderen (exportierten, inzwischen gelöschten oder umnummerierten) Beleg ausgestellt und wird nicht erneut vergeben.`,
    { details: { type, number, issued: true } },
  )

/** Reserves the next number of the type's number range for `date` (retries on conflicts). */
export async function reserveNextNumber(tx: Db, type: DocumentType, documentId: string, date: string): Promise<string> {
  await lockNumberRange(tx, type)
  const pattern = await getNumberPattern(tx, type)
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const used = await usedNumbers(tx, type)
    const candidate = nextDocumentNumber(pattern, used, date)
    if (await tryReserve(tx, type, candidate, documentId)) return candidate
  }
  throw new ServiceError('number_conflict', 'Es konnte keine freie Nummer vergeben werden. Bitte erneut versuchen.', {
    details: { type },
  })
}

/**
 * Reserves a manually chosen number for a document (moving an existing reservation). A number already reserved
 * by another document throws `number_conflict` – the one hard rule; all other hints come from the checks.
 */
export async function reserveManualNumber(tx: Db, params: { type: DocumentType; documentId: string; number: string }): Promise<void> {
  const { type, documentId, number } = params
  await lockNumberRange(tx, type)
  const issued = await issuedTo(tx, type, number)
  if (issued && issued.documentId !== documentId) throw issuedError(type, number)
  const [taken] = await tx
    .select({ documentId: documentNumbers.documentId })
    .from(documentNumbers)
    .where(and(eq(documentNumbers.type, type), eq(documentNumbers.number, number)))
  if (taken && taken.documentId !== documentId) throw duplicateError(type, number)
  if (taken) return // already reserved for this document
  await releaseReservation(tx, documentId)
  if (!(await tryReserve(tx, type, number, documentId))) throw duplicateError(type, number)
}

/** Next customer number of the `CUSTOMER` number range (call inside a transaction; takes the range lock). */
export async function nextCustomerNumber(tx: Db, now: Date): Promise<string> {
  await lockNumberRange(tx, 'CUSTOMER')
  const pattern = await getNumberPattern(tx, 'CUSTOMER')
  const rows = await tx.select({ number: customers.customerNumber }).from(customers).where(isNotNull(customers.customerNumber))
  return nextDocumentNumber(pattern, rows.map((row) => row.number), isoDateInTimeZone(now))
}
