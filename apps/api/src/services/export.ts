// Export (finalize): the explicit step that turns a draft into an issued document. In one transaction it
// 1. runs the checks – checks with severity `error` block the export (`export_blocked`, 422, with the checks),
// 2. assigns the next number of the number range if the document has none (reserved in the same transaction;
//    invoices get their number here by default, offers already on create),
// 3. sets the status DRAFT → SENT („Beim Kunden“ / „Wartet auf Zahlung“) and stores the first export time,
// 4. renders the PDF via the PDF service.
// If rendering fails, everything is rolled back: no number is used up, nothing changes.
import { hasErrors } from '@hte/shared'
import { eq } from 'drizzle-orm'
import { documents } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { assertVersion, documentChecks, documentResult, findRow, toStored } from './documents.ts'
import type { NumberChange } from './documents.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { reserveNextNumber } from './numbers.ts'
import { renderPdf } from './pdf.ts'
import type { RenderedPdf } from './pdf.ts'
import { ExportInputSchema } from './schemas.ts'
import type { DocumentResult, ExportInput } from './schemas.ts'
import { getCompanySettings } from './settings.ts'

export interface ExportResult extends DocumentResult {
  pdf: RenderedPdf
}

/** REST path that renders the PDF of a document again. */
export const pdfDownloadPath = (id: string) => `/api/documents/${id}/pdf`

export async function exportDocument(ctx: ServiceContext, id: string, input: ExportInput = {}): Promise<ExportResult> {
  const data = parseOrThrow(ExportInputSchema, input, 'Export')
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    assertVersion(row, data.version)
    const before = toStored(row)
    const blocking = await documentChecks(tx, before)
    if (hasErrors(blocking)) {
      const errors = blocking.filter((check) => check.severity === 'error')
      throw new ServiceError(
        'export_blocked',
        `Export nicht möglich (${errors.length} Fehler): ${errors.map((check) => check.message).join(' ')}`,
        { checks: blocking, details: { documentId: id } },
      )
    }
    const company = (await getCompanySettings({ db: tx }))! // checked above (COMPANY_MISSING)

    let numberChange: NumberChange | undefined
    let number = row.number
    if (number === null) {
      number = await reserveNextNumber(tx, row.type, id, row.date)
      numberChange = { previousNumber: null }
    }
    const status = row.status === 'DRAFT' ? 'SENT' : row.status
    const now = nowOf(ctx)
    let stored = before
    if (number !== row.number || status !== row.status || row.exportedAt === null) {
      const [updated] = await tx
        .update(documents)
        .set({ number, status, exportedAt: row.exportedAt ?? now, updatedAt: now, version: row.version + 1 })
        .where(eq(documents.id, id))
        .returning()
      stored = toStored(updated!)
    }
    const pdf = await renderPdf(ctx, stored, company)
    return { ...(await documentResult(tx, stored, numberChange ? { numberChange } : {})), pdf }
  })
}
