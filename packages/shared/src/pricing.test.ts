import { describe, expect, it } from 'vitest'

import { runChecks } from './checks.ts'
import { convertOfferToInvoice } from './convert.ts'
import { createEmptyDocument } from './defaults.ts'
import { PricingError, applyPricing, catalogPosition, positionMargin, suggestSalesPrice } from './pricing.ts'
import { toTypstData } from './typst.ts'
import company from '../../../apps/pdf/templates/company.example.json' with { type: 'json' }
import { DocumentSchema } from './schemas.ts'
import type { Offer, PriceSource } from './schemas.ts'

// Beispiel des Installateurs: Liste 1.000 €, Einkauf 600 €.
const prices = { listPriceCents: 100_000, purchasePriceCents: 60_000 }

const source = (purchasePriceCents: number | null, listPriceCents: number | null = 100_000): PriceSource => ({
  supplierId: 's1',
  supplierName: 'IMPEX',
  articleNo: 'A-1',
  listPriceCents,
  purchasePriceCents,
  origin: 'catalog',
  date: '2026-11-17',
})

describe('suggestSalesPrice', () => {
  it('rechnet den Aufschlag Cent-genau (kaufmännisch gerundet)', () => {
    expect(suggestSalesPrice(60_000, 50)).toBe(90_000)
    expect(suggestSalesPrice(1743, 20)).toBe(2092) // 20,916 → 20,92
    expect(suggestSalesPrice(1001, 12.5)).toBe(1126) // 1126,125 → 1126
    expect(suggestSalesPrice(1000, 0)).toBe(1000)
  })
})

describe('applyPricing', () => {
  it('setzt Einzelpreis und Positionsrabatt je Preisart', () => {
    expect(applyPricing(prices, { mode: 'list' })).toEqual({ unitPriceCents: 100_000, discountPercent: 0 })
    expect(applyPricing(prices, { mode: 'hiddenDiscount', percent: 10 })).toEqual({ unitPriceCents: 90_000, discountPercent: 0 })
    expect(applyPricing(prices, { mode: 'visibleDiscount', percent: 10 })).toEqual({ unitPriceCents: 100_000, discountPercent: 10 })
    expect(applyPricing(prices, { mode: 'markup', percent: 50 })).toEqual({ unitPriceCents: 90_000, discountPercent: 0 })
    expect(applyPricing(prices, { mode: 'custom', unitPriceCents: 90_000 })).toEqual({ unitPriceCents: 90_000, discountPercent: 0 })
  })

  it('meldet fehlende Preise', () => {
    expect(() => applyPricing({ listPriceCents: null, purchasePriceCents: 1000 }, { mode: 'list' })).toThrow(PricingError)
    expect(() => applyPricing({ listPriceCents: 1000, purchasePriceCents: null }, { mode: 'markup', percent: 20 })).toThrow('Einkaufspreis')
    expect(() => applyPricing(prices, { mode: 'custom' })).toThrow('Einzelpreis')
    expect(() => applyPricing({ listPriceCents: null, purchasePriceCents: null }, { mode: 'list' })).toThrow('kein Preis bekannt')
  })
})

describe('catalogPosition', () => {
  it('sagt bei Preisen je 100, was eine Einheit ist', () => {
    const position = catalogPosition(
      {
        supplierId: 's1',
        supplierName: 'IMPEX',
        articleNo: 'S-1',
        shortText1: 'Schraube',
        shortText2: 'M4',
        unit: 'UNIT',
        catalogUnit: '1000 Stk',
        unitQuantity: 1000,
        listPriceCents: 450,
        purchasePriceCents: 270,
      },
      { pricing: { mode: 'list' }, quantity: 0.25, date: '2026-12-01' },
    )
    expect(position).toMatchObject({
      text: 'M4\nEinheit: 1000 Stk',
      unit: 'UNIT',
      quantity: 0.25,
      unitPriceCents: 450,
      priceSource: { unitQuantity: 1000, purchasePriceCents: 270 },
    })
  })

  it('baut eine Position mit Preisherkunft', () => {
    const position = catalogPosition(
      {
        supplierId: 's1',
        supplierName: 'IMPEX',
        articleNo: 'A-1',
        shortText1: 'Gas-Brennwerttherme',
        shortText2: 'ecoTEC plus',
        extraText: 'inkl. Zubehör',
        unit: 'PIECES',
        ...prices,
      },
      { pricing: { mode: 'hiddenDiscount', percent: 10 }, quantity: 2, date: '2026-11-17' },
    )
    expect(position).toEqual({
      title: 'Gas-Brennwerttherme',
      text: 'ecoTEC plus\ninkl. Zubehör',
      quantity: 2,
      unit: 'PIECES',
      unitPriceCents: 90_000,
      discountPercent: 0,
      priceSource: source(60_000),
    })
  })
})

