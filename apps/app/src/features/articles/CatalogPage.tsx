// U-Artikel: article search across the supplier catalogs; details in the context pane; „In Beleg übernehmen“ adds the
// article as a position to the most recently used document tab.
import { formatDate } from '@hte/shared'
import { ArrowRightToLine, Search, Star, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { KeyboardEvent } from 'react'
import { useArticleSearch, useSuppliers } from '@/api/queries'
import type { Article } from '@/api/types'
import { formatDateOf, formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { useTab } from '@/workspace/TabContext'
import { articleLine, insertLine } from '@/features/editor/commands'
import { ensureEditor } from '@/features/editor/editorStore'
import { hasPrice } from '@/features/editor/model'
import { errorMessage } from '@/lib/errors'
import { useWorkspace, workspaceStore } from '@/workspace/store'
import type { WorkspaceTab } from '@/workspace/store'
import type { AppTarget } from '@/workspace/targets'
import { useUi } from '@/workspace/ui'
import { articleText } from './common'
import { PAGE_SCROLL_CLASS, usePageScroll } from '@/components/PageScroll'
import { Choice } from '@/components/ui/choice'

export function CatalogPage({ target }: { target: Extract<AppTarget, { page: 'catalog' }> }) {
  const scrollRef = usePageScroll()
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
  const documentTab = useWorkspace(lastDocumentTab)
  const currentArticle = current ? items.find((a) => a.supplierId === current.supplierId && a.articleNo === current.articleNo) : undefined

  const takeOver = async (article: Article, tab: WorkspaceTab) => {
    if (tab.target.page !== 'document') return
    try {
      const editor = await ensureEditor(tab.target.id)
      if (editor.state.base.issuedAt && !editor.state.unlocked) {
        toast.error(`${tab.title} ist ausgestellt und kann hier nicht ergänzt werden.`)
        return
      }
      insertLine(editor, articleLine(article))
      toast.success(`In ${tab.title} übernommen`, {
        description: articleText(article),
        action: { label: 'Zum Beleg', onClick: () => workspaceStore.getState().focusTab(tab.id) },
      })
      if (!hasPrice(article)) toast.warning('Für diesen Artikel ist kein Preis bekannt – bitte eintragen.')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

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
          .filter((s) => s.dataStatus.catalog || s.lastImport?.status === 'running')
          .slice(0, 4)
          .map((s) => {
            const latest = s.dataStatus.changes ?? s.dataStatus.catalog
            return (
              <div key={s.id} className="say px-2.5" title={latest ? `eingelesen ${formatDateOf(latest.importedAt)}` : undefined}>
                {s.name}: Stand {latest?.catalogDate ? formatDate(latest.catalogDate) : '—'}
                {s.lastImport?.status === 'running' ? ' · Import läuft' : ''}
              </div>
            )
          })}
      </nav>
      <div ref={scrollRef} className={`${PAGE_SCROLL_CLASS} min-w-0`}>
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
          <Choice
            className="h-8 rounded-md border border-line-2 bg-white px-2 min-[1560px]:hidden"
            aria-label="Lieferant"
            value={target.supplierId ?? ''}
            onChange={(v) => update({ supplierId: v || undefined })}
            options={[
              { value: '', label: `Alle Lieferanten (${totalArticles.toLocaleString('de-AT')})` },
              ...(suppliers.data?.items ?? []).map((s) => ({
                value: s.id,
                label: `${s.name} (${s.articleCount.toLocaleString('de-AT')})`,
              })),
            ]}
          />
        </div>
        <div className="cb" role="toolbar" aria-label="Befehle für Artikel" data-sticky>
          <span className={current ? 'ctx' : 'ctx idle'}>{current ? current.articleNo : 'Kein Artikel ausgewählt'}</span>
          <button
            type="button"
            className="cmd"
            disabled={!currentArticle || !documentTab}
            title={documentTab ? `Als Position in „${documentTab.title}“ übernehmen` : 'Zuerst einen Beleg öffnen'}
            onClick={() => currentArticle && documentTab && void takeOver(currentArticle, documentTab)}
          >
            <ArrowRightToLine />
            {documentTab ? `In ${documentTab.title.split(' · ')[0]} übernehmen` : 'In Beleg übernehmen'}
          </button>
          <button type="button" className="cmd" disabled title="Kommt später">
            <Star />
            Favorit
          </button>
          <span className="flex-1" />
          <button
            type="button"
            className="cmd"
            title="Datanorm-Katalog oder Rabattgruppen importieren (Einstellungen → Import)"
            onClick={() => workspaceStore.getState().updateTarget(tabId, { page: 'settings', section: 'import' })}
          >
            <Upload />
            Katalog importieren
          </button>
        </div>
        <div className="@container/articles">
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

/** The document tab used most recently (target of „In Beleg übernehmen“). */
function lastDocumentTab(state: { tabs: WorkspaceTab[]; recent: string[] }): WorkspaceTab | undefined {
  for (const id of state.recent) {
    const tab = state.tabs.find((t) => t.id === id)
    if (tab?.target.page === 'document') return tab
  }
  return state.tabs.find((t) => t.target.page === 'document')
}
