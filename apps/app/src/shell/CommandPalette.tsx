// Strg/⌘ K: search documents, customers and articles, run commands, jump to areas (shadcn Command / cmdk).
import { useQuery } from '@tanstack/react-query'
import { FilePlus2, FileText, Package, Plus, SlidersHorizontal, User, Users } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '@/api/client'
import { useMe } from '@/api/queries'
import type { Customer, DocumentListResult, Paged } from '@/api/types'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@/components/ui/command'
import { documentTabTitle, useDocumentActions } from '@/features/documents/actions'
import { docTitle } from '@/features/documents/DocumentsPage'
import { formatMoney } from '@/lib/format'
import { useDebounced } from '@/lib/useDebounced'
import { workspaceStore } from '@/workspace/store'
import { DOCUMENT_VIEWS, DOCUMENT_VIEW_LABELS } from '@/workspace/targets'
import type { AppTarget } from '@/workspace/targets'
import { useUi } from '@/workspace/ui'

interface Command {
  id: string
  label: string
  icon: ReactNode
  keywords?: string
  run: () => void
}

export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen)
  const setOpen = useUi((s) => s.setPaletteOpen)
  const me = useMe()
  const actions = useDocumentActions()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 200)
  const searching = q.length >= 2

  const documents = useQuery({
    queryKey: ['palette', 'documents', q],
    queryFn: ({ signal }) => api.get<DocumentListResult>('/api/documents', { q, limit: 8 }, signal),
    enabled: open && searching,
    meta: { silent: true },
  })
  const customers = useQuery({
    queryKey: ['palette', 'customers', q],
    queryFn: ({ signal }) => api.get<Paged<Customer>>('/api/customers', { q, limit: 6 }, signal),
    enabled: open && searching,
    meta: { silent: true },
  })

  const close = () => {
    setOpen(false)
    setText('')
  }
  const go = (target: AppTarget) => {
    workspaceStore.getState().navigate(target)
    close()
  }

  const commands: Command[] = [
    { id: 'new-offer', label: 'Neues Angebot', icon: <Plus />, keywords: 'anlegen erstellen', run: () => void actions.createNew('OFFER') },
    {
      id: 'new-invoice',
      label: 'Neue Rechnung',
      icon: <FilePlus2 />,
      keywords: 'anlegen erstellen',
      run: () => void actions.createNew('INVOICE'),
    },
    {
      id: 'go-documents',
      label: 'Angebote & Rechnungen',
      icon: <FileText />,
      keywords: 'belege liste',
      run: () => go({ page: 'documents' }),
    },
    ...DOCUMENT_VIEWS.map((view) => ({
      id: `view-${view}`,
      label: `Ansicht: ${DOCUMENT_VIEW_LABELS[view]}`,
      icon: <FileText />,
      run: () => go({ page: 'documents', filter: { view } }),
    })),
    { id: 'go-customers', label: 'Kunden', icon: <Users />, run: () => go({ page: 'customers' }) },
    { id: 'go-catalog', label: 'Artikel & Kataloge', icon: <Package />, keywords: 'katalog datanorm', run: () => go({ page: 'catalog' }) },
    ...(me.data?.role === 'admin'
      ? [
          {
            id: 'go-settings',
            label: 'Einstellungen',
            icon: <SlidersHorizontal />,
            keywords: 'firma nummernkreise',
            run: () => go({ page: 'settings' }),
          },
        ]
      : []),
  ]
  const needle = text.trim().toLowerCase()
  const visibleCommands = needle ? commands.filter((c) => `${c.label} ${c.keywords ?? ''}`.toLowerCase().includes(needle)) : commands

  return (
    <CommandDialog
      open={open}
      onOpenChange={(o) => (o ? setOpen(true) : close())}
      title="Suchen oder Befehl"
      description="Belege, Kunden und Artikel suchen oder einen Befehl ausführen"
      className="top-[18%] translate-y-0 sm:max-w-[640px]"
      showCloseButton={false}
    >
      <CommandInput placeholder="Suchen oder Befehl eingeben …" value={text} onValueChange={setText} />
      {/* Filtering happens here and on the server (shouldFilter is off on the dialog's Command). */}
      <CommandList className="max-h-[420px]">
        <CommandEmpty>{searching && (documents.isFetching || customers.isFetching) ? 'Sucht …' : 'Nichts gefunden.'}</CommandEmpty>
        {searching && (documents.data?.items.length ?? 0) > 0 && (
          <CommandGroup heading="Belege">
            {documents.data!.items.map((d) => (
              <CommandItem
                key={d.id}
                value={`doc-${d.id}`}
                onSelect={() => {
                  workspaceStore.getState().openTab({ page: 'document', id: d.id }, { title: documentTabTitle(d) })
                  close()
                }}
              >
                <FileText />
                <span className="truncate">
                  {d.type === 'OFFER' ? 'Angebot' : 'Rechnung'} {d.number ?? '(Entwurf)'} · {docTitle(d)}
                </span>
                <span className="tnum ml-auto pl-4 text-[12px] text-ink-3">{formatMoney(d.totals.netCents)}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {searching && (customers.data?.items.length ?? 0) > 0 && (
          <CommandGroup heading="Kunden">
            {customers.data!.items.map((c) => (
              <CommandItem
                key={c.id}
                value={`customer-${c.id}`}
                onSelect={() => {
                  workspaceStore.getState().openTab({ page: 'customer', id: c.id }, { title: `Kunde · ${c.name}` })
                  close()
                }}
              >
                <User />
                <span className="truncate">{c.name}</span>
                <span className="ml-auto pl-4 text-[12px] text-ink-3">{c.customerNumber}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {searching && (
          <CommandGroup heading="Kataloge">
            <CommandItem value="catalog-search" onSelect={() => go({ page: 'catalog', q })}>
              <Package />
              Artikel suchen: „{q}“
            </CommandItem>
            <CommandItem value="documents-search" onSelect={() => go({ page: 'documents', filter: { q } })}>
              <FileText />
              Alle Belege mit „{q}“
            </CommandItem>
          </CommandGroup>
        )}
        {searching && visibleCommands.length > 0 && <CommandSeparator />}
        {visibleCommands.length > 0 && (
          <CommandGroup heading="Befehle">
            {visibleCommands.map((c) => (
              <CommandItem
                key={c.id}
                value={c.id}
                onSelect={() => {
                  c.run()
                  close()
                }}
              >
                {c.icon}
                {c.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  )
}
