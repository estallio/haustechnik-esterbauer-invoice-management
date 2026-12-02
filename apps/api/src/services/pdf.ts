// PDF: builds the Typst template input from a document and the company settings and calls the PDF
// render service (apps/pdf, `POST /render` with `{ data, company }`). Renders are bounded (timeout, concurrency).
// Exported documents: the PDF of the last export is stored (`document_exports`) and served instead of a new render.
import { DOCUMENT_TYPE_LABELS, toTypstData } from '@hte/shared'
import type { Company } from '@hte/shared'
import { desc, eq } from 'drizzle-orm'
import { documentExports } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { getDocument, toDomainDocument } from './documents.ts'
import { ServiceError } from './errors.ts'
import { defaultRenderLimiter } from './limiter.ts'
import type { RenderLimiter } from './limiter.ts'
import type { StoredDocument } from './schemas.ts'
import { requireCompanySettings } from './settings.ts'

export interface RenderedPdf {
  pdf: Uint8Array<ArrayBuffer>
  /** Suggested file name, e.g. `Rechnung_2027-018.pdf`. */
  filename: string
}

export interface DocumentPdf extends RenderedPdf {
  /** `stored` = PDF of the last export, `preview` = rendered from the current state. */
  source: 'stored' | 'preview'
  /** Time of the stored export (`null` for previews). */
  exportedAt: string | null
}

export const DEFAULT_PDF_TIMEOUT_MS = 20_000

export function pdfFilename(type: 'OFFER' | 'INVOICE', number: string | null): string {
  const name = `${DOCUMENT_TYPE_LABELS[type]}_${number ?? 'Entwurf'}`
  return `${name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.pdf`
}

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
 * Renders the current state of a document (preview; drafts without number print no number). Not blocked by
 * checks – use `exportDocument` to finalize. Errors: `not_found`, `company_not_configured`, `pdf_service_error`, `busy`.
 */
export async function renderDocumentPdf(ctx: ServiceContext, id: string): Promise<RenderedPdf> {
  const stored = await getDocument(ctx, id)
  const company = await requireCompanySettings(ctx)
  return renderPdf(ctx, stored, company)
}

/** The PDF of the last export of a document, or `null` if it was never exported (or exported before PDFs were stored). */
export async function storedPdf(ctx: Pick<ServiceContext, 'db'>, id: string): Promise<DocumentPdf | null> {
  const [row] = await ctx.db
    .select()
    .from(documentExports)
    .where(eq(documentExports.documentId, id))
    .orderBy(desc(documentExports.createdAt))
    .limit(1)
  if (!row) return null
  return { pdf: new Uint8Array(row.pdf), filename: row.filename, source: 'stored', exportedAt: row.createdAt.toISOString() }
}

/**
 * PDF of a document: for exported documents the stored PDF of the last export (exactly what was issued), otherwise –
 * or with `preview: true` – a new render of the current state.
 */
export async function getDocumentPdf(ctx: ServiceContext, id: string, options: { preview?: boolean } = {}): Promise<DocumentPdf> {
  const stored = await getDocument(ctx, id)
  if (!options.preview && stored.exportedAt) {
    const pdf = await storedPdf(ctx, id)
    if (pdf) return pdf
  }
  const company = await requireCompanySettings(ctx)
  return { ...(await renderPdf(ctx, stored, company)), source: 'preview', exportedAt: null }
}

/** Calls the PDF service for a document, bounded by the render limiter. Errors: `pdf_service_error`, `busy`. */
export async function renderPdf(ctx: ServiceContext, stored: StoredDocument, company: Company): Promise<RenderedPdf> {
  return limiterOf(ctx).run(() => callPdfService(ctx, stored, company))
}

/** One call of the PDF service with timeout (no limiter – the caller holds a slot). Errors: `pdf_service_error`. */
export async function callPdfService(ctx: ServiceContext, stored: StoredDocument, company: Company): Promise<RenderedPdf> {
  const input = toTypstData(toDomainDocument(stored), company)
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
