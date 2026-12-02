import { describe, expect, it } from 'vitest'

import sampleV2 from '../../../apps/pdf/templates/sample-v2.json' with { type: 'json' }
import sampleNoGroups from '../../../apps/pdf/templates/sample-v2-firmenkunde.json' with { type: 'json' }
import { documentFromSample } from './__fixtures__/sample.ts'
import {
  calculateAlternativeDifference,
  calculateDocumentDiscount,
  calculateDocumentTotals,
  calculateLine,
  calculateLineTotal,
  calculateListTotal,
  calculateVat,
} from './calc.ts'
import { eurosToCents, formatMoney, formatQuantity, percentOf, roundDiv, roundHalfUp } from './money.ts'
import type { DocumentItem } from './schemas.ts'

describe('Rundung', () => {
  it('rundet kaufmännisch (half-up, negativ weg von null)', () => {
    expect(roundDiv(5n, 10n)).toBe(1n)
    expect(roundDiv(4n, 10n)).toBe(0n)
    expect(roundDiv(15n, 10n)).toBe(2n)
    expect(roundDiv(-5n, 10n)).toBe(-1n)
    expect(roundDiv(-4n, 10n)).toBe(0n)
    expect(roundDiv(-15n, 10n)).toBe(-2n)
    expect(roundHalfUp(2.5)).toBe(3)
    expect(roundHalfUp(-2.5)).toBe(-3)
    expect(Object.is(roundHalfUp(-0.4), 0)).toBe(true)
  })

  it('wandelt Euro-Floats ohne Gleitkommafehler in Cent um', () => {
    expect(eurosToCents(1.005)).toBe(101) // 1.005 * 100 = 100.49999999999999
    expect(eurosToCents(38.5)).toBe(3850)
    expect(eurosToCents(0.1 + 0.2)).toBe(30)
    expect(eurosToCents(12.345)).toBe(1235)
    expect(eurosToCents(-12.345)).toBe(-1235)
  })

  it('rundet je Position einmal auf den Cent', () => {
    expect(calculateLineTotal({ unitPriceCents: 3850, quantity: 12 })).toBe(46200)
    expect(calculateLineTotal({ unitPriceCents: 1999, quantity: 0.333 })).toBe(666) // 665,667
    expect(calculateLineTotal({ unitPriceCents: 1, quantity: 0.5 })).toBe(1)
    expect(calculateLineTotal({ unitPriceCents: -1, quantity: 0.5 })).toBe(-1)
    expect(calculateLineTotal({ unitPriceCents: 1235, quantity: 2.5 })).toBe(3088) // 3087,5
    // große Werte bleiben exakt (BigInt)
    expect(calculateLineTotal({ unitPriceCents: 999_999_999, quantity: 99_999.999, discountPercent: 33.33 })).toBe(
      Number(roundDiv(999_999_999n * 99_999_999n * 6667n, 10_000_000n)),
    )
  })

  it('formatiert wie das PDF-Template', () => {
    expect(formatMoney(2435900)).toBe('24.359,00 €')
    expect(formatMoney(-121795)).toBe('−' + '1.217,95 €')
    expect(formatMoney(239400, { sign: true })).toBe('+2.394,00 €')
    expect(formatMoney(5)).toBe('0,05 €')
    expect(formatQuantity(1.5)).toBe('1,5')
    expect(formatQuantity(1000)).toBe('1.000')
    expect(formatQuantity(0.125)).toBe('0,125')
  })
})

describe('Rabatte', () => {
  it('zieht den Positionsrabatt vor dem Runden ab', () => {
    expect(calculateLine({ unitPriceCents: 984000, quantity: 1, discountPercent: 10 })).toEqual({
      listTotalCents: 984000,
      discountCents: 98400,
      lineTotalCents: 885600,
    })
    expect(calculateLineTotal({ unitPriceCents: 1990, quantity: 1, discountPercent: 2.5 })).toBe(1940) // 1940,25
    expect(calculateLineTotal({ unitPriceCents: 100, quantity: 1, discountPercent: 33.33 })).toBe(67) // 66,67
    expect(calculateLineTotal({ unitPriceCents: 72000, quantity: 2, discountPercent: 10 })).toBe(129600)
    expect(calculateListTotal({ unitPriceCents: 72000, quantity: 2, discountPercent: 10 })).toBe(144000)
    expect(calculateLineTotal({ unitPriceCents: 5000, quantity: 3, discountPercent: 100 })).toBe(0)
  })

  it('rechnet Belegrabatt und USt. auf ganze Cent', () => {
    expect(calculateDocumentDiscount(2435900, 5)).toBe(121795)
    expect(calculateDocumentDiscount(1001, 5)).toBe(50) // 50,05
    expect(calculateDocumentDiscount(1010, 5)).toBe(51) // 50,5
    expect(calculateVat(2314105, 20)).toBe(462821) // 4628,21
    expect(calculateVat(1000, 0)).toBe(0)
    expect(percentOf(333, 10)).toBe(33) // 33,3
  })

  it('kombiniert Positions- und Belegrabatt', () => {
    const items: DocumentItem[] = [
      { id: 'a', type: 'POSITION', title: 'A', text: '', quantity: 3, unit: 'PIECES', unitPriceCents: 3333, discountPercent: 10, alternatives: [] },
      { id: 'b', type: 'POSITION', title: 'B', text: '', quantity: 1.25, unit: 'HOURS', unitPriceCents: 7800, discountPercent: 0, alternatives: [] },
    ]
    const totals = calculateDocumentTotals({ items, vatRate: 20, discountPercent: 3 })
    // A: 99,99 × 0,9 = 89,991 → 89,99; B: 97,50
    expect(totals.positions.map((p) => p.lineTotalCents)).toEqual([8999, 9750])
    expect(totals.positionsSumCents).toBe(18749)
    expect(totals.documentDiscountCents).toBe(562) // 5,6247
    expect(totals.netCents).toBe(18187)
    expect(totals.vatCents).toBe(3637) // 36,374
    expect(totals.grossCents).toBe(21824)
  })
})

