// Import of the old app's export (Electron RxDB dump / Dexie export) via `importLegacyDump` of @hte/shared.
// Documents keep their IDs and numbers; a number that is already taken is reported and the document is
// imported without number. Documents whose ID already exists are skipped (re-import is idempotent); documents
// deleted in the old app are always skipped (deleting is permanent).
// Numbered documents of the old app were issued there: they are imported as exported (`exportedAt` = last change in
// the old app) and their numbers are recorded as consumed (`issued_numbers`, audit log `import`).
// `dryRun` runs the same import in a transaction that is rolled back. Admins only.
import { calculateDocumentTotals, importLegacyDump } from '@hte/shared'
import { eq } from 'drizzle-orm'
import { documents } from '../db/schema/index.ts'
import { appendAudit } from './audit.ts'
import type { ServiceContext } from './context.ts'
import { documentRowValues } from './documents.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { lockNumberRange, recordIssuedNumber, tryReserve } from './numbers.ts'
import { requireAdmin } from './permissions.ts'
import { LegacyImportInputSchema } from './schemas.ts'
import type { LegacyImportInput, LegacyImportReport } from './schemas.ts'

class DryRunRollback extends Error {
  constructor(readonly report: LegacyImportReport) {
    super('dry run')
  }
}

export async function importLegacyDocuments(ctx: ServiceContext, input: LegacyImportInput): Promise<LegacyImportReport> {
  requireAdmin(ctx, 'Altdaten importieren')
  const data = parseOrThrow(LegacyImportInputSchema, input, 'Import')
  let parsed: ReturnType<typeof importLegacyDump>
  try {
    parsed = importLegacyDump(data.dump, { now: nowIso(ctx) })
  } catch (error) {
    throw new ServiceError('validation_error', `Import nicht möglich: ${(error as Error).message}`, { cause: error })
  }
  const report: LegacyImportReport = {
    format: parsed.format,
    dryRun: data.dryRun,
    total: parsed.documents.length + parsed.skipped.length,
    imported: [],
    numberConflicts: [],
    skipped: [...parsed.skipped],
  }

  try {
    await ctx.db.transaction(async (tx) => {
      await lockNumberRange(tx, 'OFFER')
      await lockNumberRange(tx, 'INVOICE')
      for (const [index, entry] of parsed.documents.entries()) {
        const { document, legacyId } = entry
        const warnings = [...entry.warnings]
        const [existing] = await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, document.id))
        if (existing) {
          report.skipped.push({ index, legacyId, number: document.number, reason: `Beleg ${document.id} ist bereits vorhanden.` })
          continue
        }
        await tx.insert(documents).values({
          id: document.id,
          ...documentRowValues({ ...document, number: null }),
          customerId: null,
          createdBy: ctx.userId,
          version: 1,
        })
        let number = document.number
        if (number && !(await tryReserve(tx, document.type, number, document.id))) {
          let message = `Die Nummer ${number} ist bereits vergeben – Beleg ohne Nummer übernommen.`
          if (document.type === 'INVOICE' && document.status !== 'DRAFT') {
            // Without number it is not issued: invoice status SENT/PAID/CANCELLED requires the export.
            await tx.update(documents).set({ status: 'DRAFT' }).where(eq(documents.id, document.id))
            message += ' Status „In Arbeit“ (Rechnung ohne Nummer gilt nicht als ausgestellt).'
          }
          report.numberConflicts.push({ legacyId, id: document.id, type: document.type, number, message })
          warnings.push(message)
          number = null
        }
        if (number) {
          const issued = document.status !== 'DRAFT'
          await tx
            .update(documents)
            .set({ number, ...(issued ? { exportedAt: new Date(document.updatedAt) } : {}) })
            .where(eq(documents.id, document.id))
          if (issued) {
            await recordIssuedNumber(tx, document.type, number, document.id)
            await appendAudit(tx, ctx, { action: 'import', documentId: document.id, documentType: document.type, number, details: { legacyId } })
          }
        }
        report.imported.push({
          legacyId,
          id: document.id,
          type: document.type,
          number,
          grossCents: calculateDocumentTotals(document).grossCents,
          warnings,
        })
      }
      if (data.dryRun) throw new DryRunRollback(report)
    })
  } catch (error) {
    if (error instanceof DryRunRollback) return error.report
    throw error
  }
  return report
}

const nowIso = (ctx: ServiceContext) => (ctx.now ? ctx.now() : new Date()).toISOString()
