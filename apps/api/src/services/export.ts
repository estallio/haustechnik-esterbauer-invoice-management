// Export (finalize): the explicit step that turns a draft into an issued document. Rendering the PDF happens
// outside of database locks, in three steps:
// 1. short transaction (row lock): permission + version check, checks (errors block: `export_blocked`, 422), invoice
//    date → export date if earlier (first export, info `DATE_SET_TO_EXPORT_DATE`), next number of the number range
//    if the document has none (reserved) – committed, so concurrent edits based on the old version fail (409),
// 2. render the PDF via the PDF service (bounded: `PdfServiceConfig.timeoutMs`, default 20 s; at most
//    `limiter.concurrency` renders at once, 503 `busy` when saturated),
// 3. short transaction: status DRAFT → SENT, first export time, number recorded as issued (`issued_numbers`, never
//    reissued), PDF stored (`document_exports`), audit log entry.
// If rendering fails, step 1 is compensated: number reservation released, date and version restored – no number is
// consumed, nothing changes. Exports of the same document are serialized within the process.
import { exportDateCheck, hasErrors, isoDateInTimeZone } from '@hte/shared'
import type { Check } from '@hte/shared'
import { createHash, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { documentExports, documents } from '../db/schema/index.ts'
import { appendAudit } from './audit.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { assertVersion, documentChecks, documentResult, findRow, toStored } from './documents.ts'
import type { NumberChange } from './documents.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { recordIssuedNumber, releaseReservation, reserveNextNumber } from './numbers.ts'
import { forbidden, isAgent } from './permissions.ts'
import { callPdfService, limiterOf } from './pdf.ts'
import type { RenderedPdf } from './pdf.ts'
import { ExportInputSchema } from './schemas.ts'
import type { DocumentResult, ExportInput, StoredDocument } from './schemas.ts'
import { getAppSettings, requireCompanySettings } from './settings.ts'

export interface ExportResult extends DocumentResult {
  pdf: RenderedPdf
}

/** REST path of the PDF of a document (exported: the stored PDF of the last export). */
export const pdfDownloadPath = (id: string) => `/api/documents/${id}/pdf`

/** Exports of the same document run one after another (in this process). */
const running = new Map<string, Promise<unknown>>()

async function serialized<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = running.get(id) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(task)
  running.set(id, current)
  try {
    return await current
  } finally {
    if (running.get(id) === current) running.delete(id)
  }
}

interface Prepared {
  stored: StoredDocument
  /** State before step 1, for the compensation. */
  before: { number: string | null; date: string; version: number; updatedAt: Date }
  /** Number reserved in step 1 (to release on failure). */
  reservedNumber: string | null
  numberChange?: NumberChange
  infoChecks: Check[]
}

export async function exportDocument(ctx: ServiceContext, id: string, input: ExportInput = {}): Promise<ExportResult> {
  const data = parseOrThrow(ExportInputSchema, input, 'Export')
  if (isAgent(ctx) && !(await getAppSettings(ctx)).agentsMayExport) {
    throw forbidden('Agents dürfen Belege nicht exportieren (Einstellung „agentsMayExport“ ist aus). Bitte in der App exportieren.')
  }
  return serialized(id, () => limiterOf(ctx).run(() => runExport(ctx, id, data.version)))
}

async function runExport(ctx: ServiceContext, id: string, expectedVersion: number | undefined): Promise<ExportResult> {
  const prepared = await prepare(ctx, id, expectedVersion)
  const company = await requireCompanySettings(ctx)
  let pdf: RenderedPdf
  try {
    // The limiter slot is already held by `exportDocument`.
    pdf = await callPdfService(ctx, prepared.stored, company)
  } catch (error) {
    await compensate(ctx, prepared).catch((compensationError: unknown) => {
      console.error(`Export ${id}: compensation failed`, compensationError)
    })
    throw error
  }
  return finish(ctx, prepared, pdf)
}

