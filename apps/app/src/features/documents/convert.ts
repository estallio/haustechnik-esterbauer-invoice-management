// Offer → invoice: which positions have alternatives, and what the invoice would add up to for a selection
// (`convertOfferToInvoice` + `calculateDocumentTotals` of @hte/shared).
import { calculateDocumentTotals, convertOfferToInvoice } from '@hte/shared'
import type { AlternativeSelection, DocumentTotals, Offer } from '@hte/shared'
import { createStore } from 'zustand/vanilla'
import { useStore } from 'zustand'

export interface ConversionOption {
  alternativeId: string
  letter: string
  title: string
  lineTotalCents: number
  differenceCents: number
}

export interface ConversionChoice {
  positionId: string
  pos: string
  title: string
  lineTotalCents: number
  options: ConversionOption[]
}

/** Positions with alternatives (only those need a choice). */
export function conversionChoices(offer: Pick<Offer, 'items' | 'vatRate' | 'discountPercent' | 'reverseCharge'>): ConversionChoice[] {
  const totals = calculateDocumentTotals(offer)
  const byId = new Map(totals.positions.map((p) => [p.id, p]))
  return offer.items.flatMap((item): ConversionChoice[] => {
    if (item.type !== 'POSITION' || item.alternatives.length === 0) return []
    const amounts = byId.get(item.id)!
    return [
      {
        positionId: item.id,
        pos: amounts.pos.replace(/\.$/, ''),
        title: item.title,
        lineTotalCents: amounts.lineTotalCents,
        options: item.alternatives.map((alternative, index) => ({
          alternativeId: alternative.id,
          letter: amounts.alternatives[index]!.letter,
          title: alternative.title,
          lineTotalCents: amounts.alternatives[index]!.lineTotalCents,
          differenceCents: amounts.alternatives[index]!.differenceCents,
        })),
      },
    ]
  })
}

/** Only real choices (original = `null` is left out); the API format of `POST …/convert`. */
export function selectionForApi(selection: Record<string, string | null>): Record<string, string> {
  return Object.fromEntries(Object.entries(selection).filter((entry): entry is [string, string] => entry[1] !== null))
}

/** Totals of the invoice that would be created. */
export function conversionTotals(offer: Offer, selection: AlternativeSelection): DocumentTotals {
  return calculateDocumentTotals(
    convertOfferToInvoice(offer, selection, {
      newId: (() => {
        let n = 0
        return () => `p${++n}`
      })(),
    }),
  )
}

// Dialog state: list, palette and editor open the same dialog.
const store = createStore<{ offerId: string | null }>()(() => ({ offerId: null }))
export const openConvertDialog = (offerId: string) => store.setState({ offerId })
export const closeConvertDialog = () => store.setState({ offerId: null })
export const useConvertDialog = () => useStore(store, (s) => s.offerId)
