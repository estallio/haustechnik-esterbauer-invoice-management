// Context pane „Details“ for a customer.
import { isApiError } from '@/api/client'
import { useCustomer, useCustomerOverview } from '@/api/queries'
import { LoadError, loadFailed } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import { documentTabTitle } from '@/features/documents/actions'
import { DocumentStatus } from '@/features/documents/common'
import { formatDateTime, formatMoney } from '@/lib/format'
import { linkHandlers } from '@/workspace/links'
import { customerKind } from './common'

export function CustomerSummary({ id }: { id: string }) {
  const customer = useCustomer(id)
  const overview = useCustomerOverview(id)
  const c = customer.data
  const o = overview.data
  if (customer.isLoading) return <div className="say">Lädt …</div>
  if (!c) {
    if (isApiError(customer.error) && customer.error.status === 404) return <div className="say">Kunde nicht gefunden.</div>
    return <LoadError title="Der Kunde konnte nicht geladen werden." query={customer} />
  }
  return (
    <div className="flex flex-col gap-3.5">
      <div>
        <div className="say">
          {customerKind(c)} · {c.customerNumber ?? 'ohne Nummer'}
        </div>
        <div className="h mt-0.5 text-[17px] leading-[1.3]">{c.name}</div>
        {c.address && <div className="say mt-0.5 whitespace-pre-line">{c.address}</div>}
      </div>
      {(c.phone || c.email) && (
        <div className="text-[12.5px]">
          {c.phone && <div>{c.phone}</div>}
          {c.email && (
            <a className="text-brand-strong" href={`mailto:${c.email}`}>
              {c.email}
            </a>
          )}
        </div>
      )}
      {loadFailed(overview) && <LoadError title="Umsätze und Standorte konnten nicht geladen werden." query={overview} />}
      {o && (
        <div className="tot text-[12.5px]">
          <span className="text-ink-3">Verrechnet (brutto)</span>
          <span className="r">{formatMoney(o.invoices.invoicedGrossCents)}</span>
          <span className="text-ink-3">Bezahlt</span>
          <span className="r">{formatMoney(o.invoices.paidGrossCents)}</span>
          <span className="font-semibold">Offen</span>
          <span className={o.invoices.openGrossCents > 0 ? 'r font-semibold text-warn' : 'r font-semibold'}>
            {formatMoney(o.invoices.openGrossCents)}
          </span>
          <span className="text-ink-3">Angebote beim Kunden</span>
          <span className="r">{formatMoney(o.offers.openGrossCents)}</span>
        </div>
      )}
      {o && o.openInvoices.length > 0 && (
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <div className="sec">Offene Rechnungen</div>
          {o.openInvoices.map((d) => (
            <button
              key={d.id}
              type="button"
              className="flex items-center gap-2 rounded-md border-0 bg-transparent px-1 py-1 text-left text-[12.5px] hover:bg-hover"
              {...linkHandlers({ page: 'document', id: d.id }, { title: documentTabTitle(d) })}
            >
              <span className="truncate">{d.number ?? 'Entwurf'}</span>
              <DocumentStatus doc={d} />
              <span className="tnum ml-auto">{formatMoney(d.totals.grossCents)}</span>
            </button>
          ))}
        </div>
      )}
      {o && (
        <div className="flex flex-col gap-1 border-t border-line pt-3 text-[12.5px]">
          <div className="sec">Standorte</div>
          {o.sites.length === 0 && <div className="say">Keine</div>}
          {o.sites.map((s) => (
            <div key={s.id}>
              <b className="font-semibold">{s.name}</b>
              {s.address && <span className="text-ink-3"> · {s.address.replace(/\n/g, ', ')}</span>}
            </div>
          ))}
          <div className="say mt-2">Letzte Aktivität {formatDateTime(o.lastActivityAt)}</div>
        </div>
      )}
      <Button variant="primary" {...linkHandlers({ page: 'customer', id: c.id }, { title: `Kunde · ${c.name}` })}>
        Kunde öffnen
      </Button>
    </div>
  )
}
