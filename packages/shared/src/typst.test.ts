import { describe, expect, it } from 'vitest'

import company from '../../../apps/pdf/templates/company.example.json' with { type: 'json' }
import sampleNoGroups from '../../../apps/pdf/templates/sample-v2-firmenkunde.json' with { type: 'json' }
import sampleV2 from '../../../apps/pdf/templates/sample-v2.json' with { type: 'json' }
import { documentFromSample } from './__fixtures__/sample.ts'
import { createEmptyDocument } from './defaults.ts'
import { TypstInputSchema, formatServicePeriod, toTypstData } from './typst.ts'

describe('toTypstData', () => {
  it('reproduziert sample-v2.json (Angebot mit Gruppen, Alternativen, Rabatten)', () => {
    const result = toTypstData(documentFromSample(sampleV2), company)
    expect(result.data).toEqual(sampleV2)
    expect(JSON.parse(JSON.stringify(result.data))).toEqual(sampleV2)
    expect(result.company).toEqual(company)
    expect(TypstInputSchema.safeParse(result).success).toBe(true)
  })

  it('reproduziert sample-v2-firmenkunde.json (Rechnung ohne Gruppen an einen Firmenkunden, mit Betreff und UID)', () => {
    expect(toTypstData(documentFromSample(sampleNoGroups), company).data).toEqual(sampleNoGroups)
  })

  it('lässt leere optionale Felder weg und liefert leere Nummer für Entwürfe', () => {
    const draft = createEmptyDocument('INVOICE', { id: 'd', now: '2027-03-12T08:00:00.000Z' })
    const { data } = toTypstData(draft, company)
    expect(data).toEqual({
      type: 'INVOICE',
      documentId: '',
      date: '12.03.2027',
      customer: { name: '', address: '' },
      headline: 'Rechnung',
      headerText: '',
      tax: 20,
      positions: [],
      totals: { positionsSumCents: 0, documentDiscountCents: 0, netCents: 0, vatCents: 0, grossCents: 0 },
      footerText: draft.footerText,
    })
  })

  it('gibt die UID des Empfängers mit und formatiert den Leistungszeitraum', () => {
    const doc = {
      ...createEmptyDocument('INVOICE', { id: 'd', now: '2027-03-12T08:00:00.000Z' }),
      customer: { name: 'Firma', address: 'Weg 1', uid: 'ATU12345678', customerNumber: null, isBusiness: true },
      servicePeriod: { kind: 'RANGE' as const, from: '2027-03-01', to: '2027-03-15' },
    }
    const { data } = toTypstData(doc, company)
    expect(data.customer).toEqual({ name: 'Firma', address: 'Weg 1', uid: 'ATU12345678' })
    expect(data.servicePeriod).toBe('01.03.2027 – 15.03.2027')
    expect(formatServicePeriod({ kind: 'DATE', date: '2027-03-12' })).toBe('12.03.2027')
    expect(formatServicePeriod({ kind: 'RANGE', from: '2027-03-12', to: '2027-03-12' })).toBe('12.03.2027')
    expect(formatServicePeriod({ kind: 'TEXT', text: 'KW 16–18/2027' })).toBe('KW 16–18/2027')
  })

  it('mappt customer.customerNumber auf das Template-Feld customerId', () => {
    const base = createEmptyDocument('INVOICE', { id: 'd', now: '2027-03-12T08:00:00.000Z' })
    const withNumber = toTypstData({ ...base, customer: { ...base.customer, customerNumber: 'K-0412' } }, company).data
    expect(withNumber.customerId).toBe('K-0412')
    expect(withNumber.customer).not.toHaveProperty('customerNumber')
    expect(toTypstData(base, company).data).not.toHaveProperty('customerId')
  })

  it('gibt den Betreff mit, wenn gesetzt, aber nie die Projektbezeichnung', () => {
    const base = createEmptyDocument('OFFER', { id: 'd', now: '2027-03-12T08:00:00.000Z' })
    const withSubject = toTypstData({ ...base, subject: 'Badsanierung', projectName: 'Berger Leonding Bad' }, company).data
    expect(withSubject.subject).toBe('Badsanierung')
    expect(JSON.stringify(withSubject)).not.toContain('Berger Leonding Bad')
    expect(toTypstData({ ...base, subject: '  ' }, company).data).not.toHaveProperty('subject')
  })

  it('lehnt unvollständige Firmendaten ab', () => {
    const { uid: _uid, ...incomplete } = company
    expect(() => toTypstData(documentFromSample(sampleV2), incomplete as typeof company)).toThrow()
  })
})

describe('toTypstData – Übergang der Steuerschuld', () => {
  it('übergibt reverseCharge und USt. 0 aus der Berechnung', () => {
    const doc = { ...documentFromSample(sampleNoGroups), reverseCharge: true }
    const { data } = toTypstData(doc, company)
    expect(data.reverseCharge).toBe(true)
    expect(data.totals.vatCents).toBe(0)
    expect(data.totals.grossCents).toBe(data.totals.netCents)
  })

  it('lässt reverseCharge weg, wenn nicht gesetzt', () => {
    expect('reverseCharge' in toTypstData(documentFromSample(sampleNoGroups), company).data).toBe(false)
  })
})

describe('toTypstData – preview, letters, ungrouped positions', () => {
  const line = (id: string, unitPriceCents: number) => ({
    id,
    title: id,
    text: '',
    unit: 'PIECES' as const,
    quantity: 1,
    unitPriceCents,
    discountPercent: 0,
  })
  const position = (id: string, unitPriceCents: number, alternatives: ReturnType<typeof line>[] = []) => ({
    ...line(id, unitPriceCents),
    type: 'POSITION' as const,
    alternatives,
  })
  const group = { id: 'g', type: 'GROUP' as const, title: 'Heizung' }
  const base = createEmptyDocument('OFFER', { id: 'd', now: '2027-03-12T08:00:00.000Z' })

  it('sets the preview flag only on request', () => {
    expect(toTypstData(base, company, { preview: true }).data.preview).toBe(true)
    expect(toTypstData(base, company, { preview: false }).data).not.toHaveProperty('preview')
    expect(toTypstData(base, company).data).not.toHaveProperty('preview')
  })

  it('passes the letters of the alternatives, beyond Z as AA, AB', () => {
    const alternatives = Array.from({ length: 28 }, (_, i) => line(`a${i}`, 100))
    const [first] = toTypstData({ ...base, items: [position('p', 100, alternatives)] }, company).data.positions
    const letters = first?.type === 'POSITION' ? first.alternatives.map((a) => a.letter) : []
    expect([letters[0], letters[25], letters[26], letters[27]]).toEqual(['A', 'Z', 'AA', 'AB'])
  })

  it('passes the sum of the positions before the first group, only if there are any', () => {
    const totals = (items: (typeof group | ReturnType<typeof position>)[]) => toTypstData({ ...base, items }, company).data.totals
    expect(totals([position('a', 100), position('b', 250), group, position('c', 1000)]).ungroupedCents).toBe(350)
    expect(totals([group, position('c', 1000)])).not.toHaveProperty('ungroupedCents')
    expect(totals([position('a', 100)])).not.toHaveProperty('ungroupedCents')
  })
})
