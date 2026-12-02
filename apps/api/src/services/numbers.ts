// Number reservation in `document_numbers`. All functions must run inside a transaction: they take a
// per-type advisory lock (serializes number assignment) and rely on the (type, number) primary key as the
// final guard against duplicates.
import { checkNumberChange, nextDocumentNumber } from '@hte/shared'
import type { DocumentType, NumberWarning, UsedNumber } from '@hte/shared'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { documentNumbers, documents } from '../db/schema/index.ts'
import { ServiceError } from './errors.ts'
import { getNumberPattern } from './settings.ts'

const MAX_ATTEMPTS = 5

/** Serializes number assignment per document type until the end of the transaction. */
export async function lockNumberRange(tx: Db, type: DocumentType): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`document_numbers:${type}`}))`)
}

/** All reserved numbers of a type (incl. soft-deleted documents), with document date. */
export async function usedNumbers(tx: Db, type: DocumentType, exceptDocumentId?: string): Promise<UsedNumber[]> {
  const rows = await tx
    .select({ number: documentNumbers.number, date: documents.date })
    .from(documentNumbers)
    .innerJoin(documents, eq(documents.id, documentNumbers.documentId))
    .where(
      exceptDocumentId
        ? and(eq(documentNumbers.type, type), ne(documentNumbers.documentId, exceptDocumentId))
        : eq(documentNumbers.type, type),
    )
  return rows
}

/** Inserts the reservation; `false` if the number is already taken. */
export async function tryReserve(tx: Db, type: DocumentType, number: string, documentId: string): Promise<boolean> {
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
 * Reserves a manually chosen number for a document (moving an existing reservation). Returns the hints of
 * `checkNumberChange`; a number already reserved by another document throws `number_conflict`.
 */
export async function reserveManualNumber(
  tx: Db,
  params: { type: DocumentType; documentId: string; number: string; previousNumber: string | null; date: string },
): Promise<NumberWarning[]> {
  const { type, documentId, number, previousNumber, date } = params
  await lockNumberRange(tx, type)
  const pattern = await getNumberPattern(tx, type)
  const used = await usedNumbers(tx, type, documentId)
  const warnings = checkNumberChange({ pattern, number, previousNumber, date, usedNumbers: used })
  if (warnings.some((warning) => warning.code === 'DUPLICATE')) throw duplicateError(type, number)
  await releaseReservation(tx, documentId)
  if (!(await tryReserve(tx, type, number, documentId))) throw duplicateError(type, number)
  return warnings
}
