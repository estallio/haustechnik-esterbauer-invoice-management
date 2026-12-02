import { describe, expect, it } from 'vitest'

import company from '../../../apps/pdf/templates/company.example.json' with { type: 'json' }
import sampleV2 from '../../../apps/pdf/templates/sample-v2.json' with { type: 'json' }
import { documentFromSample } from './__fixtures__/sample.ts'
import {
  checkDocumentDeletion,
  freedNumberCheck,
  hasErrors,
  issueDateCheck,
  issuedInvoiceChangeCheck,
  runChecks,
} from './checks.ts'
import type { Check, CheckContext } from './checks.ts'
import { createEmptyDocument } from './defaults.ts'
import { DocumentSchema } from './schemas.ts'
import type { Document, DocumentInput } from './schemas.ts'

const P = '{YYYY}-{SEQ:3}'
const now = '2027-03-12T08:00:00.000Z'

const position = (id: string, unitPriceCents = 10_000, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'POSITION' as const,
  title: `Position ${id}`,
  quantity: 1,
  unit: 'PIECES' as const,
  unitPriceCents,
  ...extra,
})
const group = (id: string) => ({ id, type: 'GROUP' as const, title: `Gruppe ${id}` })

/** Vollständige Rechnung ohne Befund. */
function invoice(overrides: Partial<DocumentInput> = {}): Document {
  return DocumentSchema.parse({
    ...createEmptyDocument('INVOICE', { id: 'i1', now }),
    customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
    servicePeriod: { kind: 'DATE', date: '2027-03-10' },
    items: [position('a')],
    ...overrides,
  })
}

const codes = (checks: Check[]) => checks.map((check) => check.code)
const find = (checks: Check[], code: string) => checks.find((check) => check.code === code)

