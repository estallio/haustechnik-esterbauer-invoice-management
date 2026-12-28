// Title of a position/alternative. In a new line (no price yet) typing searches the supplier catalogs and the own
// documents at the same time (U-Suche): ↑↓ choose, ↵ take over, Alt ↵ as alternative to the position above, Esc/Tab
// keeps the typed text as free text.
import { formatPercent, formatQuantity, unitText } from '@hte/shared'
import type { Alternative } from '@hte/shared'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { api } from '@/api/client'
import type { ArticleSearchResult, DocumentResult, ItemSearchResult } from '@/api/types'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { formatMoney } from '@/lib/format'
import { errorMessage } from '@/lib/errors'
import { cn } from '@/lib/utils'
import { useDebounced } from '@/lib/useDebounced'
import { WorkspaceLink } from '@/workspace/links'
import { DEFAULT_MARKUP_PERCENT, articleLine, insertLine, setLine } from './commands'
import { useEditor } from './context'
import { useEditorState } from './editorStore'
import { peekLive } from './live'
import { findItem, hasPrice, offeredQuantity, shortPos } from './model'
import type { LineFields } from './model'

type Article = ArticleSearchResult['items'][number]
type Hit = ItemSearchResult['items'][number]
type Option = { kind: 'article'; article: Article } | { kind: 'own'; hit: Hit }

const MIN_CHARS = 3

/** Full line of an own document (the search result only has a snippet of the text). */
async function ownLine(hit: Hit): Promise<Partial<LineFields>> {
  const source = await api.get<DocumentResult>(`/api/documents/${encodeURIComponent(hit.documentId)}`)
  const found = hit.itemId ? findItem(source.document.items, hit.itemId) : null
  const line = found?.kind === 'position' ? found.position : found?.kind === 'alternative' ? found.alternative : null
  if (!line) throw new Error('Die Position gibt es im Beleg nicht mehr.')
  const { title, text, quantity, unit, unitPriceCents, discountPercent, priceSource } = line
  return { title, text, quantity, unit, unitPriceCents, discountPercent, priceSource: priceSource ?? null }
}

