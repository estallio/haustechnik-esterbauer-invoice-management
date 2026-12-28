// Customer (UA-Kunde / U-Kunden): overview, master data (editable), sites, documents, files.
import { ExternalLink, FilePlus2, Mail, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { isApiError } from '@/api/client'
import { useCustomer, useCustomerOverview, useDeleteCustomer, useDocumentList, useUpdateCustomer } from '@/api/queries'
import type { Customer, CustomerOverview } from '@/api/types'
import { LoadError, loadFailed } from '@/components/LoadError'
import type { LoadState } from '@/components/LoadError'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { documentTabTitle, useDocumentActions } from '@/features/documents/actions'
import { DocumentStatus, TypeTag, docTitle } from '@/features/documents/common'
import { formatDate, formatDateOf, formatMoney, oneLine } from '@/lib/format'
import { clearFormDraft, customerFormKey, openFormDraft, useFormDraft } from '@/workspace/formDrafts'
import { useTab } from '@/workspace/TabContext'
import { linkHandlers, openOnKey, openTarget, rowLink, WorkspaceLink } from '@/workspace/links'
import { workspaceStore } from '@/workspace/store'
import type { CustomerTab } from '@/workspace/targets'
import { CustomerFields, customerFormValues, fieldErrors, toCustomerInput } from './CustomerForm'
import { CustomerFiles } from './CustomerFiles'
import { SitesPanel } from './SitesPanel'
import { customerKind } from './common'
import { PageScroll } from '@/components/PageScroll'

const TAB_LABELS: Record<CustomerTab, string> = { overview: 'Übersicht', sites: 'Standorte', documents: 'Belege', files: 'Dateien' }

export { customerKind }

export function CustomerView({ id, tab, embedded = false }: { id: string; tab: CustomerTab; embedded?: boolean }) {
  const { tabId } = useTab()
  const customer = useCustomer(id)
  const overview = useCustomerOverview(id)
  const actions = useDocumentActions()
  const [localTab, setLocalTab] = useState<CustomerTab>(tab)
  const [deleting, setDeleting] = useState(false)
  const currentTab = embedded ? localTab : tab
  const c = customer.data

  useEffect(() => {
    if (!embedded && c) workspaceStore.getState().setTitle(tabId, `Kunde · ${c.name}`)
  }, [c, embedded, tabId])
  useEffect(() => setLocalTab('overview'), [id])
  const notFound = isApiError(customer.error) && customer.error.status === 404
  useEffect(() => {
    // Deleted meanwhile: there is nothing left to save the typed changes to.
    if (notFound) clearFormDraft(customerFormKey(id))
  }, [notFound, id])

  const setTab = (next: CustomerTab) => {
    if (embedded) setLocalTab(next)
    else workspaceStore.getState().updateTarget(tabId, next === 'overview' ? { page: 'customer', id } : { page: 'customer', id, tab: next })
  }

  if (customer.isLoading) return <div className="p-6 text-ink-3">Kunde wird geladen …</div>
  if (!c) {
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        {notFound ? (
          <div className="h text-lg">Diesen Kunden gibt es nicht mehr.</div>
        ) : (
          <LoadError title="Der Kunde konnte nicht geladen werden." query={customer} />
        )}
        {!embedded && <Button onClick={() => workspaceStore.getState().closeTab(tabId)}>Tab schließen</Button>}
      </div>
    )
  }

  const o = overview.data
  const counts: Partial<Record<CustomerTab, number>> = o ? { sites: o.sites.length, documents: o.offers.count + o.invoices.count } : {}
  const since = formatDateOf(c.createdAt).slice(-4)

  return (
    <PageScroll>
      <div className="ph pb-1.5">
        <div className="min-w-[260px] flex-1">
          <h1>{c.name}</h1>
          <div className="say mt-0.5">
            {[customerKind(c), c.customerNumber, oneLine(c.address), `seit ${since}`].filter(Boolean).join(' · ')}
          </div>
        </div>
        {embedded && (
          <Button {...linkHandlers({ page: 'customer', id: c.id }, { title: `Kunde · ${c.name}` })}>
            <ExternalLink aria-hidden="true" />
            In Tab öffnen
          </Button>
        )}
        <Button variant="primary" disabled={actions.busy} onClick={() => void actions.createNew('OFFER', { customerId: c.id })}>
          <Plus aria-hidden="true" />
          Neues Angebot
        </Button>
      </div>
      <div data-sticky>
        <div className="cb border-t-0" role="toolbar" aria-label="Befehle für Kunde">
          <span className="ctx">Kunde</span>
          <button
            type="button"
            className="cmd"
            onClick={() => {
              setTab('overview')
              openFormDraft(customerFormKey(c.id))
            }}
          >
            <Pencil />
            Bearbeiten
          </button>
          <button
            type="button"
            className="cmd"
            disabled={actions.busy}
            onClick={() => void actions.createNew('INVOICE', { customerId: c.id })}
          >
            <FilePlus2 />
            Neue Rechnung
          </button>
          {c.email && (
            <a className="cmd" href={`mailto:${c.email}`}>
              <Mail />
              E-Mail
            </a>
          )}
          <span className="flex-1" />
          <button type="button" className="cmd danger" onClick={() => setDeleting(true)}>
            <Trash2 />
            Löschen
          </button>
        </div>
        <div className="tabs" role="tablist" aria-label="Kundendetails">
          {(Object.keys(TAB_LABELS) as CustomerTab[]).map((key) => (
            <button key={key} type="button" role="tab" aria-selected={currentTab === key} onClick={() => setTab(key)}>
              {TAB_LABELS[key]}
              {counts[key] !== undefined && <span className="c">{counts[key]}</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="px-5 py-4">
        {currentTab === 'overview' && <Overview customer={c} overview={o} state={overview} />}
        {currentTab === 'sites' && <SitesPanel customerId={c.id} />}
        {currentTab === 'documents' && <CustomerDocuments customerId={c.id} />}
        {currentTab === 'files' && <CustomerFiles customerId={c.id} />}
      </div>
      <DeleteCustomerDialog
        customer={deleting ? c : null}
        documentCount={counts.documents ?? 0}
        onClose={(deleted) => {
          setDeleting(false)
          if (deleted) {
            const ws = workspaceStore.getState()
            if (embedded) ws.updateTarget(tabId, { page: 'customers' })
            else ws.closeTab(tabId)
          }
        }}
      />
    </PageScroll>
  )
}

function Overview({ customer, overview, state }: { customer: Customer; overview: CustomerOverview | undefined; state: LoadState }) {
  const inWork = overview?.recentDocuments.find((d) => d.status === 'DRAFT')
  return (
    <div className="@container flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-2.5 @[640px]:grid-cols-4">
        <div className="stat">
          <span className="say">Umsatz gesamt</span>
          <b>{overview ? formatMoney(overview.invoices.invoicedGrossCents) : '–'}</b>
        </div>
        <div className="stat">
          <span className="say">Offen</span>
          <b className={overview && overview.invoices.openGrossCents > 0 ? 'text-warn' : ''}>
            {overview ? formatMoney(overview.invoices.openGrossCents) : '–'}
          </b>
        </div>
        <div className={inWork ? 'stat border-brand-line! bg-brand-softer' : 'stat'}>
          <span className="say">In Arbeit</span>
          {inWork ? (
            <button
              type="button"
              className="truncate border-0 bg-transparent p-0 pt-[3px] text-left font-heading text-[15px] font-semibold"
              {...linkHandlers({ page: 'document', id: inWork.id }, { title: documentTabTitle(inWork) })}
            >
              {inWork.type === 'OFFER' ? 'Angebot' : 'Rechnung'} {inWork.number ?? '(Entwurf)'}
            </button>
          ) : (
            <b className="text-[15px]! text-ink-3">—</b>
          )}
        </div>
        <div className="stat">
          <span className="say">Belege</span>
          <b>{overview ? overview.offers.count + overview.invoices.count : '–'}</b>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-7 @[820px]:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <section aria-label="Letzte Belege">
          <div className="mb-1 flex items-center">
            <span className="sec">Letzte Belege</span>
          </div>
          {!overview ? (
            state.isError ? (
              <LoadError title="Umsatz und Belege konnten nicht geladen werden." query={state} />
            ) : (
              <div className="say py-2">Lädt …</div>
            )
          ) : overview.recentDocuments.length > 0 ? (
            <table className="list" aria-label="Letzte Belege des Kunden">
              <colgroup>
                <col />
                <col style={{ width: 120 }} />
                <col style={{ width: 150 }} />
              </colgroup>
              <tbody>
                {overview.recentDocuments.map((d) => (
                  <tr key={d.id} {...rowLink({ page: 'document', id: d.id }, documentTabTitle(d))}>
                    <td className="pl-3!">
                      <WorkspaceLink
                        className="block w-full truncate border-0 bg-transparent p-0 text-left font-semibold"
                        target={{ page: 'document', id: d.id }}
                        title={documentTabTitle(d)}
                      >
                        {docTitle(d)}
                      </WorkspaceLink>
                      <div className="sub">
                        {d.type === 'OFFER' ? 'Angebot' : 'Rechnung'} {d.number ?? '(Entwurf)'} · {formatDate(d.date)}
                      </div>
                    </td>
                    <td className="num">{formatMoney(d.totals.netCents)}</td>
                    <td>
                      <DocumentStatus doc={d} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="say py-2">Noch keine Belege.</div>
          )}
        </section>
        <section aria-label="Stammdaten" data-flash-key={`customer:${customer.id}`}>
          <MasterData customer={customer} />
        </section>
      </div>
    </div>
  )
}

function MasterData({ customer }: { customer: Customer }) {
  const update = useUpdateCustomer(customer.id)
  // The typed values survive switching tabs (see formDrafts).
  const key = customerFormKey(customer.id)
  const form = useFormDraft(key, customerFormValues(customer))

  if (form.open) {
    const values = form.values!
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          // The promise also settles when the tab was switched meanwhile; errors: toast and field messages.
          update.mutateAsync(toCustomerInput(values)).then(form.sending(), () => undefined)
        }}
      >
        <div className="flex items-center">
          <span className="sec">Stammdaten bearbeiten</span>
        </div>
        <CustomerFields
          values={values}
          onChange={form.setValues}
          errors={fieldErrors(update.error)}
          customerNumber={customer.customerNumber}
          idPrefix={`c-${customer.id}`}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={form.discard}>
            Abbrechen
          </Button>
          <Button type="submit" variant="primary" disabled={update.isPending || !values.name.trim()}>
            Speichern
          </Button>
        </div>
      </form>
    )
  }
  return (
    <>
      <div className="mb-1 flex items-center">
        <span className="sec">Stammdaten</span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" onClick={() => openFormDraft(key)}>
          Bearbeiten
        </Button>
      </div>
      <div className="dr">
        <span className="text-ink-3">Rechnungsadresse</span>
        <span className="text-right whitespace-pre-line">{customer.address || '—'}</span>
      </div>
      <div className="dr">
        <span className="text-ink-3">Kontakt</span>
        <span className="text-right">
          {[customer.phone, customer.email].filter(Boolean).map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
          {!customer.phone && !customer.email && '—'}
        </span>
      </div>
      <div className="dr">
        <span className="text-ink-3">Steuer</span>
        <span className="text-right">
          {customer.isBusiness ? `Unternehmen${customer.uid ? ` · UID ${customer.uid}` : ' · UID fehlt'}` : 'Privatkunde'}
        </span>
      </div>
      <div className="dr">
        <span className="text-ink-3">Kundennummer</span>
        <span>{customer.customerNumber ?? '—'}</span>
      </div>
      {customer.notes && (
        <div className="dr">
          <span className="text-ink-3">Notizen</span>
          <span className="text-right whitespace-pre-line">{customer.notes}</span>
        </div>
      )}
    </>
  )
}

function CustomerDocuments({ customerId }: { customerId: string }) {
  const list = useDocumentList({ customerId })
  const docs = list.data?.pages.flatMap((p) => p.items) ?? []
  const open = (d: (typeof docs)[number]) => openTarget({ page: 'document', id: d.id }, documentTabTitle(d))
  if (list.isLoading) return <div className="say">Lädt …</div>
  if (loadFailed(list)) return <LoadError title="Die Belege konnten nicht geladen werden." query={list} />
  if (docs.length === 0) return <div className="say">Noch keine Belege für diesen Kunden.</div>
  return (
    <>
      <table className="list" aria-label="Belege des Kunden">
        <colgroup>
          <col style={{ width: 100 }} />
          <col style={{ width: 96 }} />
          <col />
          <col style={{ width: 100 }} />
          <col style={{ width: 120 }} />
          <col style={{ width: 170 }} />
        </colgroup>
        <thead>
          <tr>
            <th>Art</th>
            <th>Nummer</th>
            <th>Betreff</th>
            <th>Datum</th>
            <th className="num">Netto</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => (
            <tr
              key={d.id}
              {...rowLink({ page: 'document', id: d.id }, documentTabTitle(d))}
              onKeyDown={(e) => !openOnKey(e, { page: 'document', id: d.id }, documentTabTitle(d)) && e.key === 'Enter' && open(d)}
              tabIndex={0}
            >
              <td>
                <TypeTag type={d.type} />
              </td>
              <td className="text-ink-3">{d.number ?? '—'}</td>
              <td>
                <WorkspaceLink
                  className="block w-full truncate border-0 bg-transparent p-0 text-left font-semibold"
                  target={{ page: 'document', id: d.id }}
                  title={documentTabTitle(d)}
                >
                  {docTitle(d)}
                </WorkspaceLink>
                {d.site && <div className="sub">{d.site.name}</div>}
              </td>
              <td className="text-ink-3">{formatDate(d.date)}</td>
              <td className="num">{formatMoney(d.totals.netCents)}</td>
              <td>
                <DocumentStatus doc={d} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.hasNextPage && (
        <div className="flex justify-center p-3">
          <Button variant="ghost" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            Weitere laden ({docs.length} von {list.data?.pages[0]?.total})
          </Button>
        </div>
      )}
    </>
  )
}

function DeleteCustomerDialog({
  customer,
  documentCount,
  onClose,
}: {
  customer: Customer | null
  documentCount: number
  onClose: (deleted: boolean) => void
}) {
  const remove = useDeleteCustomer()
  return (
    <AlertDialog open={customer !== null} onOpenChange={(o) => !o && onClose(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Kunden endgültig löschen?</AlertDialogTitle>
          <AlertDialogDescription>
            {customer?.name} wird mit Standorten und Dateien endgültig gelöscht.
            {documentCount > 0 ? ` Die ${documentCount} Belege bleiben erhalten (mit den Kundendaten von damals).` : ''}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Abbrechen</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={remove.isPending}
            onClick={(e) => {
              e.preventDefault()
              if (!customer) return
              remove.mutate(customer.id, {
                onSuccess: () => {
                  clearFormDraft(customerFormKey(customer.id))
                  onClose(true)
                },
              })
            }}
          >
            Endgültig löschen
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
