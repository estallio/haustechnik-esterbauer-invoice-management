// Issue (Rechnung ausstellen): the explicit step that generates the final PDF and freezes it (stored as a file of kind
// `issued_pdf`), assigning the next number if the document has none. A PDF preview (`pdf.ts`) is always possible and
// never issues anything. Rendering happens outside of database locks, in three steps:
// 1. short transaction (row lock): permission + version check, checks (errors block: `issue_blocked`, 422), invoice
//    date → issue date if earlier (first issue, info `DATE_SET_TO_ISSUE_DATE`), next number of the number range if the
//    document has none (reserved) – committed, so concurrent edits based on the old version fail (409),
// 2. render the PDF via the PDF service (bounded: `PdfServiceConfig.timeoutMs`, default 20 s; at most
//    `limiter.concurrency` renders at once, 503 `busy` when saturated),
// 3. short transaction: status DRAFT → SENT, first issue time, number recorded as issued (`issued_numbers`, never
//    reissued), PDF stored as file (`files`, kind `issued_pdf`), audit log entry.
// If step 2 or 3 fails, step 1 is compensated: the date is restored and the reserved number released – unless a higher
// number of the range was assigned meanwhile (releasing would leave a permanent gap): then the draft keeps its number and
// issuing it again uses that one. The version is never set back (optimistic locking): after a failed issue it may be
// higher than before, so clients reload the document. No compensation if the document was edited meanwhile (step 3:
// `version_conflict`); its number stays on it as well. Issuing again stores a new frozen PDF (the earlier ones are kept).
// Issues of the same document are serialized within the process.
import { hasErrors, hasHigherNumber, isoDateInTimeZone, issueDateCheck } from '@hte/shared'
import type { Check } from '@hte/shared'
import { and, eq } from 'drizzle-orm'
import { documents } from '../db/schema/index.ts'
import { appendAudit } from './audit.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { assertVersion, documentChecks, documentResult, findRow, toStored } from './documents.ts'
import type { NumberChange } from './documents.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { storeFile } from './files.ts'
import { lockNumberRange, recordIssuedNumber, releaseReservation, reserveNextNumber, usedNumbers } from './numbers.ts'
import { forbidden, isAgent } from './permissions.ts'
import { callPdfService, limiterOf } from './pdf.ts'
import type { RenderedPdf } from './pdf.ts'
import { IssueInputSchema } from './schemas.ts'
import type { DocumentResult, FileInfo, IssueInput, StoredDocument } from './schemas.ts'
import { getNumberPattern, requireCompanySettings } from './settings.ts'

export interface IssueResult extends DocumentResult {
  /** The frozen PDF (file of kind `issued_pdf`). */
  file: FileInfo
  /** Its content (for MCP, which embeds it). */
  pdf: RenderedPdf
}

/** Issues of the same document run one after another (in this process). */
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
  /** Number reserved in step 1 (released on failure unless a higher one was assigned meanwhile). */
  reservedNumber: string | null
  numberChange?: NumberChange
  infoChecks: Check[]
}

/** Issues a document (Rechnung ausstellen): final PDF frozen as file, number assigned if none. */
export async function issueDocument(ctx: ServiceContext, id: string, input: IssueInput = {}): Promise<IssueResult> {
  const data = parseOrThrow(IssueInputSchema, input, 'Ausstellen')
  return serialized(id, () => limiterOf(ctx).run(() => runIssue(ctx, id, data.version)))
}

async function runIssue(ctx: ServiceContext, id: string, expectedVersion: number | undefined): Promise<IssueResult> {
  const prepared = await prepare(ctx, id, expectedVersion)
  try {
    const company = await requireCompanySettings(ctx)
    // The limiter slot is already held by `issueDocument`.
    const pdf = await callPdfService(ctx, prepared.stored, company)
    return await finish(ctx, prepared, pdf)
  } catch (error) {
    // Edited meanwhile: the document now belongs to that edit – nothing to undo.
    if (!(error instanceof ServiceError && error.code === 'version_conflict')) {
      await compensate(ctx, prepared).catch((compensationError: unknown) => {
        console.error(`Issue ${id}: compensation failed`, compensationError)
      })
    }
    throw error
  }
}

