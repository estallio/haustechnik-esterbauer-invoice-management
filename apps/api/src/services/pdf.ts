// PDF: builds the Typst template input from a document and the company settings and calls the PDF
// render service (apps/pdf, `POST /render` with `{ data, company }`).
import { DOCUMENT_TYPE_LABELS, toTypstData } from '@hte/shared'
import type { Company } from '@hte/shared'
import type { ServiceContext } from './context.ts'
import { getDocument, toDomainDocument } from './documents.ts'
import { ServiceError } from './errors.ts'
import type { StoredDocument } from './schemas.ts'
import { requireCompanySettings } from './settings.ts'

export interface RenderedPdf {
  pdf: Uint8Array<ArrayBuffer>
  /** Suggested file name, e.g. `Rechnung_2027-018.pdf`. */
  filename: string
}

const DEFAULT_TIMEOUT_MS = 60_000

export function pdfFilename(type: 'OFFER' | 'INVOICE', number: string | null): string {
  const name = `${DOCUMENT_TYPE_LABELS[type]}_${number ?? 'Entwurf'}`
  return `${name.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.pdf`
}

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
 * checks – use `exportDocument` to finalize. Errors: `not_found`, `company_not_configured`, `pdf_service_error`.
 */
export async function renderDocumentPdf(ctx: ServiceContext, id: string): Promise<RenderedPdf> {
  const stored = await getDocument(ctx, id)
  const company = await requireCompanySettings(ctx)
  return renderPdf(ctx, stored, company)
}

/** Calls the PDF service for a document. Errors: `pdf_service_error`. */
export async function renderPdf(ctx: ServiceContext, stored: StoredDocument, company: Company): Promise<RenderedPdf> {
  const input = toTypstData(toDomainDocument(stored), company)
  if (!ctx.pdf?.url) {
    throw new ServiceError('pdf_service_error', 'Der PDF-Dienst ist nicht konfiguriert (PDF_SERVICE_URL).')
  }
  const doFetch = ctx.pdf.fetch ?? fetch
  const url = `${ctx.pdf.url.replace(/\/$/, '')}/render`
  let response: Response
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(ctx.pdf.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    })
  } catch (error) {
    throw new ServiceError('pdf_service_error', 'Der PDF-Dienst ist nicht erreichbar.', { cause: error })
  }
  if (!response.ok) {
    throw new ServiceError('pdf_service_error', `PDF-Erstellung fehlgeschlagen: ${await upstreamMessage(response)}`, {
      details: { status: response.status },
    })
  }
  const pdf = new Uint8Array(await response.arrayBuffer())
  if (pdf.length < 5 || new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') {
    throw new ServiceError('pdf_service_error', 'Der PDF-Dienst hat kein PDF geliefert.')
  }
  return { pdf, filename: pdfFilename(stored.type, stored.number) }
}
