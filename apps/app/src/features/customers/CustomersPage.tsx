// U-Kunden: customer list (search, new) with the selected customer next to it. „In Tab öffnen“ gives it its own tab.
import { Plus, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useCreateCustomer, useCustomerList } from '@/api/queries'
import { LoadError, loadFailed } from '@/components/LoadError'
import { Button } from '@/components/ui/button'
import { placeOf } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { customerFormKey, useFormDirty } from '@/workspace/formDrafts'
import { linkHandlers, openTarget } from '@/workspace/links'
import { useTab } from '@/workspace/TabContext'
import { workspaceStore } from '@/workspace/store'
import type { AppTarget } from '@/workspace/targets'
import { CustomerDialog, customerFormValues, toCustomerInput } from './CustomerForm'
import { CustomerView } from './CustomerView'

export function CustomersPage({ target }: { target: Extract<AppTarget, { page: 'customers' }> }) {
  const { tabId } = useTab()
  const [search, setSearch] = useState(target.q ?? '')
  const debounced = useDebounced(search, 250)
  const customers = useCustomerList(debounced)
  const create = useCreateCustomer()
  const [creating, setCreating] = useState(false)
  const pushedQ = useRef(target.q ?? '')

  const update = (patch: Partial<Extract<AppTarget, { page: 'customers' }>>) => {
    const next = { ...target, ...patch }
    if (!next.q) delete next.q
    if (!next.id) delete next.id
    workspaceStore.getState().updateTarget(tabId, next)
  }

  useEffect(() => {
    if ((target.q ?? '') === debounced) return
    pushedQ.current = debounced
    update({ q: debounced || undefined })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the typed text settles
  }, [debounced])
  useEffect(() => {
    const q = target.q ?? ''
    if (q === pushedQ.current) return
    pushedQ.current = q
    setSearch(q)
  }, [target.q])

  const items = customers.data?.pages.flatMap((p) => p.items) ?? []
  const total = customers.data?.pages[0]?.total
  const selectedId = target.id ?? null

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex w-[290px] flex-none flex-col border-r border-line max-[1100px]:w-[240px]" aria-label="Kundenliste">
        <div className="flex flex-col gap-2.5 px-3 pt-3.5 pb-2">
          <div className="flex items-center">
            <h1 className="h m-0 text-[19px]">Kunden</h1>
            <span className="say ml-2">{total ?? ''}</span>
            <span className="flex-1" />
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" />
              Neu
            </Button>
          </div>
          <label className="srch h-8">
            <Search className="size-4 flex-none" aria-hidden="true" />
            <input
              type="search"
              placeholder="Name, Ort, Nummer, E-Mail"
              aria-label="Kunden suchen"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2.5" role="listbox" aria-label="Kunden">
          {items.map((c) => (
            <button
              key={c.id}
              type="button"
              role="option"
              aria-selected={c.id === selectedId}
              className={cn('ki', c.id === selectedId && 'a')}
              // click selects, double click / middle click / Ctrl/⌘ click open the customer in a tab (background for the latter)
              {...linkHandlers({ page: 'customer', id: c.id }, { title: `Kunde · ${c.name}`, onClick: () => update({ id: c.id }) })}
              onDoubleClick={() => openTarget({ page: 'customer', id: c.id }, `Kunde · ${c.name}`)}
            >
              <b className="truncate font-semibold">
                {c.name}
                <UnsavedMark customerId={c.id} />
              </b>
              <span className="say truncate">
                {[placeOf(c.address), c.customerNumber, c.isBusiness ? 'Firma' : null].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
          {customers.hasNextPage && (
            <div className="flex justify-center p-2">
              <Button variant="ghost" size="sm" disabled={customers.isFetchingNextPage} onClick={() => void customers.fetchNextPage()}>
                Weitere laden ({items.length} von {total})
              </Button>
            </div>
          )}
          {loadFailed(customers) && <LoadError className="p-3" title="Die Kunden konnten nicht geladen werden." query={customers} />}
          {customers.data && items.length === 0 && <div className="say p-3">{debounced ? 'Keine Treffer.' : 'Noch keine Kunden.'}</div>}
        </div>
      </section>
      <div className="flex min-w-0 flex-1 flex-col">
        {selectedId ? (
          <CustomerView id={selectedId} tab="overview" embedded />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-ink-3">
            <div className="h text-lg text-ink">Kunde auswählen</div>
            <div className="say">Doppelklick öffnet den Kunden in einem eigenen Tab.</div>
          </div>
        )}
      </div>
      {creating && (
        <CustomerDialog
          open
          title="Neuer Kunde"
          submitLabel="Anlegen"
          initial={customerFormValues()}
          pending={create.isPending}
          error={create.error}
          onClose={() => setCreating(false)}
          onSubmit={(values) =>
            create.mutate(toCustomerInput(values), {
              onSuccess: (customer) => {
                setCreating(false)
                update({ id: customer.id })
              },
            })
          }
        />
      )}
    </div>
  )
}

/** Dot next to a customer whose master data are being edited and not saved. */
function UnsavedMark({ customerId }: { customerId: string }) {
  if (!useFormDirty(customerFormKey(customerId))) return null
  return <span className="ml-1.5 inline-block size-1.5 rounded-full bg-brand align-middle" role="img" aria-label="ungespeichert" />
}
