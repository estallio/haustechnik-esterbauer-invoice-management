// Strg/⌘ K: search documents, customers and articles, run commands, jump to areas (shadcn Command / cmdk).
// Like links: Ctrl/⌘ Enter, Ctrl/⌘ click or a middle click open a result in a background tab (the palette stays open
// for the next one), with Shift in the foreground.
import { useQuery } from '@tanstack/react-query'
import { FilePlus2, FileText, Package, Plus, SlidersHorizontal, User, Users } from 'lucide-react'
import { useRef, useState } from 'react'
import type { MouseEvent, ReactNode } from 'react'
import { toast } from 'sonner'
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
import { docTitle } from '@/features/documents/common'
import { formatMoney } from '@/lib/format'
import { useDebounced } from '@/lib/useDebounced'
import { openInNewTab, openIntent } from '@/workspace/links'
import type { OpenIntent } from '@/workspace/links'
import { workspaceStore } from '@/workspace/store'
import { DOCUMENT_VIEWS, DOCUMENT_VIEW_LABELS } from '@/workspace/targets'
import type { AppTarget } from '@/workspace/targets'
import { useUi } from '@/workspace/ui'

interface Command {
  id: string
  label: string
  icon: ReactNode
  keywords?: string
  /** Commands that show a page (a new tab with Ctrl/⌘ Enter or a middle click). */
  target?: AppTarget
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

  // cmdk's onSelect has no event: the modifiers of the Enter key or click that selects are remembered just before.
  const intent = useRef<OpenIntent>('default')
  const remember = (event: { button?: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    intent.current = openIntent(event)
  }
  /** Opens a target in a new tab (background: palette stays open, with a short confirmation). */
  const openNew = (target: AppTarget, mode: OpenIntent, title?: string) => {
    openInNewTab(target, { title, foreground: mode === 'foreground' })
    if (mode === 'foreground') close()
    else toast('Im Hintergrund geöffnet', { description: title ?? undefined, duration: 2000 })
  }
  /** Props of a result that opens `target`: `run` is the normal action (Enter, click). */
  const targetItem = (target: AppTarget, run: () => void, title?: string) => ({
    onSelect: () => {
      const mode = intent.current
      intent.current = 'default'
      if (mode === 'default') run()
      else openNew(target, mode, title)
    },
    onClickCapture: (e: MouseEvent) => remember(e),
    onMouseDown: (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault()
    },
    onAuxClick: (e: MouseEvent) => {
      if (e.button !== 1) return
      e.preventDefault()
      openNew(target, openIntent(e), title)
    },
  })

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
      target: { page: 'documents' },
      run: () => go({ page: 'documents' }),
    },
    ...DOCUMENT_VIEWS.map((view) => ({
      id: `view-${view}`,
      label: `Ansicht: ${DOCUMENT_VIEW_LABELS[view]}`,
      icon: <FileText />,
      target: { page: 'documents', filter: { view } } as AppTarget,
      run: () => go({ page: 'documents', filter: { view } }),
    })),
    { id: 'go-customers', label: 'Kunden', icon: <Users />, target: { page: 'customers' }, run: () => go({ page: 'customers' }) },
    {
      id: 'go-catalog',
      label: 'Artikel & Kataloge',
      icon: <Package />,
      keywords: 'katalog datanorm',
      target: { page: 'catalog' },
      run: () => go({ page: 'catalog' }),
    },
    ...(me.data?.role === 'admin'
      ? [
          {
            id: 'go-settings',
            label: 'Einstellungen',
            icon: <SlidersHorizontal />,
            keywords: 'firma nummernkreise',
            target: { page: 'settings' } as AppTarget,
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
      <CommandInput
        placeholder="Suchen oder Befehl eingeben …"
        value={text}
        onValueChange={setText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') remember(e)
        }}
      />
      {/* Filtering happens here and on the server (shouldFilter is off on the dialog's Command). */}
      <CommandList className="max-h-[420px]">
        <CommandEmpty>{searching && (documents.isFetching || customers.isFetching) ? 'Sucht …' : 'Nichts gefunden.'}</CommandEmpty>
        {searching && (documents.data?.items.length ?? 0) > 0 && (
          <CommandGroup heading="Belege">
            {documents.data!.items.map((d) => (
              <CommandItem
                key={d.id}
                value={`doc-${d.id}`}
                {...targetItem(
                  { page: 'document', id: d.id },
                  () => {
                    workspaceStore.getState().openTab({ page: 'document', id: d.id }, { title: documentTabTitle(d) })
                    close()
                  },
                  documentTabTitle(d),
                )}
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
                {...targetItem(
                  { page: 'customer', id: c.id },
                  () => {
                    workspaceStore.getState().openTab({ page: 'customer', id: c.id }, { title: `Kunde · ${c.name}` })
                    close()
                  },
                  `Kunde · ${c.name}`,
                )}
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
            <CommandItem
              value="catalog-search"
              {...targetItem({ page: 'catalog', q }, () => go({ page: 'catalog', q }), 'Artikel & Kataloge')}
            >
              <Package />
              Artikel suchen: „{q}“
            </CommandItem>
            <CommandItem
              value="documents-search"
              {...targetItem({ page: 'documents', filter: { q } }, () => go({ page: 'documents', filter: { q } }), 'Angebote & Rechnungen')}
            >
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
                {...(c.target
                  ? targetItem(
                      c.target,
                      () => {
                        c.run()
                        close()
                      },
                      c.label,
                    )
                  : {
                      onSelect: () => {
                        intent.current = 'default'
                        c.run()
                        close()
                      },
                    })}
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
