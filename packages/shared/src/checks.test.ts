import { describe, expect, it } from 'vitest'

import { checkDocument } from './checks.ts'

describe('checkDocument (UID des Empfängers)', () => {
  const business = { uid: null, isBusiness: true }
  it('warnt bei Rechnung > 10.000 € brutto an Unternehmen ohne UID', () => {
    expect(checkDocument({ type: 'INVOICE', customer: business, grossCents: 1_000_001 }).map((w) => w.code)).toEqual([
      'RECIPIENT_UID_MISSING',
    ])
  })
  it('warnt nicht bei genau 10.000 €, mit UID, bei Privatkunden oder Angeboten', () => {
    expect(checkDocument({ type: 'INVOICE', customer: business, grossCents: 1_000_000 })).toEqual([])
    expect(checkDocument({ type: 'INVOICE', customer: { uid: 'ATU1', isBusiness: true }, grossCents: 2_000_000 })).toEqual([])
    expect(checkDocument({ type: 'INVOICE', customer: { uid: null, isBusiness: false }, grossCents: 2_000_000 })).toEqual([])
    expect(checkDocument({ type: 'OFFER', customer: business, grossCents: 2_000_000 })).toEqual([])
  })
})
