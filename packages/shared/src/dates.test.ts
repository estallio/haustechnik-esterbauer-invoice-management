import { describe, expect, it } from 'vitest'
import { formatDate, isoDateInTimeZone, parseDate } from './dates.ts'

describe('parseDate', () => {
  it('liest österreichische Datumsangaben', () => {
    expect(parseDate('12.03.2027')).toBe('2027-03-12')
    expect(parseDate(' 1.3.2027 ')).toBe('2027-03-01')
    expect(parseDate('31.02.2027')).toBeNull()
  })

  it('lehnt Jahre unter 1000 ab (Tippfehler) – sonst entstünde ein ungültiges ISO-Datum', () => {
    for (const text of ['12.03.0206', '12.03.0000', '12.03.0999']) expect(parseDate(text)).toBeNull()
    expect(formatDate(parseDate('12.03.1000')!)).toBe('12.03.1000')
  })
})

describe('isoDateInTimeZone', () => {
  it('nimmt den Kalendertag in Wien, nicht in UTC', () => {
    expect(isoDateInTimeZone('2026-12-01T23:30:00.000Z')).toBe('2026-12-02')
    expect(isoDateInTimeZone('2026-06-30T22:15:00.000Z')).toBe('2026-07-01')
  })
})