describe('runChecks', () => {
  it('liefert nichts für eine vollständige Rechnung und ein vollständiges Angebot', () => {
    expect(runChecks(invoice(), { company })).toEqual([])
    const offer = documentFromSample(sampleV2)
    expect(runChecks(offer, { company })).toEqual([])
  })

  it('meldet fehlenden Kundennamen als Fehler, fehlende Anschrift je nach Betrag', () => {
    // 120 € brutto: Kleinbetragsrechnung (§ 11 Abs. 6 UStG) → Name und Anschrift nur Warnungen
    const checks = runChecks(invoice({ customer: { name: ' ', address: '' } }))
    expect(find(checks, 'CUSTOMER_NAME_MISSING')).toEqual({
      code: 'CUSTOMER_NAME_MISSING',
      severity: 'warning',
      message: 'Der Name des Kunden fehlt (bei Kleinbetragsrechnungen bis 400 € brutto keine Pflichtangabe).',
      path: ['customer', 'name'],
    })
    expect(find(checks, 'CUSTOMER_ADDRESS_MISSING')?.severity).toBe('warning')
    // über 400 € brutto: Pflichtangabe → Fehler
    const big = runChecks(invoice({ customer: { name: '', address: '' }, items: [position('a', 40_000)] }))
    expect(find(big, 'CUSTOMER_ADDRESS_MISSING')?.severity).toBe('error')
    expect(find(big, 'CUSTOMER_NAME_MISSING')).toMatchObject({ severity: 'error', message: 'Der Name des Kunden fehlt.' })
    const offer = runChecks(DocumentSchema.parse({ ...invoice(), type: 'OFFER', customer: { name: 'X', address: '' }, items: [position('a', 90_000)] }))
    expect(find(offer, 'CUSTOMER_ADDRESS_MISSING')?.severity).toBe('warning')
  })

  it('warnt bei Rechnungen ohne Leistungsdatum (optional, kein Fehler), bei Angeboten nicht', () => {
    const checks = runChecks(invoice({ servicePeriod: null }))
    expect(find(checks, 'SERVICE_PERIOD_MISSING')).toMatchObject({ severity: 'warning', path: ['servicePeriod'] })
    expect(hasErrors(checks)).toBe(false)
    expect(codes(runChecks(DocumentSchema.parse({ ...invoice({ servicePeriod: null }), type: 'OFFER' })))).not.toContain(
      'SERVICE_PERIOD_MISSING',
    )
    expect(codes(runChecks(invoice({ servicePeriod: { kind: 'TEXT', text: 'KW 16–18/2027' } })))).toEqual([])
  })

  it('warnt, wenn eine Rechnung als versendet/bezahlt markiert, aber nicht ausgestellt ist', () => {
    for (const status of ['SENT', 'PAID'] as const) {
      const checks = runChecks(invoice({ status }), { company })
      expect(checks).toEqual([
        {
          code: 'STATUS_NOT_ISSUED',
          severity: 'warning',
          message: expect.stringContaining('noch nicht ausgestellt'),
          path: ['status'],
        },
      ])
    }
    expect(find(runChecks(invoice({ status: 'PAID' })), 'STATUS_NOT_ISSUED')?.message).toContain('„Bezahlt“')
    // ausgestellt, Entwurf oder storniert: keine Warnung; Angebote: keine Warnung
    expect(runChecks(invoice({ status: 'PAID', issuedAt: now }), { company })).toEqual([])
    expect(runChecks(invoice({ status: 'CANCELLED' }), { company })).toEqual([])
    expect(codes(runChecks(DocumentSchema.parse({ ...invoice(), type: 'OFFER', status: 'SENT' }), { company }))).toEqual([])
  })

  it('meldet fehlende Positionen, Gruppenregel und leere Gruppen', () => {
    expect(find(runChecks(invoice({ items: [] })), 'NO_POSITIONS')?.severity).toBe('error')
    expect(find(runChecks(invoice({ items: [group('g')] })), 'NO_POSITIONS')?.severity).toBe('error')
    const misplaced = runChecks(invoice({ items: [position('a'), group('g'), position('b'), group('h')] }))
    expect(find(misplaced, 'GROUP_NOT_FIRST')).toMatchObject({ severity: 'warning', path: ['items', 0] })
    expect(find(misplaced, 'EMPTY_GROUP')).toMatchObject({ severity: 'info', path: ['items', 3], message: expect.stringContaining('Gruppe 2 „Gruppe h“') })
    expect(hasErrors(misplaced)).toBe(false)
  })

  it('warnt bei Positionen und Alternativen ohne Bezeichnung (leere Zeilen besonders), blockiert aber nicht', () => {
    const checks = runChecks(
      invoice({
        type: 'OFFER',
        items: [
          group('g'),
          position('a'),
          position('b', 0, { title: '  ' }),
          position('c', 2500, { title: '', alternatives: [{ id: 'x', title: 'Variante', quantity: 1, unit: 'PIECES', unitPriceCents: 3000 }, { id: 'y', title: '', quantity: 1, unit: 'PIECES', unitPriceCents: 0 }] }),
          position('d', 0, { title: '', text: 'nur Zusatztext' }),
        ],
      }),
    )
    const titles = checks.filter((c) => c.code === 'POSITION_TITLE_MISSING')
    expect(titles).toEqual([
      {
        code: 'POSITION_TITLE_MISSING',
        severity: 'warning',
        message: 'Position 1.2 ist leer (keine Bezeichnung, 0,00\u00a0€) – sie wird so gedruckt. Bezeichnung ergänzen oder Zeile löschen.',
        path: ['items', 2, 'title'],
      },
      { code: 'POSITION_TITLE_MISSING', severity: 'warning', message: 'Position 1.3 hat keine Bezeichnung.', path: ['items', 3, 'title'] },
      {
        code: 'POSITION_TITLE_MISSING',
        severity: 'warning',
        message: 'Alternative B zu Position 1.3 ist leer (keine Bezeichnung, 0,00\u00a0€) – sie wird so gedruckt. Bezeichnung ergänzen oder Zeile löschen.',
        path: ['items', 3, 'alternatives', 1, 'title'],
      },
      { code: 'POSITION_TITLE_MISSING', severity: 'warning', message: 'Position 1.4 hat keine Bezeichnung.', path: ['items', 4, 'title'] },
    ])
    expect(hasErrors(checks)).toBe(false)
    expect(codes(runChecks(invoice()))).not.toContain('POSITION_TITLE_MISSING')
  })

  it('meldet Summe 0 als Hinweis und negative Summe als Warnung', () => {
    expect(find(runChecks(invoice({ items: [position('a', 0)] })), 'TOTAL_ZERO')?.severity).toBe('info')
    const negative = find(runChecks(invoice({ items: [position('a', -5000)] })), 'TOTAL_NEGATIVE')
    expect(negative).toMatchObject({ severity: 'warning', message: 'Die Summe des Belegs ist negativ (−60,00\u00a0€ brutto).' })
    expect(codes(runChecks(invoice({ items: [] })))).not.toContain('TOTAL_ZERO')
  })

  it('warnt bei Rechnung > 10.000 € brutto an Unternehmen ohne UID', () => {
    const business = (uid: string | null, cents: number, type: 'INVOICE' | 'OFFER' = 'INVOICE', isBusiness = true) =>
      codes(
        runChecks(
          DocumentSchema.parse({
            ...invoice({ customer: { name: 'Bau GmbH', address: 'Linz', uid, isBusiness } }),
            type,
            items: [position('a', cents)],
          }),
        ),
      )
    // 833.334 Cent netto → 10.000,01 € brutto
    expect(business(null, 833_334)).toContain('RECIPIENT_UID_MISSING')
    expect(business(null, 833_333)).not.toContain('RECIPIENT_UID_MISSING') // genau 10.000 € (9.999,99 €)
    expect(business('ATU1', 2_000_000)).not.toContain('RECIPIENT_UID_MISSING')
    expect(business(null, 2_000_000, 'INVOICE', false)).not.toContain('RECIPIENT_UID_MISSING')
    expect(business(null, 2_000_000, 'OFFER')).not.toContain('RECIPIENT_UID_MISSING')
  })

  it('warnt bei Alternativen auf Rechnungen (nicht bei Angeboten)', () => {
    const items = [position('a', 100, { alternatives: [{ id: 'a1', title: 'Alt', quantity: 1, unit: 'PIECES', unitPriceCents: 200 }] })]
    expect(find(runChecks(invoice({ items })), 'ALTERNATIVES_ON_INVOICE')).toMatchObject({
      severity: 'warning',
      path: ['items', 0, 'alternatives'],
      message: expect.stringContaining('Position 1 hat Alternativen'),
    })
    expect(codes(runChecks(DocumentSchema.parse({ ...invoice({ items }), type: 'OFFER' })))).not.toContain('ALTERNATIVES_ON_INVOICE')
  })

  it('prüft Rabatte (Beleg, Position, Alternative)', () => {
    const items = [
      position('a', 100, {
        discountPercent: 120,
        alternatives: [{ id: 'a1', title: 'Alt', quantity: 1, unit: 'PIECES', unitPriceCents: 200, discountPercent: -1 }],
      }),
      position('b', 100, { discountPercent: 100 }),
    ]
    const checks = runChecks(DocumentSchema.parse({ ...invoice({ items }), type: 'OFFER', discountPercent: 100 }))
    expect(checks.filter((c) => c.code.startsWith('DISCOUNT'))).toEqual([
      { code: 'DISCOUNT_FULL', severity: 'warning', message: 'Belegrabatt: 100 % Rabatt – der Betrag ist 0,00 €.', path: ['discountPercent'] },
      {
        code: 'DISCOUNT_OUT_OF_RANGE',
        severity: 'error',
        message: 'Position 1: Rabatt 120 % liegt außerhalb von 0–100 %.',
        path: ['items', 0, 'discountPercent'],
      },
      {
        code: 'DISCOUNT_OUT_OF_RANGE',
        severity: 'error',
        message: 'Alternative zu Position 1: Rabatt −1 % liegt außerhalb von 0–100 %.',
        path: ['items', 0, 'alternatives', 0, 'discountPercent'],
      },
      { code: 'DISCOUNT_FULL', severity: 'warning', message: 'Position 2: 100 % Rabatt – der Betrag ist 0,00 €.', path: ['items', 1, 'discountPercent'] },
    ])
  })

  it('meldet fehlende Firmendaten bzw. fehlende Absender-UID als Fehler', () => {
    expect(find(runChecks(invoice(), { company: null }), 'COMPANY_MISSING')?.severity).toBe('error')
    expect(codes(runChecks(invoice()))).not.toContain('COMPANY_MISSING') // nicht geprüft
    // 120 € brutto: Kleinbetragsrechnung → UID des Absenders nur Warnung; darüber Fehler
    expect(find(runChecks(invoice(), { company: { ...company, uid: '' } }), 'COMPANY_UID_MISSING')?.severity).toBe('warning')
    const big = invoice({ items: [position('a', 40_000)] })
    expect(find(runChecks(big, { company: { ...company, uid: '' } }), 'COMPANY_UID_MISSING')?.severity).toBe('error')
    const offer = DocumentSchema.parse({ ...invoice(), type: 'OFFER' })
    expect(runChecks(offer, { company: { ...company, uid: '' } })).toEqual([])
  })

  describe('Nummern', () => {
    const used = [
      { number: '2027-001', date: '2027-01-10' },
      { number: '2027-002', date: '2027-02-10' },
      { number: '2027-004', date: '2027-04-10' },
    ]
    const numbers = (change?: { previousNumber: string | null }): CheckContext => ({
      numbers: { pattern: P, usedNumbers: used, ...(change ? { change } : {}) },
    })

    it('prüft eine geänderte Nummer mit allen Hinweisen von checkNumberChange', () => {
      const checks = runChecks(invoice({ number: '2027-003', date: '2027-03-12' }), numbers({ previousNumber: '2027-010' }))
      expect(checks).toEqual([
        {
          code: 'OUT_OF_SEQUENCE',
          severity: 'warning',
          message: 'Die Nummer liegt vor der zuletzt vergebenen Nummer 2027-004 – die Nummern sind dann nicht mehr fortlaufend.',
          path: ['number'],
        },
      ])
      const gap = runChecks(invoice({ number: '2027-009', date: '2027-05-01' }), numbers({ previousNumber: null }))
      expect(gap).toEqual([expect.objectContaining({ code: 'GAP', severity: 'warning', message: expect.stringContaining('2027-005 bis 2027-008') })])
    })

    it('prüft die gespeicherte Nummer ohne Änderungs-Hinweise', () => {
      // 003 liegt in der Lücke: bei einer Änderung „nicht fortlaufend“, gespeichert unauffällig
      expect(runChecks(invoice({ number: '2027-003', date: '2027-03-12' }), numbers())).toEqual([])
      expect(codes(runChecks(invoice({ number: '2026-001', date: '2027-03-12' }), numbers()))).toEqual(['DIFFERENT_YEAR'])
      expect(codes(runChecks(invoice({ number: 'R-17', date: '2027-03-12' }), numbers()))).toEqual(['PATTERN_MISMATCH'])
      expect(runChecks(invoice({ number: null }), numbers())).toEqual([])
    })

    it('meldet bei Angeboten Nummernhinweise nur als Hinweis, Duplikate immer als Fehler', () => {
      const offer = DocumentSchema.parse({ ...invoice({ number: '2027-009', date: '2027-05-01' }), type: 'OFFER' })
      expect(runChecks(offer, numbers({ previousNumber: null })).map((c) => [c.code, c.severity])).toEqual([['GAP', 'info']])
      const duplicate = runChecks(invoice({ number: '2027-002', date: '2027-03-12' }), numbers({ previousNumber: null }))
      expect(find(duplicate, 'DUPLICATE')?.severity).toBe('error')
      expect(hasErrors(duplicate)).toBe(true)
    })

    it('meldet eine entfernte Rechnungsnummer', () => {
      const checks = runChecks(invoice({ number: null }), numbers({ previousNumber: '2027-003' }))
      expect(checks).toEqual([
        { code: 'NUMBER_FREED', severity: 'warning', message: 'Rechnungsnummer 2027-003 wird frei – Lücke im Nummernkreis.', path: ['number'] },
      ])
    })
  })
})

