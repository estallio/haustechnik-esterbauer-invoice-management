// Small document helpers shared by the list, the tabs and the context pane (kept out of the page chunks).
import { effectiveVatRate, formatPercent } from '@hte/shared'
import type { ServicePeriod } from '@hte/shared'
import type { DocumentSummary, StoredDocument } from '@/api/types'
import { documentState } from '@/lib/documentState'
import { formatDate, formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'

export function previewUrl(id: string) {
  return `/api/documents/${encodeURIComponent(id)}/preview.pdf`
}

export function DocumentStatus({ doc }: { doc: Pick<DocumentSummary, 'type' | 'status' | 'statusLabel' | 'date' | 'issuedAt'> }) {
  const state = documentState(doc)
  return <span className={cn('st', state.tone)}>{state.label}</span>
}

export function TypeTag({ type }: { type: 'OFFER' | 'INVOICE' }) {
  return type === 'OFFER' ? <span className="tag br">Angebot</span> : <span className="tag">Rechnung</span>
}

const GENERIC_HEADLINES = new Set(['', 'angebot', 'rechnung'])

/** Title of a document in lists: subject, project, a specific headline, else the customer. */
export const docTitle = (doc: Pick<DocumentSummary, 'subject' | 'projectName' | 'customer'> & { headline?: string }) =>
  doc.subject ||
  doc.projectName ||
  (doc.headline && !GENERIC_HEADLINES.has(doc.headline.trim().toLowerCase()) ? doc.headline : '') ||
  doc.customer.name ||
  'Ohne Betreff'

export function servicePeriodText(period: ServicePeriod | null): string {
  if (!period) return '—'
  switch (period.kind) {
    case 'DATE':
      return formatDate(period.date)
    case 'RANGE':
      return `${formatDate(period.from)} – ${formatDate(period.to)}`
    case 'TEXT':
      return period.text
  }
}

/** Totals block (stored totals or live totals of the editor). */
export function Totals({
  doc,
  totals,
  compact = false,
}: {
  doc: Pick<StoredDocument, 'discountPercent' | 'vatRate' | 'reverseCharge'>
  totals: Pick<StoredDocument['totals'], 'positionsSumCents' | 'discountCents' | 'netCents' | 'vatCents' | 'grossCents'>
  compact?: boolean
}) {
  const t = totals
  const vatRate = effectiveVatRate(doc)
  return (
    <div className={compact ? 'tot sm text-[12.5px]' : 'tot ml-auto w-[340px] max-w-full'}>
      {(t.discountCents !== 0 || compact) && (
        <>
          <span className="text-ink-3">Positionen</span>
          <span className="r">{formatMoney(t.positionsSumCents)}</span>
        </>
      )}
      {t.discountCents !== 0 && (
        <>
          <span className="text-ok">Rabatt {formatPercent(doc.discountPercent)} %</span>
          <span className="r text-ok">{formatMoney(-t.discountCents)}</span>
        </>
      )}
      <span className="text-ink-3">Netto</span>
      <span className="r">{formatMoney(t.netCents)}</span>
      <span className="text-ink-3">USt. {formatPercent(vatRate)} %</span>
      <span className="r">{formatMoney(t.vatCents)}</span>
      <span className="font-semibold">Gesamt</span>
      <span className="r font-semibold">{formatMoney(t.grossCents)}</span>
    </div>
  )
}
