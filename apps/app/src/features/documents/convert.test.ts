import { calculateDocumentTotals } from '@hte/shared'
import type { DocumentItem, Offer } from '@hte/shared'
import { describe, expect, it } from 'vitest'
import { storedDocument } from '@/features/editor/fixtures'
import { conversionChoices, conversionTotals, selectionForApi } from './convert'

const items: DocumentItem[] = [
  { id: 'g', type: 'GROUP', title: 'Wärmepumpe' },
  {
    id: 'p1',
    type: 'POSITION',
    title: 'Wärmepumpe 8 kW',
    text: '',
    quantity: 1,
    unit: 'PIECES',
    unitPriceCents: 984_000,
    discountPercent: 10,
    alternatives: [
      { id: 'a', title: 'Wärmepumpe 10 kW', text: '', quantity: 1, unit: 'PIECES', unitPriceCents: 1_125_000, discountPercent: 0 },
      { id: 'b', title: 'Sole/Wasser', text: '', quantity: 1, unit: 'FLAT_RATE', unitPriceCents: 2_490_000, discountPercent: 0 },
    ],
  },
  {
    id: 'p2',
    type: 'POSITION',
    title: 'Montage',
    text: '',
    quantity: 16,
    unit: 'HOURS',
    unitPriceCents: 7_800,
    discountPercent: 0,
    alternatives: [],
  },
]
const offer = storedDocument({ discountPercent: 5 }, items) as unknown as Offer

describe('offer → invoice selection', () => {
  it('lists only positions with alternatives, with the differences', () => {
    const choices = conversionChoices(offer)
    expect(choices).toHaveLength(1)
    expect(choices[0]).toMatchObject({ positionId: 'p1', pos: '1.1', lineTotalCents: 885_600 })
    expect(choices[0]!.options.map((o) => [o.letter, o.differenceCents])).toEqual([
      ['A', 239_400],
      ['B', 1_604_400],
    ])
  })

  it('sends only chosen alternatives', () => {
    expect(selectionForApi({ p1: 'b', p2: null })).toEqual({ p1: 'b' })
  })

  it('computes the totals of the invoice for a selection', () => {
    const original = conversionTotals(offer, {})
    expect(original.positionsSumCents).toBe(calculateDocumentTotals(offer).positionsSumCents)
    const withA = conversionTotals(offer, { p1: 'a' })
    // The alternative replaces the position (its own price, no discount of the original).
    expect(withA.positionsSumCents).toBe(1_125_000 + 16 * 7_800)
    expect(withA.netCents).toBe(withA.positionsSumCents - Math.round(withA.positionsSumCents * 0.05))
  })
})