describe('checkDocumentDeletion / freedNumberCheck', () => {
  const used = ['2027-016', '2027-017', '2027-019']

  it('meldet beim Löschen einer ausgestellten Rechnung, dass die Nummer gesperrt bleibt', () => {
    const issued = invoice({ number: '2027-018', issuedAt: now })
    expect(checkDocumentDeletion(issued, { pattern: P, usedNumbers: used })).toEqual([
      {
        code: 'NUMBER_RETIRED',
        severity: 'info',
        message: 'Rechnungsnummer 2027-018 wurde bereits ausgestellt und bleibt gesperrt – sie wird nicht erneut vergeben.',
        path: ['number'],
      },
    ])
  })

  it('warnt beim Löschen einer nicht ausgestellten Rechnung mit Nummer vor der Lücke', () => {
    expect(checkDocumentDeletion(invoice({ number: '2027-018' }), { pattern: P, usedNumbers: used })).toEqual([
      { code: 'NUMBER_FREED', severity: 'warning', message: 'Rechnungsnummer 2027-018 wird frei – Lücke im Nummernkreis.', path: ['number'] },
    ])
  })

  it('meldet die höchste Nummer als erneut vergebbar, Entwürfe ohne Nummer gar nicht', () => {
    const highest = checkDocumentDeletion(invoice({ number: '2027-020' }), { pattern: P, usedNumbers: used })
    expect(highest[0]?.message).toBe('Rechnungsnummer 2027-020 wird frei und als nächste Nummer erneut vergeben.')
    expect(checkDocumentDeletion(invoice({ number: null }), { pattern: P, usedNumbers: used })).toEqual([])
    const offer = freedNumberCheck({ type: 'OFFER', number: '2027-017', pattern: P, usedNumbers: used })
    expect(offer).toMatchObject({ severity: 'info', message: 'Angebotsnummer 2027-017 wird frei – Lücke im Nummernkreis.' })
    expect(freedNumberCheck({ type: 'INVOICE', number: 'Sonder-1', pattern: P, usedNumbers: used }).message).toBe(
      'Rechnungsnummer Sonder-1 wird frei.',
    )
  })
})

