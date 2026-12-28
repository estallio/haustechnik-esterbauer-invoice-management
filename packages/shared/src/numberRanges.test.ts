import { describe, expect, it } from 'vitest'

import {
  DEFAULT_NUMBER_RANGES,
  hasHigherNumber,
  NumberRangesSchema,
  checkNumberChange,
  formatDocumentNumber,
  nextDocumentNumber,
  parseDocumentNumber,
  validateNumberPattern,
} from './numberRanges.ts'
import type { NumberWarningCode } from './numberRanges.ts'

const P = '{YYYY}-{SEQ:3}'

describe('Nummernmuster', () => {
  it('formatiert Nummern', () => {
    expect(formatDocumentNumber(P, { year: 2027, seq: 18 })).toBe('2027-018')
    expect(formatDocumentNumber(P, { year: 2027, seq: 1234 })).toBe('2027-1234')
    expect(formatDocumentNumber('R-{YY}/{SEQ:4}', { year: 2027, seq: 5 })).toBe('R-27/0005')
    expect(formatDocumentNumber('AN{SEQ}', { year: 2027, seq: 42 })).toBe('AN42')
  })

  it('zerlegt Nummern', () => {
    expect(parseDocumentNumber(P, '2027-018')).toEqual({ year: 2027, seq: 18 })
    expect(parseDocumentNumber(P, ' 2027-1000 ')).toEqual({ year: 2027, seq: 1000 })
    expect(parseDocumentNumber(P, '2027-18')).toBeNull()
    expect(parseDocumentNumber(P, '2027/018')).toBeNull()
    expect(parseDocumentNumber(P, '2027-000')).toBeNull()
    expect(parseDocumentNumber('R-{YY}/{SEQ:4}', 'R-27/0005')).toEqual({ year: 2027, seq: 5 })
    expect(parseDocumentNumber('A.{SEQ}', 'AX5')).toBeNull() // Punkt ist wörtlich
    expect(parseDocumentNumber('AN{SEQ}', 'AN42')).toEqual({ year: null, seq: 42 })
  })

  it('prüft Muster', () => {
    expect(validateNumberPattern(P)).toBeNull()
    expect(validateNumberPattern('{YYYY}')).toMatch(/SEQ/)
    expect(validateNumberPattern('{SEQ}-{SEQ}')).toMatch(/SEQ/)
    expect(validateNumberPattern('{YYYY}-{YY}-{SEQ}')).toMatch(/Jahr/)
    expect(validateNumberPattern('{FOO}-{SEQ}')).toMatch(/FOO/)
    expect(validateNumberPattern('{SEQ}-{')).toMatch(/Klammer/)
    expect(NumberRangesSchema.safeParse(DEFAULT_NUMBER_RANGES).success).toBe(true)
    expect(NumberRangesSchema.safeParse({ OFFER: { pattern: 'x' }, INVOICE: { pattern: P }, CUSTOMER: { pattern: P } }).success).toBe(false)
  })

  it('vergibt Angebotsnummern standardmäßig beim Anlegen, Rechnungsnummern beim Ausstellen, Kunden mit K-{SEQ:4}', () => {
    expect(DEFAULT_NUMBER_RANGES).toEqual({
      OFFER: { pattern: '{YYYY}-{SEQ:3}', assignOn: 'create' },
      INVOICE: { pattern: '{YYYY}-{SEQ:3}', assignOn: 'issue' },
      CUSTOMER: { pattern: 'K-{SEQ:4}' },
    })
    const parsed = NumberRangesSchema.parse({ OFFER: { pattern: P }, INVOICE: { pattern: P }, CUSTOMER: { pattern: 'K-{SEQ:4}' } })
    expect([parsed.OFFER.assignOn, parsed.INVOICE.assignOn]).toEqual(['create', 'issue'])
    expect(NumberRangesSchema.safeParse({ ...DEFAULT_NUMBER_RANGES, INVOICE: { pattern: P, assignOn: 'later' } }).success).toBe(false)
    expect(nextDocumentNumber('K-{SEQ:4}', ['K-0007', 'X-9999', null], '2027-01-01')).toBe('K-0008')
  })

  it('erkennt höhere Nummern (Lücke, wenn eine Nummer frei wird)', () => {
    expect(hasHigherNumber(P, '2027-002', ['2027-001', '2027-003'])).toBe(true)
    expect(hasHigherNumber(P, '2027-003', ['2027-001', '2027-002', '2028-009'])).toBe(false)
    expect(hasHigherNumber(P, 'frei', ['2027-001'])).toBeNull()
  })
})

