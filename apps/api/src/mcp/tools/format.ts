import { DOCUMENT_TYPE_LABELS, calculateDocumentTotals, formatDate, formatMoney, formatQuantity } from '@hte/shared'
import type { Alternative, Check } from '@hte/shared'
import type { DocumentSummary, StoredDocument } from '../../services/schemas.ts'

export const firstLine = (text: string) => text.split('\n')[0]?.trim() || '(ohne Name)'

export function documentLine(doc: Pick<DocumentSummary, 'id' | 'type' | 'number' | 'statusLabel' | 'date' | 'customer' | 'totals' | 'subject'>): string {
  const subject = doc.subject ? ` · ${doc.subject}` : ''
  return `${DOCUMENT_TYPE_LABELS[doc.type]} ${doc.number ?? '(Entwurf ohne Nummer)'} · ${doc.statusLabel} · ${formatDate(doc.date)} · ${firstLine(doc.customer.name)}${subject} · ${formatMoney(doc.totals.grossCents)} brutto [id: ${doc.id}]`
}

export function documentText(doc: StoredDocument): string {
  return documentLine(doc) + ` (Version ${doc.version})`
}

const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' / ')

const lineText = (line: Alternative, totalCents: number) =>
  `${firstLine(line.title)} · ${formatQuantity(line.quantity)} ${line.unit} × ${formatMoney(line.unitPriceCents)}` +
  (line.discountPercent ? ` − ${formatQuantity(line.discountPercent)} %` : '') +
  ` = ${formatMoney(totalCents)}` +
  (line.priceSource?.purchasePriceCents != null ? ` · EK ${formatMoney(line.priceSource.purchasePriceCents)}` : '') +
  ` [id: ${line.id}]` +
  (line.text.trim() ? `\n    ${oneLine(line.text)}` : '')

/**
 * The whole document as text. Many MCP clients (and our own assistant) hand only the text to the model, not the
 * structured result – so everything needed to compare offers or pick positions has to be in here.
 */
export function documentDetailText(doc: StoredDocument): string {
  const totals = calculateDocumentTotals(doc)
  const amounts = new Map(totals.positions.map((p) => [p.id, p]))
  const groups = new Map(totals.groups.map((g) => [g.id, g]))
  const head = [
    documentText(doc),
    `Kunde: ${oneLine(doc.customer.name)}${doc.customer.address ? `, ${oneLine(doc.customer.address)}` : ''}${doc.customerId ? ` [customerId: ${doc.customerId}]` : ''}`,
    doc.site ? `Standort: ${[doc.site.name, doc.site.address].filter(Boolean).map(oneLine).join(', ')}${doc.siteId ? ` [siteId: ${doc.siteId}]` : ''}` : '',
    doc.projectName ? `Projekt: ${oneLine(doc.projectName)}` : '',
  ]
  const items = doc.items.flatMap((item) => {
    if (item.type === 'GROUP') {
      const group = groups.get(item.id)
      return [`${group?.pos ?? ''} Gruppe „${firstLine(item.title)}“ = ${formatMoney(group?.subtotalCents ?? 0)} [id: ${item.id}]`]
    }
    const amount = amounts.get(item.id)
    return [
      `${amount?.pos ?? ''} ${lineText(item, amount?.lineTotalCents ?? 0)}`,
      ...item.alternatives.map((alternative, i) => `  Alternative ${amount?.alternatives[i]?.letter ?? ''} (zählt nicht zur Summe): ${lineText(alternative, amount?.alternatives[i]?.lineTotalCents ?? 0)}`),
    ]
  })
  const discount = totals.documentDiscountCents ? `, Rabatt ${formatQuantity(doc.discountPercent)} % (−${formatMoney(totals.documentDiscountCents)})` : ''
  return [
    ...head.filter(Boolean),
    items.length ? `Positionen:\n${items.join('\n')}` : 'Keine Positionen.',
    `Summe: Positionen ${formatMoney(totals.positionsSumCents)}${discount}, netto ${formatMoney(totals.netCents)}, USt. ${formatMoney(totals.vatCents)}, brutto ${formatMoney(totals.grossCents)}.`,
  ].join('\n')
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