describe('Schwellen, Übergang der Steuerschuld, USt. 0', () => {
  const business = { name: 'Bau GmbH', address: 'Industriestraße 1\n4020 Linz', isBusiness: true }
  /** 20 % USt.: netto 833.333 → brutto 10.000,00 €; netto 833.334 → brutto 10.000,01 €. */
  const grossInvoice = (netCents: number, overrides: Partial<DocumentInput> = {}) =>
    invoice({ customer: business, items: [position('a', netCents)], ...overrides })

  it('UID des Empfängers: ab 10.000,01 € brutto an Unternehmen ein Fehler, bei 10.000,00 € nicht', () => {
    expect(codes(runChecks(grossInvoice(833_333), { company }))).toEqual([])
    const over = runChecks(grossInvoice(833_334), { company })
    expect(over).toEqual([
      {
        code: 'RECIPIENT_UID_MISSING',
        severity: 'error',
        message: 'Bei Rechnungen über 10.000 € brutto an Unternehmen ist die UID des Empfängers anzugeben.',
        path: ['customer', 'uid'],
      },
    ])
    expect(hasErrors(over)).toBe(true)
    expect(runChecks(grossInvoice(833_334, { customer: { ...business, uid: 'ATU12345678' } }), { company })).toEqual([])
    // Privatkunde: keine UID nötig
    expect(runChecks(grossInvoice(833_334, { customer: { ...business, isBusiness: false } }), { company })).toEqual([])
  })

  it('Kleinbetragsrechnung: bis 400,00 € brutto Name/Anschrift/Absender-UID nur Warnungen, ab 400,01 € Fehler', () => {
    const noCustomer = { name: '', address: '' }
    const small = runChecks(invoice({ customer: noCustomer, items: [position('a', 33_333)] }), { company: { ...company, uid: '' } })
    expect(small.map((c) => [c.code, c.severity])).toEqual([
      ['CUSTOMER_NAME_MISSING', 'warning'],
      ['CUSTOMER_ADDRESS_MISSING', 'warning'],
      ['COMPANY_UID_MISSING', 'warning'],
    ])
    expect(hasErrors(small)).toBe(false)
    const over = runChecks(invoice({ customer: noCustomer, items: [position('a', 33_334)] }), { company: { ...company, uid: '' } })
    expect(over.map((c) => [c.code, c.severity])).toEqual([
      ['CUSTOMER_NAME_MISSING', 'error'],
      ['CUSTOMER_ADDRESS_MISSING', 'error'],
      ['COMPANY_UID_MISSING', 'error'],
    ])
    // Angebote: Name bleibt immer ein Fehler
    const offer = DocumentSchema.parse({ ...invoice({ customer: noCustomer }), type: 'OFFER' })
    expect(find(runChecks(offer), 'CUSTOMER_NAME_MISSING')?.severity).toBe('error')
  })

  it('Übergang der Steuerschuld: USt. 0, UID des Empfängers Pflicht (Fehler), keine Kleinbetragsregel', () => {
    const rc = grossInvoice(10_000, { reverseCharge: true })
    const checks = runChecks(rc, { company: { ...company, uid: '' } })
    expect(checks.map((c) => [c.code, c.severity])).toEqual([
      ['REVERSE_CHARGE_UID_MISSING', 'error'],
      ['COMPANY_UID_MISSING', 'error'],
    ])
    expect(runChecks(grossInvoice(10_000, { reverseCharge: true, customer: { ...business, uid: 'ATU12345678' } }), { company })).toEqual([])
    // Angebot: nur Warnung
    const offer = DocumentSchema.parse({ ...rc, type: 'OFFER' })
    expect(find(runChecks(offer), 'REVERSE_CHARGE_UID_MISSING')?.severity).toBe('warning')
    // Über 10.000 €: nur ein UID-Befund
    expect(codes(runChecks(grossInvoice(2_000_000, { reverseCharge: true }), { company }))).toEqual(['REVERSE_CHARGE_UID_MISSING'])
  })

  it('warnt bei 0 % USt. ohne Übergang der Steuerschuld', () => {
    expect(find(runChecks(invoice({ vatRate: 0 }), { company }), 'VAT_ZERO')).toMatchObject({ severity: 'warning', path: ['vatRate'] })
    expect(codes(runChecks(invoice({ vatRate: 0, reverseCharge: true, customer: { ...business, uid: 'ATU1' } }), { company }))).toEqual([])
  })
})

