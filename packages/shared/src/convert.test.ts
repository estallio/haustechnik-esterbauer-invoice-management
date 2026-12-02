import { describe, expect, it } from 'vitest'

import sampleV2 from '../../../apps/pdf/templates/sample-v2.json' with { type: 'json' }
import { documentFromSample } from './__fixtures__/sample.ts'
import { calculateDocumentTotals } from './calc.ts'
import { convertOfferToInvoice } from './convert.ts'
import { DEFAULT_INVOICE_FOOTER_TEXT, DEFAULT_INVOICE_HEADER_TEXT, DEFAULT_OFFER_HEADER_TEXT } from './defaults.ts'
import { InvoiceSchema } from './schemas.ts'
import type { Offer, Position } from './schemas.ts'

function sampleOffer(): Offer {
  const document = documentFromSample(sampleV2)
  if (document.type !== 'OFFER') throw new Error('sample-v2.json ist ein Angebot')
  return document
}

function counter() {
  let n = 0
  return () => `new-${++n}`
}

const positions = (items: { type: string }[]) => items.filter((item): item is Position => item.type === 'POSITION')

describe('convertOfferToInvoice', () => {
  const options = { newId: counter(), now: '2027-05-02T09:00:00.000Z' }

  it('übernimmt die gewählte Alternative statt der Position', () => {
    const offer = sampleOffer()
    const invoice = convertOfferToInvoice(offer, { p21: 'p21a', p31: null }, { ...options, newId: counter() })

    expect(InvoiceSchema.safeParse(invoice).success).toBe(true)
    const invoicePositions = positions(invoice.items)
    expect(invoicePositions).toHaveLength(positions(offer.items).length)
    // 2.1 ist jetzt die Split-Wärmepumpe (ohne den 10 % Positionsrabatt der ursprünglichen Position)
    expect(invoicePositions[3]).toMatchObject({
      title: 'Luft/Wasser-Wärmepumpe 10 kW, Split',
      text: 'Leistungsreserve für den geplanten Dachausbau',
      quantity: 1,
      unit: 'PIECES',
      unitPriceCents: 1125000,
      discountPercent: 0,
    })
    // 3.1 bleibt (null = Original)
    expect(invoicePositions[8]).toMatchObject({ title: 'Warmwasser-Wärmepumpenspeicher 250 l', unitPriceCents: 298000 })
    // keine Alternativen mehr
    expect(invoicePositions.every((p) => p.alternatives.length === 0)).toBe(true)

    // Summe: 24.359,00 − 8.856,00 + 11.250,00 = 26.753,00
    const totals = calculateDocumentTotals(invoice)
    expect(totals.positionsSumCents).toBe(2675300)
    expect(totals.documentDiscountCents).toBe(133765)
  })

  it('setzt Rechnungsfelder wie die alte App', () => {
    const offer = { ...sampleOffer(), headline: 'Angebot', validUntil: '2027-04-30', status: 'ACCEPTED' as const }
    const invoice = convertOfferToInvoice(offer, {}, { ...options, newId: counter() })
    expect(invoice).toMatchObject({
      type: 'INVOICE',
      status: 'DRAFT',
      number: null,
      date: '2027-05-02',
      headline: 'Rechnung',
      headerText: offer.headerText,
      footerText: DEFAULT_INVOICE_FOOTER_TEXT,
      customer: offer.customer,
      servicePeriod: offer.servicePeriod,
      vatRate: 20,
      discountPercent: 5,
      sourceDocumentId: offer.id,
      createdAt: '2027-05-02T09:00:00.000Z',
      updatedAt: '2027-05-02T09:00:00.000Z',
      issuedAt: null,
    })
    expect('validUntil' in invoice).toBe(false)
    // eigene Überschrift bleibt
    expect(convertOfferToInvoice(sampleOffer(), {}, options).headline).toBe('Heizungstausch auf Wärmepumpe und Badsanierung')
    // Fußtext und Datum überschreibbar
    const custom = convertOfferToInvoice(sampleOffer(), {}, { ...options, footerText: 'Danke!', date: '2027-06-01' })
    expect(custom).toMatchObject({ footerText: 'Danke!', date: '2027-06-01' })
  })

  it('Einleitung: Standard-Angebotstext oder leer → Standard-Rechnungstext, eigener Text bleibt', () => {
    const base = sampleOffer()
    const convert = (headerText: string) => convertOfferToInvoice({ ...base, headerText }, {}, options).headerText
    expect(convert(DEFAULT_OFFER_HEADER_TEXT)).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(convert('')).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(convert('  \n')).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(convert('Sehr geehrter Herr Huber,')).toBe('Sehr geehrter Herr Huber,')
    expect(DEFAULT_INVOICE_HEADER_TEXT).toBe('Für die durchgeführten Arbeiten erlauben wir uns, wie folgt zu verrechnen:')
  })

  it('vergibt neue IDs und lässt das Angebot unverändert', () => {
    const offer = sampleOffer()
    const before = structuredClone(offer)
    const invoice = convertOfferToInvoice(offer, { p43: 'p43a' }, { ...options, newId: counter() })
    expect(offer).toEqual(before)
    const oldIds = new Set(offer.items.map((item) => item.id))
    expect(invoice.items.some((item) => oldIds.has(item.id))).toBe(false)
    expect(invoice.id).not.toBe(offer.id)
    expect(new Set(invoice.items.map((item) => item.id)).size).toBe(invoice.items.length)
    // Gruppenstruktur bleibt
    expect(invoice.items.filter((item) => item.type === 'GROUP').map((g) => g.title)).toEqual(
      offer.items.filter((item) => item.type === 'GROUP').map((g) => g.title),
    )
  })

  it('verwendet ohne newId-Option UUIDs', () => {
    const invoice = convertOfferToInvoice(sampleOffer(), {}, { now: options.now })
    expect(invoice.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('lehnt unbekannte Positionen und Alternativen ab', () => {
    expect(() => convertOfferToInvoice(sampleOffer(), { nope: 'p21a' }, options)).toThrow(/Position nope/)
    expect(() => convertOfferToInvoice(sampleOffer(), { p21: 'p43a' }, options)).toThrow(/keine Alternative p43a/)
  })

  it('übernimmt den Übergang der Steuerschuld', () => {
    const offer = { ...sampleOffer(), reverseCharge: true }
    expect(convertOfferToInvoice(offer, {}, options).reverseCharge).toBe(true)
    expect(convertOfferToInvoice(sampleOffer(), {}, options).reverseCharge).toBe(false)
  })

  it('übernimmt den Standort', () => {
    const site = { name: 'Baustelle Leonding', address: 'Bahnweg 2\n4060 Leonding' }
    expect(convertOfferToInvoice({ ...sampleOffer(), site }, {}, options).site).toEqual(site)
    expect(convertOfferToInvoice(sampleOffer(), {}, options).site).toBeNull()
  })
})
