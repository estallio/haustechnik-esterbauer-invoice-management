// U-Belege: list of offers and invoices with type filter, search, saved views, month groups („Zu erledigen“ on top),
// multi-select with sum, row actions; the selected document is shown in the context pane.
import { INVOICE_STATUS_LABELS, OFFER_STATUS_LABELS } from '@hte/shared'
import { ArrowRightToLine, ChevronDown, Copy, Eye, Filter, MoreHorizontal, Pencil, Plus, Search, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { useDocumentList, useUpdateDocument } from '@/api/queries'
import type { DocumentListParams } from '@/api/queries'
import type { DocumentSummary } from '@/api/types'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatMoney, formatShortDate, monthLabel, today } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { openOnKey, rowLink } from '@/workspace/links'
import { useTab } from '@/workspace/TabContext'
import { workspaceStore } from '@/workspace/store'
import { DOCUMENT_VIEW_LABELS } from '@/workspace/targets'
import type { DocumentsFilter } from '@/workspace/targets'
import { useUi } from '@/workspace/ui'
import { DeleteDocumentsDialog, documentTabTitle, useDocumentActions } from './actions'
import { DocumentStatus, TypeTag, docTitle, previewUrl } from './common'
import { openSendMailDialog } from './SendMailDialog'
import { VIEW_FILTERS, useTodoDocuments } from './views'
import { LoadError, loadFailed } from '@/components/LoadError'
import { PAGE_SCROLL_CLASS, usePageScroll } from '@/components/PageScroll'
import { Choice } from '@/components/ui/choice'
import { Checkbox } from '@/components/ui/checkbox'

type Row = { kind: 'group'; key: string; label: string; tone?: 'danger' } | { kind: 'doc'; doc: DocumentSummary }

const STATUS_OPTIONS = {
  OFFER: Object.entries(OFFER_STATUS_LABELS),
  INVOICE: Object.entries(INVOICE_STATUS_LABELS),
} as const

function yearRange(year: number | undefined): Pick<DocumentListParams, 'dateFrom' | 'dateTo'> {
  return year ? { dateFrom: `${year}-01-01`, dateTo: `${year}-12-31` } : {}
}

