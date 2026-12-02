// UA-Preise: purchase price, supplier/article no. and markup of the selected line → suggested sales price
// (`suggestSalesPrice`). Internal, never printed.
import { calculateLineTotal, formatPercent, positionMargin, suggestSalesPrice } from '@hte/shared'
import type { Alternative } from '@hte/shared'
import { EyeOff } from 'lucide-react'
import { usePriceComparison } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { formatMoney, today } from '@/lib/format'
import { cn } from '@/lib/utils'
import { setLine } from './commands'
import { useEditorView } from './context'
import { moneyField, optionalMoneyField, optionalPercentField, ParsedField } from './fields'
import { withPurchase } from './model'
import type { LineFields } from './model'

export function PurchasePanel({ line }: { line: Alternative }) {
  const { editor } = useEditorView()
  const source = line.priceSource ?? null
  const purchase = source?.purchasePriceCents ?? null
  const markup = source?.markupPercent ?? null
  const suggestion = purchase !== null && markup !== null ? suggestSalesPrice(purchase, markup) : null
  const margin = positionMargin(line)
  const ref = source?.supplierId && source.articleNo ? { supplierId: source.supplierId, articleNo: source.articleNo } : null
  const comparison = usePriceComparison(ref)
  const id = `p-${line.id}`

  const setSource = (patch: Parameters<typeof withPurchase>[1], key: string) =>
    setLine(editor, line.id, { priceSource: withPurchase(source, patch, today()) } as Partial<LineFields>, key)

  return (
    <div className="det" aria-label="Einkauf und Preis">
      <div className="flex items-center gap-2">
        <b className="font-semibold">Einkauf und Preis</b>
        <span className="tag inline-flex gap-1">
          <EyeOff className="size-3" aria-hidden="true" />
          intern · nicht im PDF
        </span>
        {source?.origin === 'catalog' && <span className="say">aus Katalog, Stand {source.date.split('-').reverse().join('.')}</span>}
      </div>
      <div className="dg2">
        <div className="fld">
          <label className="lbl" htmlFor={`${id}-sup`}>
            Lieferant
          </label>
          <input
            id={`${id}-sup`}
            className="inp"
            value={source?.supplierName ?? ''}
            placeholder="z. B. Großhandel Donau"
            onChange={(e) => setSource({ supplierName: e.target.value }, 'supplier')}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`${id}-art`}>
            Artikelnummer
          </label>
          <input
            id={`${id}-art`}
            className="inp"
            value={source?.articleNo ?? ''}
            onChange={(e) => setSource({ articleNo: e.target.value }, 'article')}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`${id}-ek`}>
            Einkauf (EK)
          </label>
          <ParsedField
            id={`${id}-ek`}
            className="inp r"
            value={purchase}
            {...optionalMoneyField}
            onCommit={(purchasePriceCents) => setSource({ purchasePriceCents }, 'ek')}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`${id}-mk`}>
            Aufschlag %
          </label>
          <ParsedField
            id={`${id}-mk`}
            className="inp r text-brand-deep"
            value={markup}
            {...optionalPercentField}
            onCommit={(markupPercent) => setSource({ markupPercent }, 'markup')}
          />
        </div>
        <div className="fld">
          <label className="lbl" htmlFor={`${id}-vk`}>
            Einzelpreis Kunde
          </label>
          <ParsedField
            id={`${id}-vk`}
            className={cn('inp r font-semibold', margin && margin.marginCents < 0 && 'warn')}
            value={line.unitPriceCents}
            {...moneyField}
            onCommit={(unitPriceCents) => setLine(editor, line.id, { unitPriceCents }, 'price')}
          />
        </div>
        <div className="fld">
          <span className="lbl">Gesamt</span>
          <div className="inp r flex items-center justify-end bg-side tnum">{formatMoney(calculateLineTotal(line))}</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {suggestion !== null ? (
          <span className="flex items-center gap-2">
            <span className="say">
              Vorschlag: EK {formatMoney(purchase!)} + {formatPercent(markup!)} % =
            </span>
            <b className="tnum">{formatMoney(suggestion)}</b>
            <Button
              size="sm"
              variant={suggestion === line.unitPriceCents ? 'ghost' : 'primary'}
              disabled={suggestion === line.unitPriceCents}
              onClick={() => setLine(editor, line.id, { unitPriceCents: suggestion })}
            >
              {suggestion === line.unitPriceCents ? 'übernommen' : 'Übernehmen'}
            </Button>
          </span>
        ) : (
          <span className="say">Einkauf und Aufschlag eintragen – daraus wird der Verkaufspreis vorgeschlagen.</span>
        )}
        {margin && (
          <span className={cn('say', margin.marginCents < 0 && 'font-semibold text-danger')}>
            {margin.marginCents < 0
              ? `Verkauf unter Einkauf: ${formatMoney(margin.marginCents)} je Einheit`
              : `Marge ${formatMoney(margin.marginCents)} je Einheit${margin.marginPercent !== null ? ` (${formatPercent(margin.marginPercent)} %)` : ''}`}
          </span>
        )}
      </div>
      {comparison.data && comparison.data.offers.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="say">Andere Großhändler:</span>
          {comparison.data.offers.map((offer, index) => (
            <button
              key={`${offer.supplierId}:${offer.articleNo}`}
              type="button"
              className={cn('cmpc', index === comparison.data.cheapestIndex && 'best')}
              title="Als Einkauf übernehmen"
              onClick={() =>
                setLine(editor, line.id, {
                  priceSource: {
                    ...source!,
                    supplierId: offer.supplierId,
                    supplierName: offer.supplierName,
                    articleNo: offer.articleNo,
                    listPriceCents: offer.listPriceCents,
                    purchasePriceCents: offer.purchasePriceCents,
                    date: offer.priceDate ?? today(),
                  },
                })
              }
            >
              {offer.supplierName} {offer.purchasePriceCents !== null ? formatMoney(offer.purchasePriceCents, { currency: false }) : '–'}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