describe('Belegsummen sample-v2.json (mit Gruppen)', () => {
  const document = documentFromSample(sampleV2)
  const totals = calculateDocumentTotals(document)

  it('ergibt die Werte aus dem Rechnungsentwurf', () => {
    expect(totals.positionsSumCents).toBe(2435900) // 24.359,00
    expect(totals.documentDiscountCents).toBe(121795) // −5 % = 1.217,95
    expect(totals.netCents).toBe(2314105) // 23.141,05
    expect(totals.vatCents).toBe(462821) // 4.628,21
    expect(totals.grossCents).toBe(2776926) // 27.769,26
    expect(formatMoney(totals.grossCents)).toBe('27.769,26 €')
  })

  it('liefert Gruppensummen und Positionsnummern', () => {
    expect(totals.groups.map((g) => [g.pos, g.title, g.subtotalCents, g.positionCount])).toEqual([
      ['1.', 'Demontage und Entsorgung', 61500, 3],
      ['2.', 'Wärmepumpe', 1351600, 5],
      ['3.', 'Warmwasser', 347900, 3],
      ['4.', 'Bad und Sanitär', 592500, 6],
      ['5.', 'Regie und Nebenleistungen', 82400, 3],
    ])
    expect(totals.groups.reduce((sum, g) => sum + g.subtotalCents, 0)).toBe(totals.positionsSumCents)
    const p21 = totals.positions.find((p) => p.id === 'p21')
    expect(p21).toMatchObject({ pos: '2.1', groupId: 'g2', listTotalCents: 984000, lineTotalCents: 885600 })
    expect(totals.positions.find((p) => p.id === 'p44')).toMatchObject({ pos: '4.4', lineTotalCents: 129600, discountCents: 14400 })
  })

  it('zeigt Mehr-/Minderpreis der Alternativen gegenüber der rabattierten Position', () => {
    const diffs = totals.positions.flatMap((p) => p.alternatives.map((a) => [p.pos, a.letter, a.id, a.differenceCents]))
    expect(diffs).toEqual([
      ['2.1', 'A', 'p21a', 239400], // 11.250 − 8.856
      ['2.1', 'B', 'p21b', 1604400],
      ['3.1', 'A', 'p31a', 114000],
      ['4.3', 'A', 'p43a', 65000],
    ])
    expect(
      calculateAlternativeDifference({ unitPriceCents: 100000, quantity: 1 }, { unitPriceCents: 150000, quantity: 1, discountPercent: 10 }),
    ).toBe(-35000) // Minderpreis
  })

  it('zählt Alternativen nicht zur Summe', () => {
    const withoutAlternatives = calculateDocumentTotals({
      ...document,
      items: document.items.map((item) => (item.type === 'POSITION' ? { ...item, alternatives: [] } : item)),
    })
    expect(withoutAlternatives.positionsSumCents).toBe(totals.positionsSumCents)
  })
})

describe('Belegsummen ohne Gruppen', () => {
  const document = documentFromSample(sampleNoGroups)
  const totals = calculateDocumentTotals(document)

  it('hat keine Gruppen und nummeriert 1., 2., …', () => {
    expect(totals.groups).toEqual([])
    expect(totals.positions.slice(0, 3).map((p) => p.pos)).toEqual(['1.', '2.', '3.'])
    expect(totals.positions.every((p) => p.groupId === null)).toBe(true)
  })

  it('rechnet Netto, Rabatt, USt. und Brutto konsistent', () => {
    const sum = totals.positions.reduce((s, p) => s + p.lineTotalCents, 0)
    expect(totals.positionsSumCents).toBe(sum)
    expect(totals.documentDiscountCents).toBe(calculateDocumentDiscount(sum, 5))
    expect(totals.netCents).toBe(sum - totals.documentDiscountCents)
    expect(totals.vatCents).toBe(calculateVat(totals.netCents, 20))
    expect(totals.grossCents).toBe(totals.netCents + totals.vatCents)
  })

  it('kommt ohne Positionen auf 0', () => {
    expect(calculateDocumentTotals({ items: [], vatRate: 20, discountPercent: 10 })).toMatchObject({
      positionsSumCents: 0,
      documentDiscountCents: 0,
      netCents: 0,
      vatCents: 0,
      grossCents: 0,
    })
  })
})

describe('Übergang der Steuerschuld', () => {
  it('rechnet ohne USt., unabhängig vom USt.-Satz', () => {
    const items = [{ id: 'a', type: 'POSITION' as const, title: 'A', text: '', quantity: 2, unit: 'HOURS' as const, unitPriceCents: 6500, discountPercent: 0, alternatives: [] }]
    expect(calculateDocumentTotals({ items, vatRate: 20, reverseCharge: true })).toMatchObject({ netCents: 13_000, vatCents: 0, grossCents: 13_000 })
    expect(calculateDocumentTotals({ items, vatRate: 20 })).toMatchObject({ vatCents: 2_600, grossCents: 15_600 })
  })
})