export function DocumentsPage({ filter }: { filter: DocumentsFilter }) {
  const scrollRef = usePageScroll()
  const { tabId } = useTab()
  const selection = useUi((s) => s.selection[tabId])
  const select = useUi((s) => s.select)
  const actions = useDocumentActions()
  const updateDocument = useUpdateDocument()
  const [toDelete, setToDelete] = useState<DocumentSummary[] | null>(null)
  const [search, setSearch] = useState(filter.q ?? '')
  const debounced = useDebounced(search, 300)
  const tableRef = useRef<HTMLTableElement>(null)

  const setFilter = (patch: Partial<DocumentsFilter>) => {
    const next: DocumentsFilter = { ...filter, ...patch }
    for (const key of Object.keys(next) as (keyof DocumentsFilter)[]) if (next[key] === undefined || next[key] === '') delete next[key]
    workspaceStore.getState().updateTarget(tabId, Object.keys(next).length ? { page: 'documents', filter: next } : { page: 'documents' })
  }

  // Search field → filter (debounced); filter changed elsewhere (assistant, URL) → search field.
  const pushedQ = useRef(filter.q ?? '')
  useEffect(() => {
    if ((filter.q ?? '') === debounced) return
    pushedQ.current = debounced
    setFilter({ q: debounced || undefined })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the typed text settles
  }, [debounced])
  useEffect(() => {
    const q = filter.q ?? ''
    if (q === pushedQ.current) return
    pushedQ.current = q
    setSearch(q)
  }, [filter.q])

  const view = filter.view
  const params: DocumentListParams = {
    type: filter.type ?? (view && view !== 'todo' ? VIEW_FILTERS[view].type : undefined),
    status: filter.status ?? (view && view !== 'todo' ? VIEW_FILTERS[view].status : undefined),
    customerId: filter.customerId,
    q: filter.q,
    ...yearRange(filter.year),
  }
  const list = useDocumentList(params, { enabled: view !== 'todo' })
  const todoForView = useTodoDocuments({ q: filter.q, type: filter.type })
  const todoAll = useTodoDocuments()
  const todoIds = useMemo(() => new Set(todoAll.items.map((d) => d.id)), [todoAll.items])

  const docs: DocumentSummary[] = useMemo(() => {
    let items = view === 'todo' ? todoForView.items : (list.data?.pages.flatMap((p) => p.items) ?? [])
    if (filter.ids) {
      const ids = new Set(filter.ids)
      items = items.filter((d) => ids.has(d.id))
    }
    return items
  }, [view, todoForView.items, list.data, filter.ids])
  // Certain documents only: the API has no filter for ids, so further pages are loaded until all of them are found.
  const { hasNextPage, isFetching, isError, fetchNextPage } = list
  const searching = view !== 'todo' && filter.ids !== undefined && docs.length < filter.ids.length && hasNextPage && !isError
  useEffect(() => {
    if (searching && !isFetching) void fetchNextPage()
  }, [searching, isFetching, fetchNextPage])
  const total = view === 'todo' || filter.ids ? docs.length : (list.data?.pages[0]?.total ?? 0)
  const loading = view === 'todo' ? todoForView.isLoading : list.isLoading || searching
  const failed = view === 'todo' ? todoForView.isError : loadFailed(list)

  const rows: Row[] = useMemo(() => {
    const out: Row[] = []
    if (view === 'todo') {
      if (failed && docs.length === 0) return out
      out.push({ kind: 'group', key: 'todo', label: `Zu erledigen · ${docs.length}`, tone: 'danger' })
      for (const doc of docs) out.push({ kind: 'doc', doc })
      return out
    }
    const urgent = view ? [] : docs.filter((d) => todoIds.has(d.id))
    if (urgent.length > 0) {
      out.push({ kind: 'group', key: 'todo', label: `Zu erledigen · ${urgent.length}`, tone: 'danger' })
      for (const doc of urgent) out.push({ kind: 'doc', doc })
    }
    let month = ''
    for (const doc of docs) {
      if (urgent.includes(doc)) continue
      const m = doc.date.slice(0, 7)
      if (m !== month) {
        month = m
        out.push({ kind: 'group', key: m, label: monthLabel(doc.date) })
      }
      out.push({ kind: 'doc', doc })
    }
    return out
  }, [docs, todoIds, view, failed])

  const visibleDocs = useMemo(() => rows.flatMap((r) => (r.kind === 'doc' ? [r.doc] : [])), [rows])
  const current = selection?.kind === 'documents' ? selection.currentId : null
  const checked = useMemo(() => (selection?.kind === 'documents' ? selection.ids : []), [selection])
  const checkedDocs = visibleDocs.filter((d) => checked.includes(d.id))
  // The context pane shows sums of the selection: keep its documents as fresh as the list (saved, changed elsewhere).
  useEffect(() => {
    if (selection?.kind !== 'documents' || !selection.docs) return
    const { docs: shown } = selection
    if (shown.length === checkedDocs.length && shown.every((d, i) => d === checkedDocs[i])) return
    select(tabId, { ...selection, docs: checkedDocs })
  })
  const targetDocs = checkedDocs.length > 0 ? checkedDocs : visibleDocs.filter((d) => d.id === current)
  const single = targetDocs.length === 1 ? targetDocs[0]! : null
  const sumCents = checkedDocs.reduce((sum, d) => sum + d.totals.netCents, 0)

  const setSelection = (currentId: string | null, ids: string[]) =>
    select(tabId, { kind: 'documents', currentId, ids, docs: visibleDocs.filter((d) => ids.includes(d.id)) })
  const toggle = (id: string) => setSelection(id, checked.includes(id) ? checked.filter((x) => x !== id) : [...checked, id])
  const open = (docsToOpen: DocumentSummary[]) => {
    for (const doc of docsToOpen)
      workspaceStore
        .getState()
        .openTab(
          { page: 'document', id: doc.id },
          { title: documentTabTitle(doc), background: docsToOpen.length > 1 && doc !== docsToOpen[docsToOpen.length - 1] },
        )
  }
  const setStatus = async (status: string) => {
    for (const doc of targetDocs) {
      if (doc.status === status) continue
      try {
        await updateDocument.mutateAsync({ id: doc.id, version: doc.version, status: status as DocumentSummary['status'] })
      } catch {
        // toast by the mutation cache
      }
    }
  }

  const onRowClick = (event: MouseEvent, doc: DocumentSummary) => {
    if (event.metaKey || event.ctrlKey) toggle(doc.id)
    else if (event.shiftKey && current) {
      const a = visibleDocs.findIndex((d) => d.id === current)
      const b = visibleDocs.findIndex((d) => d.id === doc.id)
      const range = visibleDocs.slice(Math.min(a, b), Math.max(a, b) + 1).map((d) => d.id)
      setSelection(doc.id, Array.from(new Set([...checked, ...range])))
    } else setSelection(doc.id, checked)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    // Only for the list itself: checkboxes and the context menu (its events bubble through React) have their own keys.
    if (event.target !== event.currentTarget) return
    const index = visibleDocs.findIndex((d) => d.id === current)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = visibleDocs[Math.max(0, Math.min(visibleDocs.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]
      if (next) {
        setSelection(next.id, checked)
        tableRef.current?.querySelector(`[data-doc-id="${next.id}"]`)?.scrollIntoView({ block: 'nearest' })
      }
    } else if (event.key === 'Enter' && index >= 0) {
      const doc = visibleDocs[index]!
      if (!openOnKey(event, { page: 'document', id: doc.id }, documentTabTitle(doc))) open([doc])
    } else if (event.key === ' ' && current) {
      event.preventDefault()
      toggle(current)
    } else if (event.key === 'Delete' && targetDocs.length > 0) setToDelete(targetDocs)
  }

  const allChecked = visibleDocs.length > 0 && visibleDocs.every((d) => checked.includes(d.id))
  const statusType = targetDocs.length > 0 && targetDocs.every((d) => d.type === targetDocs[0]!.type) ? targetDocs[0]!.type : null
  const filterCount = (filter.status ? 1 : 0) + (filter.year ? 1 : 0)

  return (
    <div ref={scrollRef} className={PAGE_SCROLL_CLASS}>
      <div className="ph">
        <h1>Angebote &amp; Rechnungen</h1>
        <div className="seg ml-2" role="group" aria-label="Art">
          {(
            [
              [undefined, 'Alle'],
              ['OFFER', 'Angebote'],
              ['INVOICE', 'Rechnungen'],
            ] as const
          ).map(([type, label]) => (
            <button key={label} type="button" aria-pressed={filter.type === type} onClick={() => setFilter({ type })}>
              {label}
            </button>
          ))}
        </div>
        <FilterPopover filter={filter} onChange={setFilter} count={filterCount} />
        <span className="flex-1" />
        <span className="inline-flex">
          <Button variant="primary" className="rounded-r-none" disabled={actions.busy} onClick={() => void actions.createNew('OFFER')}>
            <Plus aria-hidden="true" />
            Neues Angebot
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="primary" size="icon" className="rounded-l-none border-l-white/35" aria-label="Weitere neue Belege">
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void actions.createNew('OFFER')}>Neues Angebot</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void actions.createNew('INVOICE')}>Neue Rechnung</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>

      <div className="@container" data-sticky>
        <div className="cb" role="toolbar" aria-label="Befehle für die Auswahl">
          {checkedDocs.length > 0 ? (
            <span className="ctx tnum">
              {checkedDocs.length} ausgewählt · {formatMoney(sumCents)}
            </span>
          ) : (
            <span className="ctx idle">
              {loading ? 'Lädt …' : failed && total === 0 ? 'Nicht geladen' : `${total} ${total === 1 ? 'Beleg' : 'Belege'}`}
            </span>
          )}
          {view && (
            <span className="pill on mr-2 h-[26px]">
              {DOCUMENT_VIEW_LABELS[view]}
              <button
                type="button"
                className="-mr-1 grid size-4 place-items-center rounded-sm border-0 bg-transparent"
                aria-label="Ansicht entfernen"
                onClick={() => setFilter({ view: undefined })}
              >
                <X className="size-3" />
              </button>
            </span>
          )}
          {filter.customerId && (
            <span className="pill on mr-2 h-[26px]">
              Kunde
              <button
                type="button"
                className="-mr-1 grid size-4 place-items-center rounded-sm border-0 bg-transparent"
                aria-label="Kundenfilter entfernen"
                onClick={() => setFilter({ customerId: undefined })}
              >
                <X className="size-3" />
              </button>
            </span>
          )}
          {filter.ids && (
            <span className="pill on mr-2 h-[26px]">
              {filter.ids.length} ausgewählte Belege
              <button
                type="button"
                className="-mr-1 grid size-4 place-items-center rounded-sm border-0 bg-transparent"
                aria-label="Auswahl-Filter entfernen"
                onClick={() => setFilter({ ids: undefined })}
              >
                <X className="size-3" />
              </button>
            </span>
          )}
          <button type="button" className="cmd" title="Öffnen" disabled={targetDocs.length === 0} onClick={() => open(targetDocs)}>
            <Pencil />
            <span className="cl">Öffnen</span>
          </button>
          <button
            type="button"
            className="cmd"
            disabled={!single}
            onClick={() => single && window.open(previewUrl(single.id), '_blank', 'noopener')}
          >
            <Eye />
            <span className="@max-[960px]:sr-only">Vorschau</span>
          </button>
          <button
            type="button"
            className="cmd"
            disabled={!single || actions.busy}
            onClick={() => single && void actions.duplicate(single.id)}
          >
            <Copy />
            <span className="@max-[960px]:sr-only">Duplizieren</span>
          </button>
          <button
            type="button"
            className="cmd"
            title="Rechnung erstellen"
            disabled={!single || single.type !== 'OFFER' || actions.busy}
            onClick={() => single && void actions.createInvoice(single)}
          >
            <ArrowRightToLine />
            <span className="cl">Rechnung erstellen</span>
          </button>
          <span className="v" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="cmd" disabled={!statusType}>
                Status
                <ChevronDown className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel className="say">Status setzen</DropdownMenuLabel>
              {statusType &&
                STATUS_OPTIONS[statusType].map(([status, label]) => (
                  <DropdownMenuItem key={status} onSelect={() => void setStatus(status)}>
                    {label}
                  </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="cmd" aria-label="Weitere Befehle">
                <MoreHorizontal />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem
                onSelect={() =>
                  setSelection(
                    current,
                    visibleDocs.map((d) => d.id),
                  )
                }
              >
                Alle auswählen
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSelection(current, [])}>Auswahl aufheben</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem disabled={!single} onSelect={() => single && openSendMailDialog(single.id)}>
                Per E-Mail senden …
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="flex-1" />
          <label className="srch mr-1.5 h-[30px] max-w-[260px] min-w-[120px] flex-[1_1_150px]">
            <Search className="size-4 flex-none" aria-hidden="true" />
            <input
              type="search"
              placeholder="Belege durchsuchen"
              aria-label="Belege suchen"
              title="Nummer, Kunde, Betreff, Positionstexte"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="cmd danger"
            title="Löschen"
            disabled={targetDocs.length === 0}
            onClick={() => setToDelete(targetDocs)}
          >
            <Trash2 />
            <span className="cl">Löschen</span>
          </button>
        </div>
      </div>

      <div>
        <table ref={tableRef} className="list" aria-label="Angebote und Rechnungen" tabIndex={0} onKeyDown={onKeyDown}>
          <colgroup>
            <col style={{ width: 44 }} />
            <col style={{ width: 100 }} />
            <col style={{ width: 96 }} />
            <col />
            <col style={{ width: 92 }} />
            <col style={{ width: 124 }} />
            <col style={{ width: 176 }} />
          </colgroup>
          <thead>
            <tr>
              <th aria-label="Auswahl">
                <Checkbox
                  aria-label="Alle auswählen"
                  checked={allChecked}
                  onCheckedChange={() => setSelection(current, allChecked ? [] : visibleDocs.map((d) => d.id))}
                />
              </th>
              <th>Art</th>
              <th>Nummer</th>
              <th>Betreff · Kunde</th>
              <th>Datum</th>
              <th className="num">Netto</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) =>
              row.kind === 'group' ? (
                <tr key={`g-${row.key}`} className="gh">
                  <td />
                  <td colSpan={6} className={cn(row.tone === 'danger' && 'text-danger!')}>
                    {row.label}
                  </td>
                </tr>
              ) : (
                <DocumentRow
                  key={row.doc.id}
                  doc={row.doc}
                  current={row.doc.id === current}
                  checked={checked.includes(row.doc.id)}
                  onClick={(e) => onRowClick(e, row.doc)}
                  onToggle={() => toggle(row.doc.id)}
                  onOpen={() => open([row.doc])}
                  onDuplicate={() => void actions.duplicate(row.doc.id)}
                  onInvoice={() => void actions.createInvoice(row.doc)}
                  onDelete={() => setToDelete(checked.includes(row.doc.id) ? checkedDocs : [row.doc])}
                  onMark={() => setSelection(row.doc.id, checked)}
                />
              ),
            )}
          </tbody>
        </table>
        {failed && (
          <LoadError
            className="items-center px-5 py-10 text-center"
            title={visibleDocs.length > 0 ? 'Ein Teil der Belege konnte nicht geladen werden.' : 'Die Belege konnten nicht geladen werden.'}
            query={view === 'todo' ? todoForView : list}
          />
        )}
        {!loading && !failed && visibleDocs.length === 0 && (
          <div className="px-5 py-10 text-center text-ink-3">
            {filter.q || filter.view || filter.type || filter.ids || filterCount
              ? 'Keine Belege für diesen Filter.'
              : 'Noch keine Belege. Legen Sie ein Angebot an.'}
          </div>
        )}
        {view !== 'todo' && hasNextPage && !searching && (!filter.ids || isError) && (
          <div className="flex justify-center p-3">
            <Button variant="ghost" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              {filter.ids ? 'Weitere laden' : `Weitere laden (${visibleDocs.length} von ${total})`}
            </Button>
          </div>
        )}
      </div>
      <DeleteDocumentsDialog
        documents={toDelete}
        onClose={(ids) => {
          setToDelete(null)
          if (ids.length)
            setSelection(
              current && ids.includes(current) ? null : current,
              checked.filter((id) => !ids.includes(id)),
            )
        }}
      />
    </div>
  )
}

