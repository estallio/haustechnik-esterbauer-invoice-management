// UA-Rabatt and the discount popover of U-Editor: document discount (totals bar) and line discount (command bar).
// Live totals from `calculateDocumentTotals` – the app does no arithmetic itself.
import { calculateDocumentTotals, calculateLine, effectiveVatRate, formatPercent } from '@hte/shared'
import { Percent } from 'lucide-react'
import { useState } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatMoney } from '@/lib/format'
import { cn } from '@/lib/utils'
import { worst } from './checks'
import { setLine } from './commands'
import { useEditorView } from './context'
import { useEditorState } from './editorStore'
import { ParsedField, percentField } from './fields'
import { findItem, shortPos } from './model'

const PRESETS = [2, 3, 5, 10]

/** Bottom bar: positions, document discount, net, VAT, gross. */
export function TotalsBar({ readOnly }: { readOnly: boolean }) {
  const { editor, totals, index } = useEditorView()
  const draft = useEditorState(editor, (s) => s.draft)
  const vat = effectiveVatRate(draft)
  const discountLevel = worst(index.fields.get('discountPercent'))
  const label = draft.type === 'OFFER' ? 'Angebot' : 'Rechnung'
  return (
    <div className="tbar" aria-label="Summen">
      <span className="mut ed-wide">
        Positionen <b>{formatMoney(totals.positionsSumCents)}</b>
      </span>
      <Popover>
        <PopoverTrigger asChild disabled={readOnly}>
          <button
            type="button"
            aria-label="Rabatt auf den Beleg"
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px]',
              draft.discountPercent !== 0 ? 'border-[#BFE0CB] bg-ok-soft text-ok' : 'border-dashed border-line-2 bg-white text-ink-3',
              discountLevel === 'error' && 'border-danger text-danger',
            )}
          >
            {draft.discountPercent !== 0 ? (
              <>
                Rabatt auf {label} {formatPercent(draft.discountPercent)} % · {formatMoney(-totals.documentDiscountCents)}
              </>
            ) : (
              <>
                <Percent className="size-3.5" aria-hidden="true" /> Rabatt auf {label}
              </>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="pop w-[440px] p-4">
          <DocumentDiscount />
        </PopoverContent>
      </Popover>
      <span className="flex-1" />
      <span className="mut">
        Netto <b>{formatMoney(totals.netCents)}</b>
      </span>
      <span className="mut">
        USt {formatPercent(vat)} % <b>{formatMoney(totals.vatCents)}</b>
      </span>
      <span className="inline-flex items-baseline gap-2">
        <span className="mut">Gesamt</span>
        <span className="h text-[20px]" data-testid="gross-total">
          {formatMoney(totals.grossCents)}
        </span>
      </span>
    </div>
  )
}

