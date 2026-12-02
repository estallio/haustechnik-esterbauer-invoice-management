import { describe, expect, it } from 'vitest'

import { legacyDexieExport, legacyRxdbDump } from './__fixtures__/legacyDocuments.ts'
import { calculateDocumentTotals } from './calc.ts'
import { detectLegacyFormat, importLegacyDump, mapLegacyDocument } from './legacy.ts'
import { DocumentSchema } from './schemas.ts'

describe('Import RxDB-Dump (Electron-App v1.x)', () => {
  const result = importLegacyDump(legacyRxdbDump)

  it('erkennt das Format und übernimmt alle Belege', () => {
    expect(result.format).toBe('RXDB_DUMP')
    expect(result.skipped).toEqual([])
    expect(result.documents.map((d) => d.legacyId)).toEqual(['INVOICE-abc123', 'OFFER-old0'])
    for (const { document } of result.documents) expect(DocumentSchema.safeParse(document).success).toBe(true)
  })

  it('wandelt Rechnung mit Gruppen und Alternativen um', () => {
    const [entry] = result.documents
    expect(entry?.warnings).toEqual([])
    const document = entry!.document
    expect(document).toMatchObject({
      id: 'INVOICE-abc123',
      type: 'INVOICE',
      status: 'SENT',
      number: '2021-042',
      date: '2021-10-10',
      createdAt: '2021-10-10T00:00:00.000Z',
      updatedAt: '2021-10-10T00:01:40.000Z',
      deletedAt: null,
      customer: { name: 'Max Mustermann', address: 'Hauptstraße 1\n4020 Linz', uid: null, customerNumber: null },
      subject: 'Heizungstausch',
      headline: 'Rechnung',
      headerText: 'Wir erlauben uns zu verrechnen:',
      footerText: 'Vielen Dank für Ihren Auftrag!',
      vatRate: 20,
      discountPercent: 0,
      servicePeriod: null,
    })
    expect(document.items).toEqual([
      { id: 'g1', type: 'GROUP', title: 'Material' },
      {
        id: 'p1',
        type: 'POSITION',
        title: 'Wärmepumpe',
        text: 'inkl. Lieferung',
        quantity: 1,
        unit: 'PIECES',
        unitPriceCents: 850000,
        discountPercent: 0,
        alternatives: [
          { id: 'a1', title: 'Gasbrennwerttherme', text: '', quantity: 1, unit: 'PIECES', unitPriceCents: 420000, discountPercent: 0 },
        ],
      },
      { id: 'g2', type: 'GROUP', title: 'Arbeit' },
      {
        id: 'p2',
        type: 'POSITION',
        title: 'Montage',
        text: '',
        quantity: 12,
        unit: 'HOURS',
        unitPriceCents: 6550,
        discountPercent: 0,
        alternatives: [],
      },
    ])
    expect(calculateDocumentTotals(document).netCents).toBe(928600) // amount 9286 der alten App
  })

  it('setzt 20 % USt. bei Schema v0 ohne tax-Feld und meldet es', () => {
    const offer = result.documents[1]!
    expect(offer.document).toMatchObject({
      type: 'OFFER',
      vatRate: 20,
      number: '2020-001',
      date: '2020-09-13',
      customer: { name: 'Erika Musterfrau', address: '' },
    })
    expect(offer.warnings).toEqual(['USt.-Satz fehlte (altes Schema), 20 % angenommen.'])
  })
})