describe('nächste Nummer', () => {
  it('beginnt jedes Jahr bei 1', () => {
    expect(nextDocumentNumber(P, [], '2027-03-12')).toBe('2027-001')
    expect(nextDocumentNumber(P, ['2026-118', '2026-119'], '2027-01-02')).toBe('2027-001')
  })

  it('setzt nach der höchsten Nummer fort (auch nach manuell vergebenen)', () => {
    expect(nextDocumentNumber(P, ['2027-001', '2027-002', '2027-017'], '2027-03-12')).toBe('2027-018')
    expect(nextDocumentNumber(P, ['2027-999'], '2027-12-30')).toBe('2027-1000')
    expect(nextDocumentNumber(P, [{ number: '2027-005', date: '2027-01-01' }, null, undefined, ''], '2027-03-12')).toBe('2027-006')
  })

  it('ignoriert Nummern, die nicht zum Muster passen', () => {
    expect(nextDocumentNumber(P, ['2027-003', 'Sonder-1', '2027/099'], '2027-03-12')).toBe('2027-004')
  })

  it('ignoriert laufende Nummern mit mehr als 9 Stellen (vertippt)', () => {
    expect(parseDocumentNumber(P, '2027-999999999')).toEqual({ year: 2027, seq: 999_999_999 })
    expect(parseDocumentNumber(P, '2027-1000000000')).toBeNull()
    expect(nextDocumentNumber(P, ['2027-003', '2027-1234567890123456789012'], '2027-03-12')).toBe('2027-004')
    // Höchstmögliche Nummer schon vergeben: nach der höchsten weiter, hinter der noch eine frei ist.
    expect(nextDocumentNumber(P, ['2027-003', '2027-999999998', '2027-999999999'], '2027-03-12')).toBe('2027-004')
    expect(nextDocumentNumber(P, ['2027-999999999'], '2027-03-12')).toBe('2027-001')
  })

  it('zählt ohne Jahr im Muster durchgehend', () => {
    expect(nextDocumentNumber('AN{SEQ:5}', ['AN00041', 'AN00007'], '2028-01-01')).toBe('AN00042')
  })
})