export function LineTitle({ line, kind, readOnly }: { line: Alternative; kind: 'position' | 'alternative'; readOnly: boolean }) {
  const editor = useEditor()
  const focus = useEditorState(editor, (s) => s.focusId === line.id)
  const input = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [active, setActive] = useState(0)
  // Only new lines search: no price, no catalog source.
  const searchable = !readOnly && kind === 'position' && line.unitPriceCents === 0 && !line.priceSource
  const q = useDebounced(line.title.trim(), 250)
  const enabled = searchable && focused && !dismissed && q.length >= MIN_CHARS

  const catalog = useQuery({
    queryKey: ['catalog', 'suggest', q],
    queryFn: ({ signal }) => api.get<ArticleSearchResult>('/api/catalog/articles', { q, limit: 6 }, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    meta: { silent: true },
  })
  const own = useQuery({
    queryKey: ['items', 'suggest', q],
    queryFn: ({ signal }) => api.get<ItemSearchResult>('/api/items/search', { q, kinds: 'POSITION,ALTERNATIVE', limit: 6 }, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    meta: { silent: true },
  })
  const ownHits = dedupe((own.data?.items ?? []).filter((h) => h.itemId && h.unitPriceCents !== null && h.itemId !== line.id)).slice(0, 3)
  const options: Option[] = [
    ...ownHits.map((hit): Option => ({ kind: 'own', hit })),
    ...(catalog.data?.items ?? []).map((article): Option => ({ kind: 'article', article })),
  ]
  const open = enabled && options.length > 0
  /** Found for the text as it is now, not for an earlier one that is still shown while the new search runs. */
  const isCurrent = (option: Option) =>
    line.title.trim() === q && !(option.kind === 'own' ? own.isPlaceholderData : catalog.isPlaceholderData)

  useEffect(() => setActive(0), [q])
  useEffect(() => {
    if (focus) {
      input.current?.focus()
      editor.focused()
    }
  }, [focus, editor])

  const pick = async (option: Option, asAlternative: boolean) => {
    setDismissed(true)
    try {
      const quantity = option.kind === 'article' ? offeredQuantity(option.article, line.quantity) : line.quantity
      const fields = option.kind === 'article' ? articleLine(option.article, quantity) : await ownLine(option.hit)
      const items = editor.state.draft.items
      const above = asAlternative ? previousPositionId(items, line.id) : null
      if (asAlternative && !above) toast.info('Keine Position darüber – als Position übernommen.')
      insertLine(editor, fields, above ? { replaceId: line.id, alternativeOf: above } : { replaceId: line.id })
      if (option.kind === 'article' && quantity !== line.quantity) {
        toast.info(`Menge umgerechnet: ${formatQuantity(line.quantity)} = ${formatQuantity(quantity)} × ${option.article.catalogUnit}`)
      }
      if (option.kind === 'article' && !hasPrice(option.article)) {
        toast.warning('Für diesen Artikel ist kein Preis bekannt – bitte eintragen.')
      }
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      e.stopPropagation()
      const option = options[active]
      if (option && isCurrent(option)) void pick(option, e.altKey)
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault()
      setDismissed(true)
    }
  }

  const aboveId = open ? previousPositionId(editor.state.draft.items, line.id) : null
  const above = aboveId ? `Pos. ${shortPos(peekLive(editor)?.positions.get(aboveId)?.pos)}` : null

  return (
    <Popover open={open}>
      <PopoverAnchor asChild>
        <input
          ref={input}
          className="ed t"
          value={line.title}
          placeholder={kind === 'position' ? 'Bezeichnung – oder Artikel suchen' : 'Bezeichnung der Alternative'}
          aria-label={kind === 'position' ? 'Bezeichnung' : 'Bezeichnung der Alternative'}
          aria-autocomplete={searchable ? 'list' : undefined}
          aria-expanded={searchable ? open : undefined}
          disabled={readOnly}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            setDismissed(false)
            setLine(editor, line.id, { title: e.target.value }, 'title')
          }}
          onKeyDown={onKeyDown}
        />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="pop w-[720px] max-w-[calc(100vw-40px)] p-1.5"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
        role="listbox"
        aria-label="Treffer"
      >
        {ownHits.length > 0 && <div className="oh">Aus Ihren Belegen</div>}
        {options.map((option, index) => {
          const first = option.kind === 'article' && (index === 0 || options[index - 1]!.kind !== 'article')
          return (
            <div key={option.kind === 'own' ? `o-${option.hit.itemId}` : `a-${option.article.supplierId}-${option.article.articleNo}`}>
              {first && <div className="oh">Kataloge</div>}
              <button
                type="button"
                role="option"
                aria-selected={index === active}
                className={cn('res', index === active && 'a')}
                onMouseEnter={() => setActive(index)}
                onClick={() => void pick(option, false)}
              >
                {option.kind === 'own' ? <OwnHit hit={option.hit} /> : <ArticleHit article={option.article} />}
              </button>
            </div>
          )
        })}
        <div className="say mt-1 flex gap-3.5 border-t border-line px-2.5 pt-2 pb-1">
          <span>
            <span className="kb">↑↓</span> wählen
          </span>
          <span>
            <span className="kb">↵</span> übernehmen
          </span>
          {above && (
            <span>
              <span className="kb">Alt ↵</span> als Alternative zu {above}
            </span>
          )}
          <span>
            <span className="kb">Esc</span> als Freitext
          </span>
          <span className="flex-1" />
          <WorkspaceLink className="border-0 bg-transparent p-0 text-brand-strong" target={{ page: 'catalog', q }}>
            Katalog öffnen …
          </WorkspaceLink>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function OwnHit({ hit }: { hit: Hit }) {
  return (
    <>
      <div className="min-w-0">
        <div className="truncate">{hit.title}</div>
        <div className="say truncate">
          zuletzt in {hit.documentNumber ?? 'Entwurf'} · {hit.customerName}
        </div>
      </div>
      <span className="say">eigene Leistung</span>
      <span className="say">{hit.quantity !== null && hit.unit ? `${hit.quantity} ${unitText(hit.unit, hit.quantity)}` : ''}</span>
      <span className="r tnum font-semibold">{formatMoney(hit.unitPriceCents ?? 0)}</span>
    </>
  )
}

function ArticleHit({ article }: { article: Article }) {
  const fields = articleLine(article)
  return (
    <>
      <div className="min-w-0">
        <div className="truncate">{[article.shortText1, article.shortText2].filter(Boolean).join(', ')}</div>
        <div className="say truncate">
          {article.purchasePriceCents !== null
            ? `EK ${formatMoney(article.purchasePriceCents)} · Aufschlag ${formatPercent(DEFAULT_MARKUP_PERCENT)} %`
            : article.listPriceCents !== null
              ? 'Listenpreis (Einkauf unbekannt)'
              : 'Preis unbekannt'}
          {article.promo?.active ? ' · Aktion' : ''}
        </div>
      </div>
      <span className="say leading-tight">
        {article.supplierName}
        <br />
        {article.articleNo}
      </span>
      <span className="say">{article.catalogUnit}</span>
      <span className="r tnum font-semibold">{hasPrice(article) ? formatMoney(fields.unitPriceCents ?? 0) : '–'}</span>
    </>
  )
}

function dedupe(hits: Hit[]): Hit[] {
  const seen = new Set<string>()
  return hits.filter((h) => {
    const key = `${h.title.trim().toLowerCase()}|${h.unitPriceCents}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function previousPositionId(items: readonly { id: string; type: string }[], id: string): string | null {
  const index = items.findIndex((i) => i.id === id)
  for (let i = index - 1; i >= 0; i--) if (items[i]!.type === 'POSITION') return items[i]!.id
  return null
}