describe('Import Dexie-Export (Format v2)', () => {
  const result = importLegacyDump(legacyDexieExport)

  it('überspringt gelöschte Belege', () => {
    expect(result.format).toBe('EXPORT_V2')
    expect(result.documents.map((d) => d.legacyId)).toEqual(['OFFER-plain', 'INVOICE-loose'])
    expect(result.skipped).toEqual([
      { index: 1, legacyId: 'INVOICE-deleted', number: '2026-003', reason: 'Beleg wurde am 12.04.2026 gelöscht.' },
    ])
  })

  it('übernimmt gelöschte Belege mit deletedAt, wenn gewünscht', () => {
    const withDeleted = importLegacyDump(legacyDexieExport, { includeDeleted: true })
    expect(withDeleted.skipped).toEqual([])
    const deleted = withDeleted.documents.find((d) => d.legacyId === 'INVOICE-deleted')
    expect(deleted?.document.deletedAt).toBe('2026-04-12T13:20:00.000Z')
    expect(deleted?.document.date).toBe('2026-04-01') // 31.03. 23:33 UTC = 01.04. in Wien
  })

  it('rundet Preise auf Cent, korrigiert Einheiten und meldet Summenabweichungen', () => {
    const plain = result.documents[0]!
    expect(plain.document).toMatchObject({ type: 'OFFER', vatRate: 10, number: '2026-007', status: 'SENT', date: '2026-05-28' })
    const [p1, p2] = plain.document.items
    expect(p1).toMatchObject({ unitPriceCents: 1235, quantity: 2.5, unit: 'METERS' })
    expect(p2).toMatchObject({ unit: 'UNIT' })
    expect(plain.warnings).toEqual([
      'Position 1: Preis 12.345 hat mehr als 2 Nachkommastellen, auf 12,35 € gerundet.',
      'Position 2: unbekannte Einheit „KILO“, „Einheit“ (UNIT) angenommen.',
      'Nettosumme laut Altdaten 50,86 €, neu berechnet 50,88 € (Rundung je Position).',
    ])
  })

  it('repariert Gruppenregel und doppelte IDs', () => {
    const loose = result.documents[1]!
    expect(loose.document).toMatchObject({ number: null, status: 'DRAFT' })
    expect(loose.document.items.map((item) => [item.id, item.type, item.title])).toEqual([
      ['group-0', 'GROUP', 'Allgemein'],
      ['p1', 'POSITION', 'Anfahrt'],
      ['g1', 'GROUP', 'Arbeit'],
      ['item-3', 'POSITION', 'Montage'],
    ])
    expect(loose.warnings).toEqual([
      'Position 3: doppelte ID p1, neu vergeben (item-3).',
      'Positionen vor der ersten Gruppe in neue Gruppe „Allgemein“ verschoben.',
      'Positionsnummer „1.“ ist jetzt „1.1“.',
      'Positionsnummer „1.“ ist jetzt „2.“.',
      'Positionsnummer „1.1“ ist jetzt „2.1“.',
    ])
  })
})

describe('Import allgemein', () => {
  it('akzeptiert JSON-Strings und nackte Arrays', () => {
    expect(importLegacyDump(JSON.stringify(legacyRxdbDump)).documents).toHaveLength(2)
    const array = importLegacyDump(legacyRxdbDump.docs)
    expect(array.format).toBe('ARRAY')
    expect(array.documents).toHaveLength(2)
  })

  it('lehnt unbekannte Formate und neuere Versionen ab', () => {
    expect(detectLegacyFormat({ foo: 1 })).toBeNull()
    expect(() => importLegacyDump({ foo: 1 })).toThrow('Unbekanntes Export-Format')
    expect(() => importLegacyDump({ ...legacyDexieExport, version: 3 })).toThrow(/Version 3/)
  })

  it('überspringt kaputte Einträge statt abzubrechen', () => {
    const result = importLegacyDump({ docs: [42, { ...legacyRxdbDump.docs[1], id: 'ok' }, { ...legacyRxdbDump.docs[1], id: 'ok' }] })
    expect(result.documents.map((d) => d.legacyId)).toEqual(['ok'])
    expect(result.skipped.map((s) => [s.index, s.reason])).toEqual([
      [0, 'Kein Beleg-Objekt.'],
      [2, 'Doppelte Beleg-ID ok.'],
    ])
  })

  it('ergänzt fehlendes Datum und meldet fehlende Werte', () => {
    const mapped = mapLegacyDocument({
      _id: 'raw-1',
      type: 'OFFER',
      createdAt: 1700000000,
      _rev: '1-a',
      positions: [{ id: 'x', type: 'POSITION', title: 'ohne Preis', unit: 'PIECES', amount: '2,5' }],
    })
    expect(mapped.ok).toBe(true)
    if (!mapped.ok) return
    expect(mapped.document).toMatchObject({ id: 'raw-1', date: '2023-11-14', vatRate: 20 })
    expect(mapped.document.items[0]).toMatchObject({ quantity: 2.5, unitPriceCents: 0 })
    expect(mapped.warnings).toEqual([
      'Belegdatum fehlt, 14.11.2023 angenommen.',
      'USt.-Satz fehlte (altes Schema), 20 % angenommen.',
      'Kunde fehlt.',
      'Position 1: Preis fehlt oder ist ungültig, 0 € angenommen.',
    ])
  })
})
