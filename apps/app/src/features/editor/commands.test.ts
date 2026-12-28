import { describe, expect, it } from 'vitest'
import { articleLine } from './commands'
import { offeredQuantity } from './model'

const screw = {
  supplierId: 's1',
  supplierName: 'IMPEX',
  articleNo: 'S-1',
  shortText1: 'Schraube',
  shortText2: '',
  unit: 'UNIT' as const,
  catalogUnit: '100 Stk',
  unitQuantity: 100,
  listPriceCents: 450,
  purchasePriceCents: 200,
}

describe('catalog articles priced per 100', () => {
  it('keeps the exact price and says what one unit is', () => {
    expect(articleLine(screw, offeredQuantity(screw, 250))).toMatchObject({
      quantity: 2.5,
      unit: 'UNIT',
      text: 'Einheit: 100 Stk',
      unitPriceCents: 290,
      priceSource: { unitQuantity: 100, purchasePriceCents: 200 },
    })
  })

  it('converts only a typed quantity', () => {
    expect(offeredQuantity(screw, 1)).toBe(1)
    expect(offeredQuantity({ unitQuantity: 1 }, 250)).toBe(250)
    expect(offeredQuantity({}, 250)).toBe(250)
  })

  it('an article without any price comes with 0 to be filled in', () => {
    expect(articleLine({ ...screw, listPriceCents: null, purchasePriceCents: null }).unitPriceCents).toBe(0)
  })
})