describe('Prüfungen der API', () => {
  it('ausgestellte Rechnungen ändern, Ausstellungsdatum', () => {
    expect(issuedInvoiceChangeCheck('delete', '2027-018')).toMatchObject({
      code: 'ISSUED_INVOICE_DELETE',
      severity: 'error',
      message: expect.stringContaining('stornieren'),
    })
    expect(issuedInvoiceChangeCheck('renumber', '2027-018')).toMatchObject({ code: 'ISSUED_INVOICE_RENUMBER', path: ['number'] })
    expect(issueDateCheck('2027-03-01', '2027-03-12')).toMatchObject({
      code: 'DATE_SET_TO_ISSUE_DATE',
      severity: 'info',
      message: 'Das Rechnungsdatum wurde beim Ausstellen vom 01.03.2027 auf den 12.03.2027 (Ausstellungsdatum) gesetzt.',
    })
  })

  it('meldet bei Umnummerierung einer ausgestellten Nummer „bleibt gesperrt“ statt „wird frei“', () => {
    const used = [{ number: '2027-001' }, { number: '2027-005' }]
    const checks = runChecks(invoice({ number: '2027-006' }), {
      numbers: { pattern: P, usedNumbers: used, change: { previousNumber: '2027-002', previousNumberRetired: true } },
    })
    expect(codes(checks)).toEqual(['NUMBER_RETIRED'])
  })
})
