import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { formatDate, isoDateInTimeZone, parseDate } from './dates.ts'
import { DEFAULT_INVOICE_FOOTER_TEXT, DEFAULT_OFFER_FOOTER_TEXT, DEFAULT_OFFER_HEADER_TEXT, createEmptyDocument } from './defaults.ts'
import { alternativeLetter, derivePositionNumbers, positionLabel } from './positionNumbers.ts'
import {
  DiscountPercentSchema,
  DocumentItemsSchema,
  DocumentSchema,
  PercentSchema,
  QuantitySchema,
  ServicePeriodSchema,
  UnitPriceCentsSchema,
  statusLabel,
} from './schemas.ts'
import { unitText } from './units.ts'

const position = (id: string) => ({ id, type: 'POSITION' as const, title: id, quantity: 1, unit: 'PIECES' as const, unitPriceCents: 100 })
const group = (id: string) => ({ id, type: 'GROUP' as const, title: id })

describe('Positionsnummern', () => {
  it('ohne Gruppen: 1., 2., 3.', () => {
    const numbers = derivePositionNumbers([position('a'), position('b'), position('c')])
    expect([...numbers.values()]).toEqual(['1.', '2.', '3.'])
  })

  it('mit Gruppen: 1. / 1.1, 1.2 / 2. / 2.1', () => {
    const numbers = derivePositionNumbers([group('g1'), position('a'), position('b'), group('g2'), position('c'), group('g3')])
    expect(Object.fromEntries(numbers)).toEqual({ g1: '1.', a: '1.1', b: '1.2', g2: '2.', c: '2.1', g3: '3.' })
  })

  it('Buchstaben für Alternativen', () => {
    expect([0, 1, 25, 26, 27].map(alternativeLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB'])
    expect(positionLabel('4.')).toBe('4')
    expect(positionLabel('2.1')).toBe('2.1')
  })
})

describe('Schemas', () => {
  it('begrenzt Menge, Einzelpreis und Rabatt (Eingabefehler statt Überlauf)', () => {
    expect(QuantitySchema.safeParse(1_000_000).success).toBe(true)
    expect(QuantitySchema.safeParse(-1_000_000).success).toBe(true)
    expect(QuantitySchema.safeParse(1_000_000.001).success).toBe(false)
    expect(QuantitySchema.safeParse(1e20).success).toBe(false)
    expect(UnitPriceCentsSchema.safeParse(1_000_000_000).success).toBe(true)
    expect(UnitPriceCentsSchema.safeParse(1_000_000_001).success).toBe(false)
    expect(UnitPriceCentsSchema.safeParse(-1_000_000_001).success).toBe(false)
    expect(DiscountPercentSchema.safeParse(999.99).success).toBe(true)
    expect(DiscountPercentSchema.safeParse(150).success).toBe(true) // außerhalb 0–100: nur Prüfung
    expect(DiscountPercentSchema.safeParse(1000).success).toBe(false)
  })

  it('hat „Übergang der Steuerschuld“ standardmäßig aus', () => {
    const document = createEmptyDocument('INVOICE', { now: '2027-03-12T08:00:00.000Z' })
    expect(document.reverseCharge).toBe(false)
    expect(DocumentSchema.parse({ ...document, reverseCharge: true }).reverseCharge).toBe(true)
  })

  it('lässt Positionen vor der ersten Gruppe zu (Gruppenregel ist eine Prüfung, kein Schemafehler)', () => {
    expect(DocumentItemsSchema.safeParse([position('a'), position('b')]).success).toBe(true)
    expect(DocumentItemsSchema.safeParse([group('g'), position('a')]).success).toBe(true)
    expect(DocumentItemsSchema.safeParse([position('a'), group('g'), position('b')]).success).toBe(true)
  })

  it('verbietet doppelte IDs (auch bei Alternativen)', () => {
    const items = [{ ...position('a'), alternatives: [{ ...position('a'), type: undefined }] }]
    expect(DocumentItemsSchema.safeParse(items).success).toBe(false)
  })

  it('prüft Nachkommastellen von Menge und Prozent', () => {
    expect(QuantitySchema.safeParse(1.125).success).toBe(true)
    expect(QuantitySchema.safeParse(1.1255).success).toBe(false)
    expect(QuantitySchema.parse(0.1 + 0.2)).toBe(0.3) // 0.30000000000000004 wird bereinigt
    expect(PercentSchema.safeParse(33.33).success).toBe(true)
    expect(PercentSchema.safeParse(33.333).success).toBe(false)
    expect(PercentSchema.safeParse(101).success).toBe(false)
    expect(PercentSchema.safeParse(-1).success).toBe(false)
    // Rabatte: ohne Bereichsgrenze (Prüfung DISCOUNT_OUT_OF_RANGE), aber max. 2 Nachkommastellen
    expect(DiscountPercentSchema.safeParse(120).success).toBe(true)
    expect(DiscountPercentSchema.safeParse(-5).success).toBe(true)
    expect(DiscountPercentSchema.safeParse(2.555).success).toBe(false)
  })

  it('setzt Standardwerte und unterscheidet Angebot/Rechnung', () => {
    const base = {
      id: 'x',
      date: '2027-03-12',
      customer: { name: 'Test' },
      createdAt: '2027-03-12T08:00:00.000Z',
      updatedAt: '2027-03-12T08:00:00+01:00',
    }
    const offer = DocumentSchema.parse({ ...base, type: 'OFFER' })
    expect(offer).toMatchObject({
      number: null,
      status: 'DRAFT',
      vatRate: 20,
      discountPercent: 0,
      items: [],
      validUntil: null,
      servicePeriod: null,
      customer: { name: 'Test', address: '', uid: null, customerNumber: null },
    })
    expect(DocumentSchema.safeParse({ ...base, type: 'OFFER', status: 'PAID' }).success).toBe(false)
    expect(DocumentSchema.safeParse({ ...base, type: 'INVOICE', status: 'PAID' }).success).toBe(true)
    expect(DocumentSchema.safeParse({ ...base, type: 'INVOICE', status: 'ACCEPTED' }).success).toBe(false)
    expect(DocumentSchema.safeParse({ ...base, type: 'OFFER', number: '' }).success).toBe(false)
    expect(DocumentSchema.safeParse({ ...base, type: 'OFFER', date: '12.03.2027' }).success).toBe(false)
    expect(statusLabel({ type: 'INVOICE', status: 'SENT' })).toBe('Wartet auf Zahlung')
    expect(statusLabel({ type: 'OFFER', status: 'SENT' })).toBe('Beim Kunden')
  })

  it('lässt sich als JSON-Schema ausgeben (OpenAPI/MCP)', () => {
    expect(() => z.toJSONSchema(DocumentSchema, { io: 'input' })).not.toThrow()
    expect(() => z.toJSONSchema(DocumentSchema)).not.toThrow()
  })

  it('Leistungszeitraum: Tag, Zeitraum oder Freitext', () => {
    expect(ServicePeriodSchema.safeParse({ kind: 'DATE', date: '2027-03-12' }).success).toBe(true)
    expect(ServicePeriodSchema.safeParse({ kind: 'RANGE', from: '2027-03-01', to: '2027-03-15' }).success).toBe(true)
    expect(ServicePeriodSchema.safeParse({ kind: 'RANGE', from: '2027-03-15', to: '2027-03-01' }).success).toBe(false)
    expect(ServicePeriodSchema.safeParse({ kind: 'TEXT', text: 'KW 16–18/2027' }).success).toBe(true)
    expect(ServicePeriodSchema.safeParse({ kind: 'TEXT', text: '' }).success).toBe(false)
  })

  it('erzeugt leere Belege wie die alte App', () => {
    const invoice = createEmptyDocument('INVOICE', { id: 'i1', now: '2027-12-31T23:30:00.000Z' })
    expect(invoice).toMatchObject({ id: 'i1', type: 'INVOICE', headline: 'Rechnung', headerText: '', footerText: DEFAULT_INVOICE_FOOTER_TEXT })
    expect(invoice.date).toBe('2028-01-01') // Wien, UTC+1
    expect(invoice).toMatchObject({ number: null, exportedAt: null })
    const offer = createEmptyDocument('OFFER', { now: '2027-03-12T08:00:00.000Z' })
    expect(offer).toMatchObject({ headerText: DEFAULT_OFFER_HEADER_TEXT, footerText: DEFAULT_OFFER_FOOTER_TEXT })
  })
})

describe('Einheiten und Datum', () => {
  it('Einzahl nur bei Menge 1', () => {
    expect(unitText('HOURS', 1)).toBe('Stunde')
    expect(unitText('HOURS', 2)).toBe('Stunden')
    expect(unitText('HOURS', 0.5)).toBe('Stunden')
    expect(unitText('SET', 1)).toBe('Set')
    expect(unitText('UNIT', 1)).toBe('Einheit')
    expect(unitText('PIECES', 1)).toBe('Stück')
    expect(unitText('FLAT_RATE')).toBe('Pauschal')
  })

  it('formatiert und parst österreichische Datumsangaben', () => {
    expect(formatDate('2027-03-12')).toBe('12.03.2027')
    expect(parseDate('12.03.2027')).toBe('2027-03-12')
    expect(parseDate('1.3.2027')).toBe('2027-03-01')
    expect(parseDate('31.02.2027')).toBeNull()
    expect(isoDateInTimeZone('2026-03-31T23:33:20.000Z')).toBe('2026-04-01') // Sommerzeit
  })
})