describe('positionMargin', () => {
  it('rechnet die Marge nach Positionsrabatt', () => {
    expect(positionMargin({ unitPriceCents: 100_000, discountPercent: 10, priceSource: source(60_000) })).toEqual({
      netUnitPriceCents: 90_000,
      purchasePriceCents: 60_000,
      marginCents: 30_000,
      marginPercent: 33.3,
      belowListPercent: 10,
    })
    expect(positionMargin({ unitPriceCents: 100_000, discountPercent: 0, priceSource: source(null) })).toBeNull()
    expect(positionMargin({ unitPriceCents: 100_000, discountPercent: 0 })).toBeNull()
    expect(positionMargin({ unitPriceCents: 0, discountPercent: 0, priceSource: source(500, null) })).toMatchObject({ marginPercent: null, belowListPercent: null })
  })
})

describe('Preisherkunft im Beleg', () => {
  const now = '2027-03-12T08:00:00.000Z'
  const offer = (unitPriceCents: number) =>
    DocumentSchema.parse({
      ...createEmptyDocument('OFFER', { id: 'o1', now }),
      customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
      items: [{ id: 'p1', type: 'POSITION', title: 'Therme', quantity: 1, unit: 'PIECES', unitPriceCents, priceSource: source(60_000) }],
    }) as Offer

  it('warnt, wenn der Verkaufspreis unter dem Einkaufspreis liegt', () => {
    const below = runChecks(offer(50_000)).find((c) => c.code === 'BELOW_PURCHASE_PRICE')
    expect(below).toMatchObject({ severity: 'warning', path: ['items', 0, 'unitPriceCents'] })
    expect(below?.message).toContain('unter dem Einkaufspreis')
    expect(runChecks(offer(90_000)).some((c) => c.code === 'BELOW_PURCHASE_PRICE')).toBe(false)
  })

  it('übernimmt die Preisherkunft beim Umwandeln in eine Rechnung', () => {
    const invoice = convertOfferToInvoice(offer(90_000), {}, { now })
    expect(invoice.items[0]).toMatchObject({ priceSource: source(60_000) })
  })
})

describe('Preisherkunft bleibt intern', () => {
  it('gelangt nicht in die PDF-Daten', () => {
    const document = DocumentSchema.parse({
      ...createEmptyDocument('INVOICE', { id: 'i1', now: '2027-03-12T08:00:00.000Z' }),
      customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
      items: [
        {
          id: 'p1',
          type: 'POSITION',
          title: 'Therme',
          quantity: 1,
          unit: 'PIECES',
          unitPriceCents: 90_000,
          priceSource: { ...source(61_234, 98_765), markupPercent: 47 },
          alternatives: [{ id: 'a1', title: 'Andere Therme', quantity: 1, unit: 'PIECES', unitPriceCents: 95_000, priceSource: source(65_432) }],
        },
      ],
    })
    const json = JSON.stringify(toTypstData(document, company))
    for (const secret of ['priceSource', 'purchase', 'IMPEX', 'A-1', '612,34', '61234', '654,32', '65432', '987,65', '98765', 'markup']) {
      expect(json).not.toContain(secret)
    }
  })
})
