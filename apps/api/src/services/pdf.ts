// PDF: builds the Typst template input from a document and the company settings and calls the PDF render service
// (apps/pdf, `POST /render` with `{ data, company }`). Renders are bounded (timeout, concurrency).
// Two clearly separate things:
// - preview (`renderPreviewPdf`): the current state, for any document at any time; never issues, never stores,
// - issued PDF (`getIssuedPdf`): the frozen PDF stored when the document was issued (`issue.ts`, `files`).
import { DOCUMENT_TYPE_LABELS, toTypstData } from '@hte/shared'
import type { Company } from '@hte/shared'
import type { ServiceContext } from './context.ts'
import { getDocument, toDomainDocument } from './documents.ts'
import { ServiceError } from './errors.ts'
import { latestIssuedPdf, readFileContent } from './files.ts'
import { defaultRenderLimiter } from './limiter.ts'
import type { RenderLimiter } from './limiter.ts'
import type { FileInfo, StoredDocument } from './schemas.ts'
import { requireCompanySettings } from './settings.ts'

export interface RenderedPdf {
  pdf: Uint8Array<ArrayBuffer>
  /** Suggested file name, e.g. `Rechnung_2027-018.pdf` (previews: `…_Vorschau.pdf`). */
  filename: string
}

export const DEFAULT_PDF_TIMEOUT_MS = 20_000

export function pdfFilename(type: 'OFFER' | 'INVOICE', number: string | null, options: { preview?: boolean } = {}): string {
  const name = `${DOCUMENT_TYPE_LABELS[type]}_${number ?? 'Entwurf'}${options.preview ? '_Vorschau' : ''}`
  return `${name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.pdf`
}

/** REST path of the preview PDF (current state, never issues). */
export const previewPdfPath = (id: string) => `/api/documents/${id}/preview.pdf`
/** REST path of the issued (frozen) PDF. */
export const issuedPdfPath = (id: string) => `/api/documents/${id}/pdf`

export const limiterOf = (ctx: Pick<ServiceContext, 'pdf'>): RenderLimiter => ctx.pdf?.limiter ?? defaultRenderLimiter

async function upstreamMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { message?: unknown }
    if (typeof body.message === 'string') return body.message
  } catch {
    // not JSON
  }
  return `HTTP ${response.status}`
}

/**
 * PDF preview of the current state of any document (drafts without number print no number). Not blocked by checks,
 * changes nothing and is never an issue – use `issueDocument` for that. As long as the document was never issued, the
 * PDF is marked “Entwurf”. Errors: `not_found`, `company_not_configured`,
 * `pdf_service_error`, `busy`.
 */
export async function renderPreviewPdf(ctx: ServiceContext, id: string): Promise<RenderedPdf> {
  const stored = await getDocument(ctx, id)
  const company = await requireCompanySettings(ctx)
  const pdf = await renderPdf(ctx, stored, company, { preview: stored.issuedAt === null })
  return { ...pdf, filename: pdfFilename(stored.type, stored.number, { preview: true }) }
}

/**
 * The frozen PDF of the latest issue of a document. `not_found` if the document was never issued (or was imported
 * as issued without PDF) – a preview is available at `previewPdfPath`.
 */
export async function getIssuedPdf(ctx: ServiceContext, id: string): Promise<RenderedPdf & { file: FileInfo }> {
  const stored = await getDocument(ctx, id)
  const row = await latestIssuedPdf(ctx.db, id)
  if (!row) {
    const why = stored.issuedAt ? 'Für diesen Beleg ist kein ausgestelltes PDF gespeichert (z. B. importiert).' : 'Der Beleg wurde noch nicht ausgestellt.'
    throw new ServiceError('not_found', `${why} Eine Vorschau gibt es unter ${previewPdfPath(id)}.`, {
      details: { documentId: id, issued: stored.issuedAt !== null, previewPath: previewPdfPath(id) },
    })
  }
  const { file, content } = await readFileContent(ctx, row.id)
  return { pdf: content, filename: file.filename, file }
}

/** Calls the PDF service for a document, bounded by the render limiter. Errors: `pdf_service_error`, `busy`. */
export async function renderPdf(
  ctx: ServiceContext,
  stored: StoredDocument,
  company: Company,
  options: { preview?: boolean } = {},
): Promise<RenderedPdf> {
  return limiterOf(ctx).run(() => callPdfService(ctx, stored, company, options))
}

/**
 * One call of the PDF service with timeout (no limiter – the caller holds a slot). `options.preview` prints “Entwurf”
 * (issuing never sets it). Errors: `pdf_service_error`.
 */
export async function callPdfService(
  ctx: ServiceContext,
  stored: StoredDocument,
  company: Company,
  options: { preview?: boolean } = {},
): Promise<RenderedPdf> {
  const input = toTypstData(toDomainDocument(stored), company, options)
  if (!ctx.pdf?.url) {
    throw new ServiceError('pdf_service_error', 'Der PDF-Dienst ist nicht konfiguriert (PDF_SERVICE_URL).')
  }
  const doFetch = ctx.pdf.fetch ?? fetch
  const url = `${ctx.pdf.url.replace(/\/$/, '')}/render`
  const timeoutMs = ctx.pdf.timeoutMs ?? DEFAULT_PDF_TIMEOUT_MS
  const signal = AbortSignal.timeout(timeoutMs)
  let response: Response
  let pdf: Uint8Array<ArrayBuffer>
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    })
    if (!response.ok) {
      throw new ServiceError('pdf_service_error', `PDF-Erstellung fehlgeschlagen: ${await upstreamMessage(response)}`, {
        details: { status: response.status },
      })
    }
    pdf = new Uint8Array(await response.arrayBuffer())
  } catch (error) {
    if (error instanceof ServiceError) throw error
    if (signal.aborted) {
      throw new ServiceError('pdf_service_error', `Die PDF-Erstellung hat zu lange gedauert (über ${Math.round(timeoutMs / 1000)} s).`, {
        cause: error,
        details: { timeoutMs },
      })
    }
    throw new ServiceError('pdf_service_error', 'Der PDF-Dienst ist nicht erreichbar.', { cause: error })
  }
  if (pdf.length < 5 || new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') {
    throw new ServiceError('pdf_service_error', 'Der PDF-Dienst hat kein PDF geliefert.')
  }
  return { pdf, filename: pdfFilename(stored.type, stored.number) }
}