function DocumentDiscount() {
  const { editor, totals, index } = useEditorView()
  const draft = useEditorState(editor, (s) => s.draft)
  const without = calculateDocumentTotals({ ...draft, discountPercent: 0 })
  const checks = index.fields.get('discountPercent')
  const set = (discountPercent: number) => editor.edit((d) => ({ ...d, discountPercent }), { key: 'discountPercent' })
  return (
    <div className="flex flex-col gap-3">
      <div className="font-semibold">Rabatt auf den ganzen Beleg (vor USt.)</div>
      <div className="flex items-center gap-2">
        <ParsedField
          className="inp r w-[90px]"
          aria-label="Rabatt in Prozent"
          autoFocus
          value={draft.discountPercent}
          {...percentField}
          onCommit={set}
        />
        <span>%</span>
        <div className="seg ml-1" role="group" aria-label="Schnellauswahl">
          {PRESETS.map((p) => (
            <button key={p} type="button" aria-pressed={draft.discountPercent === p} onClick={() => set(p)}>
              {p} %
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {draft.discountPercent !== 0 && (
          <button type="button" className="say border-0 bg-transparent p-0 hover:text-danger" onClick={() => set(0)}>
            entfernen
          </button>
        )}
      </div>
      <div className="tb2 grid-cols-[1fr_auto_auto]!">
        <span className="text-ink-3">Summe der Positionen</span>
        <span />
        <span className="r">{formatMoney(totals.positionsSumCents)}</span>
        <span className="font-semibold text-ok">abzüglich {formatPercent(draft.discountPercent)} % Rabatt</span>
        <span />
        <span className="r font-semibold text-ok">{formatMoney(-totals.documentDiscountCents)}</span>
        <span className="text-ink-3">Nettobetrag</span>
        <span className="r text-ink-3 line-through">{draft.discountPercent ? formatMoney(without.netCents, { currency: false }) : ''}</span>
        <span className="r">{formatMoney(totals.netCents)}</span>
        <span className="text-ink-3">zuzüglich {formatPercent(effectiveVatRate(draft))} % USt</span>
        <span className="r text-ink-3 line-through">{draft.discountPercent ? formatMoney(without.vatCents, { currency: false }) : ''}</span>
        <span className="r">{formatMoney(totals.vatCents)}</span>
        <span className="font-bold">Gesamtbetrag</span>
        <span className="r text-ink-3 line-through">
          {draft.discountPercent ? formatMoney(without.grossCents, { currency: false }) : ''}
        </span>
        <span className="r h text-[17px]">{formatMoney(totals.grossCents)}</span>
      </div>
      {checks?.map((c) => (
        <div key={c.code} className={cn('say', c.severity === 'error' ? 'text-danger' : 'text-warn')}>
          {c.message}
        </div>
      ))}
      <div className="say">Im PDF steht „abzüglich {formatPercent(draft.discountPercent || 5)} % Rabatt“ im Summenblock.</div>
    </div>
  )
}

/** Command bar: discount of the selected position/alternative. */
export function LineDiscountButton({ lineId, readOnly }: { lineId: string | null; readOnly: boolean }) {
  const { editor, positions } = useEditorView()
  const items = useEditorState(editor, (s) => s.draft.items)
  const [open, setOpen] = useState(false)
  const found = lineId ? findItem(items, lineId) : null
  const line = found?.kind === 'position' ? found.position : found?.kind === 'alternative' ? found.alternative : null
  const pos =
    found?.kind === 'position'
      ? `Position ${shortPos(positions.get(found.position.id)?.pos)}`
      : found?.kind === 'alternative'
        ? `Alternative ${positions.get(found.position.id)?.alternatives[found.altIndex]?.letter ?? ''}`
        : ''
  const amounts = line ? calculateLine(line) : null
  return (
    <Popover open={open && line !== null} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="cmd" title="Rabatt" disabled={!line || readOnly} aria-pressed={Boolean(line?.discountPercent)}>
          <Percent />
          <span className="cl">{line?.discountPercent ? `Rabatt ${formatPercent(line.discountPercent)} %` : 'Rabatt'}</span>
        </button>
      </PopoverTrigger>
      {line && amounts && (
        <PopoverContent
          align="start"
          className="pop flex w-[300px] flex-col gap-2.5 p-3.5"
          aria-label={`Rabatt für ${pos}`}
          onKeyDown={(e) => e.key === 'Enter' && setOpen(false)}
        >
          <div className="font-semibold">Rabatt für {pos}</div>
          <div className="flex items-center gap-2">
            <ParsedField
              className="inp r h-8 w-20"
              aria-label="Rabatt"
              autoFocus
              value={line.discountPercent}
              {...percentField}
              onCommit={(discountPercent) => setLine(editor, line.id, { discountPercent }, 'discount')}
            />
            <span>%</span>
            <span className="flex-1" />
            <span className="tnum font-semibold text-ok">{formatMoney(-amounts.discountCents)}</span>
          </div>
          <div className="say">
            Im PDF: Listenpreis, darunter „−{formatPercent(line.discountPercent || 10)} % Rabatt“, Gesamt mit „statt{' '}
            {formatMoney(amounts.listTotalCents)}“.
          </div>
        </PopoverContent>
      )}
    </Popover>
  )
}
