// Context pane „Details“ for a document: header, totals, counts, checks, history.
import { useDocument } from '@/api/queries'
import type { DocumentSummary } from '@/api/types'
import { Button } from '@/components/ui/button'
import { formatDate, formatDateTime, formatMoney } from '@/lib/format'
import { workspaceStore } from '@/workspace/store'
import { useUi } from '@/workspace/ui'
import { documentTabTitle } from './actions'
import { ChecksList, checksSummary } from './ChecksList'
import { DocumentStatus, docTitle } from './DocumentsPage'
import { Totals } from './DocumentView'

export function DocumentDetails({ id, showOpen }: { id: string; showOpen: boolean }) {
  const query = useDocument(id)
  const setContextTab = useUi((s) => s.setContextTab)
  const doc = query.data?.document
  if (query.isLoading) return <div className="say">Lädt …</div>
  if (!doc) return <div className="say">Beleg nicht gefunden.</div>
  const checks = query.data?.checks ?? []
  const groups = doc.items.filter((i) => i.type === 'GROUP').length
  const positions = doc.items.filter((i) => i.type === 'POSITION')
  const alternatives = positions.reduce((n, p) => n + (p.type === 'POSITION' ? p.alternatives.length : 0), 0)
  const counts = [
    groups ? `${groups} ${groups === 1 ? 'Gruppe' : 'Gruppen'}` : null,
    `${positions.length} ${positions.length === 1 ? 'Position' : 'Positionen'}`,
    alternatives ? `${alternatives} ${alternatives === 1 ? 'Alternative' : 'Alternativen'}` : null,
    doc.type === 'OFFER' && doc.validUntil ? `gültig bis ${formatDate(doc.validUntil)}` : null,
  ].filter(Boolean)

  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <div className="say flex flex-wrap items-center gap-x-2">
          <span>
            {doc.type === 'OFFER' ? 'Angebot' : 'Rechnung'} {doc.number ?? '(Entwurf)'}
          </span>
          <DocumentStatus doc={doc} />
        </div>
        <div className="h mt-0.5 text-[17px] leading-[1.3]">{docTitle(doc)}</div>
        <div className="say mt-0.5">
          {doc.customer.name}
          {doc.site ? ` · ${doc.site.name}` : ''}
        </div>
      </div>
      <div className="flex gap-2">
        {showOpen && (
          <Button
            variant="primary"
            className="flex-1"
            onClick={() => workspaceStore.getState().openTab({ page: 'document', id: doc.id }, { title: documentTabTitle(doc) })}
          >
            Öffnen
          </Button>
        )}
        <Button className={showOpen ? '' : 'flex-1'} onClick={() => setContextTab('preview')}>
          Vorschau
        </Button>
      </div>
      <Totals doc={doc} compact />
      <div className="say">{counts.join(' · ')}</div>
      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="sec flex items-center">
          Prüfungen<span className="ml-auto font-normal">{checksSummary(checks)}</span>
        </div>
        <ChecksList checks={checks} />
      </div>
      <div className="flex flex-col gap-1.5 border-t border-line pt-3">
        <div className="sec">Verlauf</div>
        {doc.issuedAt && (
          <div className="text-[12.5px]">
            <span className="st ok" /> Ausgestellt {formatDateTime(doc.issuedAt)}
          </div>
        )}
        <div className="text-[12.5px]">
          <span className="st draft" /> Zuletzt geändert {formatDateTime(doc.updatedAt)}
        </div>
        <div className="text-[12.5px]">
          <span className="st draft" /> Angelegt {formatDateTime(doc.createdAt)}
        </div>
      </div>
    </div>
  )
}

/** Several documents selected: count and sums. */
export function SelectionSummary({ docs }: { docs: DocumentSummary[] }) {
  const net = docs.reduce((sum, d) => sum + d.totals.netCents, 0)
  const gross = docs.reduce((sum, d) => sum + d.totals.grossCents, 0)
  return (
    <div className="flex flex-col gap-3">
      <div className="h text-[17px]">{docs.length} Belege ausgewählt</div>
      <div className="tot">
        <span className="text-ink-3">Netto</span>
        <span className="r">{formatMoney(net)}</span>
        <span className="font-semibold">Brutto</span>
        <span className="r font-semibold">{formatMoney(gross)}</span>
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px]">
        {docs.map((d) => (
          <li key={d.id} className="flex gap-2">
            <span className="truncate">
              {d.number ?? 'Entwurf'} · {docTitle(d)}
            </span>
            <span className="tnum ml-auto">{formatMoney(d.totals.netCents)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
