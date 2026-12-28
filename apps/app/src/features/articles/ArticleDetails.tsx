// Context pane „Details“ for a catalog article: prices, discount, long text, price comparison across suppliers.
import { formatDate, formatPercent } from '@hte/shared'
import { useArticle, usePriceComparison } from '@/api/queries'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import { articleText } from './common'

export function ArticleDetails({ supplierId, articleNo }: { supplierId: string; articleNo: string }) {
  const ref = { supplierId, articleNo }
  const article = useArticle(ref)
  const comparison = usePriceComparison(ref)
  const a = article.data
  if (!a) return <div className="say">{article.isLoading ? 'Lädt …' : 'Artikel nicht gefunden.'}</div>
  // 0 in the catalog = no price known
  const price = a.purchasePriceCents ?? (a.catalogPriceCents || null)
  return (
    <div className="flex flex-col gap-3">
      <div className="h text-[16px] leading-[1.3]">{articleText(a)}</div>
      <div className="say">{[a.supplierName, a.articleNo, a.ean ? `EAN ${a.ean}` : null].filter(Boolean).join(' · ')}</div>
      <div className="flex items-baseline gap-2">
        <span className="h tnum text-2xl">{price !== null ? formatMoney(price) : '–'}</span>
        <span className="say">
          {price === null
            ? 'Preis unbekannt'
            : a.purchasePriceCents !== null
              ? 'Einkauf netto'
              : a.priceKind === 'net'
                ? 'Nettopreis'
                : 'Listenpreis'}{' '}
          / {a.catalogUnit}
        </span>
      </div>
      <div>
        {a.listPriceCents !== null && (
          <div className="dr">
            <span className="text-ink-3">Listenpreis</span>
            <span className="tnum">{formatMoney(a.listPriceCents)}</span>
          </div>
        )}
        {a.netPriceCents !== null && (
          <div className="dr">
            <span className="text-ink-3">Ihr Nettopreis</span>
            <span className="tnum">{formatMoney(a.netPriceCents)}</span>
          </div>
        )}
        <div className="dr">
          <span className="text-ink-3">Ihr Rabatt</span>
          <span className="tnum">
            {a.discountPercent === null
              ? a.netPriceCents !== null
                ? '—'
                : 'nicht hinterlegt'
              : a.netPriceCents !== null
                ? `${formatPercent(a.discountPercent)} % (Nettopreis gilt)`
                : `${formatPercent(a.discountPercent)} %${a.purchasePriceCents !== null ? ` → ${formatMoney(a.purchasePriceCents)}` : ''}`}
          </span>
        </div>
        <div className="dr">
          <span className="text-ink-3">Rabattgruppe</span>
          <span>{a.discountGroup || '—'}</span>
        </div>
        <div className="dr">
          <span className="text-ink-3">Warengruppe</span>
          <span className="text-right">{a.groupName ?? (a.productGroup || '—')}</span>
        </div>
        {a.promo && (
          <div className="dr">
            <span className="text-ink-3">Aktion</span>
            <span className={cn('text-right', a.promo.active && 'text-ok')}>
              {formatMoney(a.promo.priceCents)}
              {a.promo.validTo ? ` bis ${formatDate(a.promo.validTo)}` : ''}
            </span>
          </div>
        )}
        <div className="dr">
          <span className="text-ink-3">Preisstand</span>
          <span>{a.priceDate ? formatDate(a.priceDate) : '—'}</span>
        </div>
      </div>
      {(a.longText || a.extraText) && <div className="say leading-normal whitespace-pre-line">{a.longText || a.extraText}</div>}
      {comparison.data && comparison.data.offers.length > 1 && (
        <div className="flex flex-col gap-1.5 border-t border-line pt-3">
          <div className="sec">Preisvergleich (gleiche EAN)</div>
          {comparison.data.offers.map((offer, index) => (
            <div
              key={`${offer.supplierId}:${offer.articleNo}`}
              className={cn('flex gap-2 text-[12.5px]', index === comparison.data.cheapestIndex && 'font-semibold text-ok')}
            >
              <span className="truncate">{offer.supplierName}</span>
              <span className="text-ink-3">{offer.articleNo}</span>
              <span className="tnum ml-auto">
                {offer.purchasePriceCents !== null ? `${formatMoney(offer.purchasePriceCents)} / ${offer.catalogUnit}` : 'EK unbekannt'}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="say">
        Einkaufspreis und Aufschlag werden nie gedruckt. „In Beleg übernehmen“ fügt den Artikel mit Aufschlag auf den Einkauf in den zuletzt
        geöffneten Beleg ein.
      </div>
    </div>
  )
}
