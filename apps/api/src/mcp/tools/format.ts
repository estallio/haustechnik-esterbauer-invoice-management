import { DOCUMENT_TYPE_LABELS, formatDate, formatMoney } from '@hte/shared'
import type { Check } from '@hte/shared'
import type { DocumentSummary, OfferInvoicing, StoredDocument } from '../../services/schemas.ts'

export const firstLine = (text: string) => text.split('\n')[0]?.trim() || '(ohne Name)'

export function documentLine(doc: Pick<DocumentSummary, 'id' | 'type' | 'number' | 'statusLabel' | 'date' | 'customer' | 'totals' | 'subject'>): string {
  const subject = doc.subject ? ` · ${doc.subject}` : ''
  return `${DOCUMENT_TYPE_LABELS[doc.type]} ${doc.number ?? '(Entwurf ohne Nummer)'} · ${doc.statusLabel} · ${formatDate(doc.date)} · ${firstLine(doc.customer.name)}${subject} · ${formatMoney(doc.totals.grossCents)} brutto [id: ${doc.id}]`
}

export function documentText(doc: StoredDocument): string {
  return documentLine(doc) + ` (Version ${doc.version})`
}

const SEVERITY_LABELS: Record<Check['severity'], string> = { error: 'Fehler', warning: 'Warnung', info: 'Hinweis' }

/** Checks as text for the agent (errors first); empty string without checks. */
export function checksText(checks: readonly Check[]): string {
  if (checks.length === 0) return ''
  const order: Check['severity'][] = ['error', 'warning', 'info']
  const sorted = [...checks].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity))
  return `\nPrüfungen:\n${sorted.map((check) => `- ${SEVERITY_LABELS[check.severity]}: ${check.message} [${check.code}]`).join('\n')}`
}

/** Invoices of an offer and the amount invoiced, as text. */
export function invoicingText(invoicing: OfferInvoicing | null): string {
  if (!invoicing || invoicing.invoices.length === 0) return ''
  const lines = invoicing.invoices.map(
    (invoice) =>
      `- Rechnung ${invoice.number ?? '(Entwurf ohne Nummer)'} · ${invoice.statusLabel} · ${formatMoney(invoice.grossCents)} brutto [id: ${invoice.id}]`,
  )
  return `\nVerrechnet: ${formatMoney(invoicing.invoicedGrossCents)} von ${formatMoney(invoicing.offerGrossCents)} brutto (offen ${formatMoney(invoicing.remainingGrossCents)}):\n${lines.join('\n')}`
}