/** Step 1: checks, date, number – committed before rendering. */
async function prepare(ctx: ServiceContext, id: string, expectedVersion: number | undefined): Promise<Prepared> {
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, id, { forUpdate: true })
    assertVersion(row, expectedVersion)
    if (isAgent(ctx) && (row.status !== 'DRAFT' || row.issuedAt !== null)) {
      throw forbidden('Agents dürfen nur nie ausgestellte Entwürfe ausstellen.')
    }
    const infoChecks: Check[] = []
    const firstIssue = row.issuedAt === null
    // Invoices: the date of issue is today if the draft date is earlier.
    const today = isoDateInTimeZone(nowOf(ctx))
    const date = firstIssue && row.type === 'INVOICE' && row.date < today ? today : row.date
    if (date !== row.date) infoChecks.push(issueDateCheck(row.date, date))

    const blocking = await documentChecks(tx, { ...toStored(row), date })
    if (hasErrors(blocking)) {
      const errors = blocking.filter((check) => check.severity === 'error')
      throw new ServiceError(
        'issue_blocked',
        `Ausstellen nicht möglich (${errors.length} Fehler): ${errors.map((check) => check.message).join(' ')}`,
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

/** Step 3: mark as issued, record the number, store the PDF as file, audit log. */
async function finish(ctx: ServiceContext, prepared: Prepared, pdf: RenderedPdf): Promise<IssueResult> {
  const { stored: rendered } = prepared
  return ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, rendered.id, { forUpdate: true })
    if (row.version !== rendered.version) {
      // Changed while rendering: the PDF doesn't match the stored document any more.
      throw new ServiceError(
        'version_conflict',
        'Der Beleg wurde während des Ausstellens geändert. Bitte neu laden und erneut ausstellen.',
        { details: { currentVersion: row.version } },
      )
    }
    const now = nowOf(ctx)
    const status = row.status === 'DRAFT' ? 'SENT' : row.status
    let stored = rendered
    if (status !== row.status || row.issuedAt === null) {
      const [updated] = await tx
        .update(documents)
        .set({ status, issuedAt: row.issuedAt ?? now, updatedAt: now, version: row.version + 1 })
        .where(and(eq(documents.id, row.id), eq(documents.version, row.version)))
        .returning()
      stored = toStored(updated!)
    }
    if (row.number) await recordIssuedNumber(tx, row.type, row.number, row.id)
    const file = await storeFile(ctx, tx, {
      kind: 'issued_pdf',
      owner: { documentId: row.id },
      filename: pdf.filename,
      contentType: 'application/pdf',
      data: pdf.pdf,
    })
    await appendAudit(tx, ctx, {
      action: 'issue',
      documentId: row.id,
      documentType: row.type,
      number: row.number,
      details: { firstIssue: row.issuedAt === null, fileId: file.id, sha256: file.sha256, sizeBytes: file.sizeBytes, grossCents: row.grossCents },
    })
    const result = await documentResult(tx, stored, prepared.numberChange ? { numberChange: prepared.numberChange } : {})
    return { ...result, checks: [...prepared.infoChecks, ...result.checks], file, pdf }
  })
}

/**
 * Rendering or finishing failed: undo step 1. The date is restored; the reserved number is released only if no higher one
 * was assigned meanwhile (checked under the range lock), otherwise the draft keeps it. The version keeps counting up.
 */
async function compensate(ctx: ServiceContext, prepared: Prepared): Promise<void> {
  const { stored, before, reservedNumber } = prepared
  if (stored.version === before.version) return // step 1 changed nothing
  await ctx.db.transaction(async (tx) => {
    const row = await findRow(tx, stored.id, { forUpdate: true })
    if (row.version !== stored.version) return // edited meanwhile – leave it
    let number = row.number
    if (reservedNumber) {
      await lockNumberRange(tx, row.type)
      const pattern = await getNumberPattern(tx, row.type)
      // `null` (the pattern was changed meanwhile): unknown – keep the number.
      if (hasHigherNumber(pattern, reservedNumber, await usedNumbers(tx, row.type, row.id)) === false) {
        await releaseReservation(tx, row.id)
        number = before.number
      }
    }
    await tx
      .update(documents)
      .set({ number, date: before.date, version: row.version + 1, updatedAt: number === before.number ? before.updatedAt : nowOf(ctx) })
      .where(eq(documents.id, stored.id))
  })
}
