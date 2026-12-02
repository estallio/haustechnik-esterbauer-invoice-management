import { DOCUMENT_TYPE_LABELS, formatDate, formatMoney } from '@hte/shared'
import type { DocumentSummary, StoredDocument, Warning } from '../../services/schemas.ts'

export const firstLine = (text: string) => text.split('\n')[0]?.trim() || '(ohne Name)'

export function documentLine(doc: Pick<DocumentSummary, 'id' | 'type' | 'number' | 'statusLabel' | 'date' | 'customer' | 'totals' | 'subject'>): string {
  const subject = doc.subject ? ` · ${doc.subject}` : ''
  return `${DOCUMENT_TYPE_LABELS[doc.type]} ${doc.number ?? '(Entwurf ohne Nummer)'} · ${doc.statusLabel} · ${formatDate(doc.date)} · ${firstLine(doc.customer.name)}${subject} · ${formatMoney(doc.totals.grossCents)} brutto [id: ${doc.id}]`
}

export function documentText(doc: StoredDocument): string {
  return documentLine(doc) + ` (Version ${doc.version})`
}

export function warningsText(warnings: readonly Warning[]): string {
  return warnings.length === 0 ? '' : `\nHinweise:\n${warnings.map((w) => `- ${w.message}`).join('\n')}`
}
