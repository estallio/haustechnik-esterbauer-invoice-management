// U-Artikel: article search across the supplier catalogs (read-only in phase 1); details in the context pane.
import { formatDate } from '@hte/shared'
import { ArrowRightToLine, Search, Star, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useArticleSearch, useSuppliers } from '@/api/queries'
import type { Article } from '@/api/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { useTab } from '@/workspace/TabContext'
import { workspaceStore } from '@/workspace/store'
import type { AppTarget } from '@/workspace/targets'
import { useUi } from '@/workspace/ui'

export const articleText = (a: Pick<Article, 'shortText1' | 'shortText2'>) => [a.shortText1, a.shortText2].filter(Boolean).join(', ')

export function CatalogPage({ target }: { target: Extract<AppTarget, { page: 'catalog' }> }) {
  const { tabId } = useTab()
  const suppliers = useSuppliers()
  const [search, setSearch] = useState(target.q ?? '')
  const debounced = useDebounced(search.trim(), 300)
  const result = useArticleSearch(debounced, target.supplierId)
  const selection = useUi((s) => s.selection[tabId])
  const select = useUi((s) => s.select)
  const pushedQ = useRef(target.q ?? '')
  const current = selection?.kind === 'article' ? selection : null

  const update = (patch: Partial<Extract<AppTarget, { page: 'catalog' }>>) => {
    const next = { ...target, ...patch }
    if (!next.q) delete next.q
    if (!next.supplierId) delete next.supplierId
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

  const items = debounced.length >= 2 ? (result.data?.items ?? []) : []
  const pick = (a: Article) => select(tabId, { kind: 'article', supplierId: a.supplierId, articleNo: a.articleNo })
  const totalArticles = (suppliers.data?.items ?? []).reduce((n, s) => n + s.articleCount, 0)

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const index = items.findIndex((a) => current && a.supplierId === current.supplierId && a.articleNo === current.articleNo)
    const next = items[Math.max(0, Math.min(items.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))]
    if (next) pick(next)
  }

  return (
    <div className="flex min-h-0 flex-1">
      <nav className="hidden w-[200px] flex-none flex-col gap-0.5 border-r border-line px-2 py-3 min-[1560px]:flex" aria-label="Kataloge">
        <div className="navh pt-1">Kataloge</div>
        <button type="button" className={cn('src', !target.supplierId && 'a')} onClick={() => update({ supplierId: undefined })}>
          <span className="truncate">Alle Lieferanten</span>
          <span className="c">{totalArticles.toLocaleString('de-AT')}</span>
        </button>
        {(suppliers.data?.items ?? []).map((s) => (
          <button
            key={s.id}
            type="button"
            className={cn('src', target.supplierId === s.id && 'a')}
            onClick={() => update({ supplierId: s.id })}
          >
            <span className="truncate">{s.name}</span>
            <span className="c">{s.articleCount.toLocaleString('de-AT')}</span>
          </button>
        ))}
        {suppliers.data && suppliers.data.items.length === 0 && <div className="say px-2.5">Noch keine Kataloge importiert.</div>}
        <div className="flex-1" />
        {(suppliers.data?.items ?? [])
          .filter((s) => s.lastImport)
          .slice(0, 3)
          .map((s) => (
            <div key={s.id} className="say px-2.5">
              {s.name}: Stand {s.lastImport?.catalogDate ? formatDate(s.lastImport.catalogDate) : '—'}
              {s.lastImport?.status === 'running' ? ' · Import läuft' : ''}
            </div>
          ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="ph">
          <h1>Artikel &amp; Kataloge</h1>
          <label className="srch ml-2 h-[34px] max-w-[440px] flex-[1_1_300px]">
            <Search className="size-4 flex-none" aria-hidden="true" />
            <input
              type="search"
              placeholder="Artikelnummer, Bezeichnung oder EAN"
              aria-label="Artikel suchen"
              value={search}
              autoFocus
              onChange={(e) => setSearch(e.target.value)}
            />
            {debounced.length >= 2 && result.data && (
              <span className="say whitespace-nowrap">
                {result.data.items.length}
                {result.data.hasMore ? '+' : ''} Treffer
              </span>
            )}
          </label>
          <select
            className="h-8 rounded-md border border-line-2 bg-white px-2 min-[1560px]:hidden"
            aria-label="Lieferant"
            value={target.supplierId ?? ''}
            onChange={(e) => update({ supplierId: e.target.value || undefined })}
          >
            <option value="">Alle Lieferanten ({totalArticles.toLocaleString('de-AT')})</option>
            {(suppliers.data?.items ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.articleCount.toLocaleString('de-AT')})
              </option>
            ))}
          </select>
        </div>
        <div className="cb" role="toolbar" aria-label="Befehle für Artikel">
          <span className={current ? 'ctx' : 'ctx idle'}>{current ? current.articleNo : 'Kein Artikel ausgewählt'}</span>
          <button type="button" className="cmd" disabled title="Übernahme in den Beleg kommt mit dem Editor (Phase 2)">
            <ArrowRightToLine />
            In Beleg übernehmen
          </button>
          <button type="button" className="cmd" disabled title="Kommt später">
            <Star />
            Favorit
          </button>
          <span className="flex-1" />
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <button type="button" className="cmd" disabled>
                  <Upload />
                  Katalog importieren
                </button>
              </span>
            </TooltipTrigger>
            <TooltipContent>Import über die Oberfläche kommt später (API: POST /api/suppliers/…/catalog-imports).</TooltipContent>
          </Tooltip>
        </div>
        <div className="min-h-0 flex-1 overflow-auto @container/articles">
          <table className="list" aria-label="Artikel" tabIndex={0} onKeyDown={onKeyDown}>
            <thead>
              <tr>
                <th style={{ width: 108 }}>Art.-Nr.</th>
                <th>Bezeichnung</th>
                <th className="opt" style={{ width: 136 }}>
                  Lieferant
                </th>
                <th className="num" style={{ width: 100 }}>
                  Einkauf
                </th>
                <th className="num opt" style={{ width: 100 }}>
                  Liste
                </th>
                <th style={{ width: 70 }}>Einheit</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => {
                const selected = current?.supplierId === a.supplierId && current.articleNo === a.articleNo
                return (
                  <tr
                    key={`${a.supplierId}:${a.articleNo}`}
                    className={cn(selected && 's cur')}
                    aria-selected={selected}
                    onClick={() => pick(a)}
                  >
                    <td className={cn('pl-4!', !selected && 'text-ink-3')}>{a.articleNo}</td>
                    <td>
                      <div className="t">{articleText(a)}</div>
                      <div className="sub">
                        <span className="sup">{a.supplierName} · </span>
                        {[a.groupName ?? (a.productGroup ? `Warengruppe ${a.productGroup}` : null), a.promo?.active ? 'Aktion' : null]
                          .filter(Boolean)
                          .join(' · ') || '\u00a0'}
                      </div>
                    </td>
                    <td className="opt text-ink-3">{a.supplierName}</td>
                    <td className="num font-semibold">{a.purchasePriceCents !== null ? formatMoney(a.purchasePriceCents) : '–'}</td>
                    <td className="num opt text-ink-3">{a.listPriceCents !== null ? formatMoney(a.listPriceCents) : '–'}</td>
                    <td className="text-ink-3">{a.catalogUnit}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {debounced.length < 2 && (
            <div className="px-5 py-10 text-center text-ink-3">
              Mindestens 2 Zeichen eingeben – alle Wörter müssen vorkommen (z. B. „pufferspeicher 300“).
            </div>
          )}
          {debounced.length >= 2 && result.data && items.length === 0 && (
            <div className="px-5 py-10 text-center text-ink-3">Keine Artikel gefunden.</div>
          )}
        </div>
      </div>
    </div>
  )
}