/** Step 1: checks, date, number – committed before rendering. */
async function prepare(ctx: ServiceContext, id: string, expectedVersion: number | undefined): Promise<Prepared> {
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    assertVersion(row, expectedVersion)
    if (isAgent(ctx) && (row.status !== 'DRAFT' || row.exportedAt !== null)) {
      throw forbidden('Agents dürfen nur nie exportierte Entwürfe exportieren.')
    }
    const infoChecks: Check[] = []
    const firstExport = row.exportedAt === null
    // Invoices: the date of issue is the export date if the draft date is earlier.
    const today = isoDateInTimeZone(nowOf(ctx))
    const date = firstExport && row.type === 'INVOICE' && row.date < today ? today : row.date
    if (date !== row.date) infoChecks.push(exportDateCheck(row.date, date))

    const blocking = await documentChecks(tx, { ...toStored(row), date })
    if (hasErrors(blocking)) {
      const errors = blocking.filter((check) => check.severity === 'error')
      throw new ServiceError(
        'export_blocked',
        `Export nicht möglich (${errors.length} Fehler): ${errors.map((check) => check.message).join(' ')}`,
        { checks: blocking, details: { documentId: id } },
      )
    }

    let number = row.number
    let reservedNumber: string | null = null
    if (number === null) {
      number = await reserveNextNumber(tx, row.type, id, date)
      reservedNumber = number
    }
    const before = { number: row.number, date: row.date, version: row.version, updatedAt: row.updatedAt }
    let stored = toStored(row)
    if (number !== row.number || date !== row.date) {
      const [updated] = await tx
        .update(documents)
        .set({ number, date, updatedAt: nowOf(ctx), version: row.version + 1 })
        .where(eq(documents.id, id))
        .returning()
      stored = toStored(updated!)
    }
    return { stored, before, reservedNumber, infoChecks, ...(reservedNumber ? { numberChange: { previousNumber: null } } : {}) }
  })
}

/** Step 3: mark as exported, record the number, store the PDF, audit log. */
async function finish(ctx: ServiceContext, prepared: Prepared, pdf: RenderedPdf): Promise<ExportResult> {
  const { stored: rendered } = prepared
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, rendered.id, { forUpdate: true })
    if (row.version !== rendered.version) {
      // Changed while rendering: the PDF doesn't match the stored document any more.
      throw new ServiceError(
        'version_conflict',
        'Der Beleg wurde während des Exports geändert. Bitte neu laden und erneut exportieren.',
        { details: { currentVersion: row.version } },
      )
    }
    const now = nowOf(ctx)
    const status = row.status === 'DRAFT' ? 'SENT' : row.status
    let stored = rendered
    if (status !== row.status || row.exportedAt === null) {
      const [updated] = await tx
        .update(documents)
        .set({ status, exportedAt: row.exportedAt ?? now, updatedAt: now, version: row.version + 1 })
        .where(and(eq(documents.id, row.id), eq(documents.version, row.version)))
        .returning()
      stored = toStored(updated!)
    }
    if (row.number) await recordIssuedNumber(tx, row.type, row.number, row.id)
    const sha256 = createHash('sha256').update(pdf.pdf).digest('hex')
    await tx.insert(documentExports).values({
      id: randomUUID(),
      documentId: row.id,
      number: row.number,
      filename: pdf.filename,
      pdf: pdf.pdf,
      sizeBytes: pdf.pdf.length,
      sha256,
      createdBy: ctx.userId,
      createdAt: now,
    })
    await appendAudit(tx, ctx, {
      action: 'export',
      documentId: row.id,
      documentType: row.type,
      number: row.number,
      details: { firstExport: row.exportedAt === null, sha256, sizeBytes: pdf.pdf.length, grossCents: row.grossCents },
    })
    const result = await documentResult(tx, stored, prepared.numberChange ? { numberChange: prepared.numberChange } : {})
    return { ...result, checks: [...prepared.infoChecks, ...result.checks], pdf }
  })
}

/** Rendering failed: undo step 1 (release the reserved number, restore date and version) – nothing is consumed. */
async function compensate(ctx: ServiceContext, prepared: Prepared): Promise<void> {
  const { stored, before, reservedNumber } = prepared
  if (stored.version === before.version) return // step 1 changed nothing
  await ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, stored.id, { forUpdate: true })
    if (row.version !== stored.version) return // edited meanwhile – leave it
    if (reservedNumber) await releaseReservation(tx, stored.id)
    await tx
      .update(documents)
      .set({ number: before.number, date: before.date, version: before.version, updatedAt: before.updatedAt })
      .where(eq(documents.id, stored.id))
  })
}
