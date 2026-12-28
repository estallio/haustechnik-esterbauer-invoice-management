import { describe, expect, it } from 'vitest'
import { documentState } from './documentState'

const base = { statusLabel: 'X', issuedAt: null }

describe('documentState', () => {
  it('marks invoices overdue after the payment term', () => {
    expect(documentState({ ...base, type: 'INVOICE', status: 'SENT', date: '2026-11-10' }, '2026-11-20')).toMatchObject({
      tone: 'open',
      todo: false,
    })
    expect(documentState({ ...base, type: 'INVOICE', status: 'SENT', date: '2026-11-01' }, '2026-11-20')).toEqual({
      label: '5 Tage überfällig',
      tone: 'late',
      todo: true,
    })
    // issued later than the document date: the term starts at issuing
    expect(
      documentState({ ...base, type: 'INVOICE', status: 'SENT', date: '2026-10-01', issuedAt: '2026-11-15T09:00:00Z' }, '2026-11-20').tone,
    ).toBe('open')
  })

  it('counts the payment term from the day of issue in Vienna', () => {
    // 00:30 on 2 November in Vienna, still 1 November in UTC
    const doc = { ...base, type: 'INVOICE', status: 'SENT', date: '2026-10-01', issuedAt: '2026-11-01T23:30:00Z' } as const
    expect(documentState(doc, '2026-11-16').tone).toBe('open')
    expect(documentState(doc, '2026-11-17').label).toBe('1 Tag überfällig')
  })

  it('needs a follow-up for offers waiting long or accepted', () => {
    expect(documentState({ ...base, type: 'OFFER', status: 'SENT', date: '2026-11-15' }, '2026-11-20')).toMatchObject({
      label: 'X',
      todo: false,
    })
    expect(documentState({ ...base, type: 'OFFER', status: 'SENT', date: '2026-10-20' }, '2026-11-20')).toMatchObject({
      label: '31 Tage beim Kunden',
      todo: true,
    })
    expect(documentState({ ...base, type: 'OFFER', status: 'ACCEPTED', date: '2026-10-20' }, '2026-11-20')).toMatchObject({
      tone: 'ok',
      todo: true,
    })
    expect(documentState({ ...base, type: 'OFFER', status: 'INVOICED', date: '2026-10-20' }, '2026-11-20')).toMatchObject({
      tone: 'off',
      todo: false,
    })
  })
})