describe('checkNumberChange', () => {
  const used = [
    { number: '2027-015', date: '2027-03-01' },
    { number: '2027-016', date: '2027-03-05' },
    { number: '2027-018', date: '2027-03-10' },
    { number: '2026-120', date: '2026-12-30' },
  ]
  const codes = (number: string | null, extra: { previousNumber?: string | null; date?: string } = {}) =>
    checkNumberChange({ pattern: P, number, usedNumbers: used, date: extra.date ?? '2027-03-12', previousNumber: extra.previousNumber }).map(
      (w) => w.code,
    )

  it('keine Hinweise für die nächste fortlaufende Nummer oder ohne Nummer', () => {
    expect(codes('2027-019')).toEqual([])
    expect(codes(null)).toEqual([])
  })

  it('leere Nummer', () => {
    expect(codes('  ')).toEqual<NumberWarningCode[]>(['EMPTY'])
  })

  it('bereits vergeben', () => {
    const warnings = checkNumberChange({ pattern: P, number: '2027-016', usedNumbers: used, date: '2027-03-12' })
    expect(warnings.map((w) => w.code)).toEqual(['DUPLICATE'])
    expect(warnings[0]?.message).toBe('Die Nummer 2027-016 ist bereits an einen anderen Beleg vergeben.')
  })

  it('passt nicht zum Muster', () => {
    const warnings = checkNumberChange({ pattern: P, number: '27-19', usedNumbers: used, date: '2027-03-12' })
    expect(warnings).toEqual([
      { code: 'PATTERN_MISMATCH', message: 'Die Nummer 27-19 entspricht nicht dem Nummernkreis {YYYY}-{SEQ:3} (z. B. 2027-019).' },
    ])
  })

  it('anderes Jahr als das Belegdatum', () => {
    const warnings = checkNumberChange({ pattern: P, number: '2026-121', usedNumbers: used, date: '2027-03-12' })
    expect(warnings).toEqual([
      { code: 'DIFFERENT_YEAR', message: 'Das Jahr in der Nummer (2026) passt nicht zum Belegdatum (12.03.2027).' },
    ])
  })

  it('erzeugt eine Lücke', () => {
    expect(checkNumberChange({ pattern: P, number: '2027-020', usedNumbers: used, date: '2027-03-12' })).toEqual([
      { code: 'GAP', message: 'Die Nummer erzeugt eine Lücke: 2027-019 wird übersprungen.' },
    ])
    expect(checkNumberChange({ pattern: P, number: '2027-025', usedNumbers: used, date: '2027-03-12' })[0]?.message).toBe(
      'Die Nummer erzeugt eine Lücke: 2027-019 bis 2027-024 werden übersprungen.',
    )
    // erste Nummer des Jahres sollte 001 sein
    expect(codes('2028-005', { date: '2028-01-03' })).toEqual(['GAP'])
  })

  it('nicht fortlaufend (kleiner als die letzte Nummer)', () => {
    const warnings = checkNumberChange({ pattern: P, number: '2027-017', usedNumbers: used, date: '2027-03-12' })
    expect(warnings).toEqual([
      {
        code: 'OUT_OF_SEQUENCE',
        message: 'Die Nummer liegt vor der zuletzt vergebenen Nummer 2027-018 – die Nummern sind dann nicht mehr fortlaufend.',
      },
    ])
    // Datum zusätzlich vor einem Beleg mit kleinerer Nummer
    const both = checkNumberChange({ pattern: P, number: '2027-017', usedNumbers: used, date: '2027-03-04' })
    expect(both.map((w) => w.code)).toEqual(['OUT_OF_SEQUENCE', 'DATE_ORDER'])
    expect(both[1]?.message).toBe('Der Beleg 2027-016 hat eine kleinere Nummer, aber ein späteres Datum (05.03.2027).')
  })

  it('Datum vor dem eines Belegs mit kleinerer Nummer', () => {
    expect(codes('2027-019', { date: '2027-03-08' })).toEqual(['DATE_ORDER'])
  })

  it('bisherige Nummer wird frei', () => {
    // Beleg hatte 2027-016 und bekommt 2027-019 → 016 fehlt dann (018 existiert danach)
    const usedOthers = used.filter((u) => u.number !== '2027-016')
    const warnings = checkNumberChange({
      pattern: P,
      number: '2027-019',
      previousNumber: '2027-016',
      usedNumbers: usedOthers,
      date: '2027-03-12',
    })
    expect(warnings.map((w) => w.code)).toEqual(['PREVIOUS_NUMBER_FREED'])
    expect(warnings[0]?.message).toBe('Die bisherige Nummer 2027-016 wird frei – dadurch entsteht eine Lücke im Nummernkreis.')
    // eigene bisherige Nummer in usedNumbers zählt nicht als Dublette
    expect(codes('2027-016', { previousNumber: '2027-016', date: '2027-03-05' })).toEqual([])
    // letzte Nummer ändern erzeugt keine Lücke hinter sich
    expect(
      checkNumberChange({
        pattern: P,
        number: '2027-019',
        previousNumber: '2027-018',
        usedNumbers: used.filter((u) => u.number !== '2027-018'),
        date: '2027-03-12',
      }).map((w) => w.code),
    ).toEqual(['GAP'])
  })
})