function DocumentRow({
  doc,
  current,
  checked,
  onClick,
  onToggle,
  onOpen,
  onDuplicate,
  onInvoice,
  onDelete,
  onMark,
}: {
  doc: DocumentSummary
  current: boolean
  checked: boolean
  onClick: (e: MouseEvent) => void
  onToggle: () => void
  onOpen: () => void
  onDuplicate: () => void
  onInvoice: () => void
  onDelete: () => void
  onMark: () => void
}) {
  const now = today()
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <tr
          data-doc-id={doc.id}
          className={cn((checked || current) && 's', current && 'cur')}
          aria-selected={checked}
          onClick={onClick}
          // Ctrl/⌘ click selects several rows here; the middle click opens the document in a background tab.
          {...rowLink({ page: 'document', id: doc.id }, documentTabTitle(doc))}
          onDoubleClick={onOpen}
          onContextMenu={() => {
            // Right-click marks the row as current (context pane), like a click.
            if (!current) onMark()
          }}
        >
          <td>
            <Checkbox
              aria-label={`${doc.number ?? 'Entwurf'} auswählen`}
              checked={checked}
              onClick={(e) => e.stopPropagation()}
              onCheckedChange={onToggle}
            />
          </td>
          <td>
            <TypeTag type={doc.type} />
          </td>
          <td className={cn(!current && 'text-ink-3')}>{doc.number ?? '—'}</td>
          <td>
            <div className="t">{docTitle(doc)}</div>
            <div className="sub">{docTitle(doc) !== doc.customer.name ? doc.customer.name || '—' : doc.site?.name || '\u00a0'}</div>
          </td>
          <td className="text-ink-3">{formatShortDate(doc.date, now)}</td>
          <td className="num">{formatMoney(doc.totals.netCents)}</td>
          <td>
            <DocumentStatus doc={doc} />
            {doc.changedAfterIssue && (
              <div className="sub text-warn" title="Inhalt nach dem Ausstellen geändert – das ausgestellte PDF zeigt den früheren Stand.">
                nach Ausstellung geändert
              </div>
            )}
          </td>
        </tr>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-56">
        <ContextMenuItem onSelect={onOpen}>
          <Pencil /> In Tab öffnen
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => window.open(previewUrl(doc.id), '_blank', 'noopener')}>
          <Eye /> PDF-Vorschau
        </ContextMenuItem>
        <ContextMenuItem onSelect={onDuplicate}>
          <Copy /> Duplizieren
        </ContextMenuItem>
        {doc.type === 'OFFER' && (
          <ContextMenuItem onSelect={onInvoice}>
            <ArrowRightToLine /> Rechnung erstellen
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 /> Löschen …
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function FilterPopover({
  filter,
  onChange,
  count,
}: {
  filter: DocumentsFilter
  onChange: (p: Partial<DocumentsFilter>) => void
  count: number
}) {
  const year = new Date().getFullYear()
  const years = [year + 1, year, year - 1, year - 2, year - 3]
  const statuses = filter.type
    ? STATUS_OPTIONS[filter.type]
    : Object.entries({ ...OFFER_STATUS_LABELS, ...INVOICE_STATUS_LABELS, SENT: 'Beim Kunden / Wartet auf Zahlung', DRAFT: 'In Arbeit' })
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={cn('pill', count > 0 && 'on')}>
          <Filter className="size-3.5" aria-hidden="true" />
          Filter{filter.year ? ` · ${filter.year}` : ''}
          {filter.status ? ` · ${statuses.find(([s]) => s === filter.status)?.[1] ?? filter.status}` : ''}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="flex w-72 flex-col gap-3">
        <div className="fld">
          <label className="lbl" htmlFor="flt-status">
            Status
          </label>
          <Choice
            id="flt-status"
            className="h-8 w-full rounded-md border border-line-2 bg-white px-2"
            value={filter.status ?? ''}
            onChange={(v) => onChange({ status: (v || undefined) as DocumentsFilter['status'], view: undefined })}
            options={[{ value: '', label: 'Alle' }, ...statuses.map(([status, label]) => ({ value: status as string, label }))]}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor="flt-year">
            Jahr
          </label>
          <Choice
            id="flt-year"
            className="h-8 w-full rounded-md border border-line-2 bg-white px-2"
            value={filter.year ? String(filter.year) : ''}
            onChange={(v) => onChange({ year: v ? Number(v) : undefined })}
            options={[{ value: '', label: 'Alle Jahre' }, ...years.map((y) => ({ value: String(y), label: String(y) }))]}
          />
        </div>
        {count > 0 && (
          <Button variant="ghost" size="sm" className="self-start" onClick={() => onChange({ status: undefined, year: undefined })}>
            Filter zurücksetzen
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
