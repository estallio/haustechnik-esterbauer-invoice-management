import { DOCUMENT_TYPE_LABELS, formatDate, formatMoney } from '@hte/shared'
import type { Check } from '@hte/shared'
import type { DocumentSummary, StoredDocument } from '../../services/schemas.ts'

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

/** Numbers as compact ranges: „2027-003, 2027-005 bis 2027-009“ (consecutive runs of 3+ are collapsed). */
export function numberRangesText(numbers: readonly string[], sequence: (number: string) => number | null): string {
  const parts: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length >= 3) parts.push(`${run[0]} bis ${run[run.length - 1]}`)
    else parts.push(...run)
    run = []
  }
  for (const number of numbers) {
    const previous = run[run.length - 1]
    const prevSeq = previous === undefined ? null : sequence(previous)
    const seq = sequence(number)
    if (previous !== undefined && (prevSeq === null || seq === null || seq !== prevSeq + 1)) flush()
    run.push(number)
  }
  flush()
  return parts.join(', ')
}
