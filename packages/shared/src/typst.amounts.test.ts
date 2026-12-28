// Eigenschaftstest: Alle Beträge, die `toTypstData` an das PDF-Template gibt, stammen exakt aus
// `calculateDocumentTotals` (das Template rechnet nicht mehr selbst, siehe apps/pdf/templates/invoice-v2.typ).
import { describe, expect, it } from 'vitest'

import { calculateDocumentTotals } from './calc.ts'
import { createEmptyDocument } from './defaults.ts'
import { DocumentSchema } from './schemas.ts'
import type { Alternative, Document, DocumentItem } from './schemas.ts'
import { TypstInputSchema, toTypstData } from './typst.ts'
import type { Company, TypstAlternative, TypstPosition } from './typst.ts'

const company: Company = {
  name: 'Firma',
  address: 'Weg 1',
  place: '4020 Linz',
  tel: '0',
  email: 'a@b.at',
  website: 'b.at',
  iban: 'AT00',
  bic: 'X',
  uid: 'ATU0',
}

/** Deterministischer Zufall (mulberry32), damit Fehlschläge reproduzierbar sind. */
function prng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
  const pick = <T>(values: readonly T[]): T => values[int(0, values.length - 1)] as T
  return { next, int, pick }
}

const DISCOUNTS = [0, 0, 0, 0, 3, 5, 7.77, 10, 12.5, 15, 33.33, 100] as const
const DOCUMENT_DISCOUNTS = [0, 0, 0, 2.5, 3, 5, 7.77, 10, 33.33] as const
const VAT_RATES = [20, 20, 10, 13, 0, 19.5] as const

function randomDocument(seed: number): Document {
  const r = prng(seed)
  let nextId = 0
  const id = () => `i${nextId++}`
  const quantity = () => {
    const decimals = r.pick([0, 1, 2, 2, 3])
    const scale = 10 ** decimals
    return r.int(r.next() < 0.05 ? -5 * scale : 0, r.pick([10, 100, 1000]) * scale) / scale
  }
  const line = (): Omit<Alternative, 'id'> => ({
    title: 'x',
    text: '',
    unit: 'PIECES',
    // überwiegend positive Preise, einige Gutschriften; viele „halbe Cent“-Fälle durch 2–3 Nachkommastellen der Menge
    unitPriceCents: r.next() < 0.05 ? -r.int(1, 50_000) : r.int(0, r.pick([1_000, 50_000, 2_000_000])),
    quantity: quantity(),
    discountPercent: r.pick(DISCOUNTS),
  })
  const withGroups = r.next() < 0.6
  const items: DocumentItem[] = []
  if (withGroups && r.next() < 0.9) items.push({ id: id(), type: 'GROUP', title: 'G' })
  const count = r.int(0, 30)
  for (let i = 0; i < count; i++) {
    if (withGroups && r.next() < 0.2) items.push({ id: id(), type: 'GROUP', title: 'G' })
    const alternatives = Array.from({ length: r.pick([0, 0, 0, 1, 2]) }, () => ({ id: id(), ...line() }))
    items.push({ id: id(), type: 'POSITION', ...line(), alternatives })
  }
  if (withGroups && r.next() < 0.1) items.push({ id: id(), type: 'GROUP', title: 'leer' })
  const base = createEmptyDocument('INVOICE', { id: `d${seed}`, now: '2027-03-12T08:00:00.000Z' })
  return DocumentSchema.parse({ ...base, items, vatRate: r.pick(VAT_RATES), discountPercent: r.pick(DOCUMENT_DISCOUNTS) })
}

function expectLineAmounts(actual: TypstAlternative | TypstPosition, expected: { listTotalCents: number; discountCents: number; lineTotalCents: number }) {
  expect({ listTotalCents: actual.listTotalCents, discountCents: actual.discountCents, lineTotalCents: actual.lineTotalCents }).toEqual({
    listTotalCents: expected.listTotalCents,
    discountCents: expected.discountCents,
    lineTotalCents: expected.lineTotalCents,
  })
}

describe('toTypstData: Beträge = calculateDocumentTotals', () => {
  it('rechnet 486,90 € × 9,45 + 1,15 € × 0,5 wie die API (Brutto 5.522,15 €, nicht 5.522,12 €)', () => {
    const base = createEmptyDocument('INVOICE', { id: 'd', now: '2027-03-12T08:00:00.000Z' })
    const doc = DocumentSchema.parse({
      ...base,
      items: [
        { id: 'p1', type: 'POSITION', title: 'A', unit: 'HOURS', unitPriceCents: 48690, quantity: 9.45, alternatives: [] },
        { id: 'p2', type: 'POSITION', title: 'B', unit: 'PIECES', unitPriceCents: 115, quantity: 0.5, alternatives: [] },
      ],
    })
    const { data } = toTypstData(doc, company)
    const lines = data.positions.filter((p): p is TypstPosition => p.type === 'POSITION')
    expect(lines.map((p) => p.lineTotalCents)).toEqual([460121, 58]) // 4.601,205 → 4.601,21; 0,575 → 0,58
    expect(data.totals).toEqual({ positionsSumCents: 460179, documentDiscountCents: 0, netCents: 460179, vatCents: 92036, grossCents: 552215 })
    expect(data.totals.grossCents).toBe(calculateDocumentTotals(doc).grossCents)
  })

  it('liefert für 2.000 Zufallsbelege genau die Beträge der gemeinsamen Berechnung', () => {
    let positionsChecked = 0
    let alternativesChecked = 0
    let groupsChecked = 0
    for (let seed = 1; seed <= 2000; seed++) {
      const doc = randomDocument(seed)
      const input = toTypstData(doc, company)
      const { data } = input
      const totals = calculateDocumentTotals(doc)

      expect(TypstInputSchema.safeParse(input).success, `seed ${seed}`).toBe(true)
      const { ungroupedCents, ...documentTotals } = data.totals
      expect(documentTotals, `seed ${seed}`).toEqual({
        positionsSumCents: totals.positionsSumCents,
        documentDiscountCents: totals.documentDiscountCents,
        netCents: totals.netCents,
        vatCents: totals.vatCents,
        grossCents: totals.grossCents,
      })

      const positions = data.positions.filter((p): p is TypstPosition => p.type === 'POSITION')
      const groups = data.positions.filter((p) => p.type === 'GROUP')
      expect(positions).toHaveLength(totals.positions.length)
      expect(groups.map((g) => [g.id, g.pos, g.subtotalCents])).toEqual(totals.groups.map((g) => [g.id, g.pos, g.subtotalCents]))
      groupsChecked += groups.length
      // the rows of the printed summary add up to the sum of all positions
      if (groups.length > 0) {
        const groupSum = totals.groups.reduce((sum, group) => sum + group.subtotalCents, 0)
        expect(groupSum + (ungroupedCents ?? 0), `seed ${seed}`).toBe(totals.positionsSumCents)
      } else {
        expect(ungroupedCents).toBeUndefined()
      }

      positions.forEach((position, index) => {
        const expected = totals.positions[index]!
        const item = doc.items.filter((i) => i.type === 'POSITION')[index]!
        expect(position.id).toBe(expected.id)
        expect(position.priceCents).toBe(item.unitPriceCents)
        expectLineAmounts(position, expected)
        expect(position.alternatives).toHaveLength(expected.alternatives.length)
        position.alternatives.forEach((alternative, altIndex) => {
          const expectedAlt = expected.alternatives[altIndex]!
          expect(alternative.id).toBe(expectedAlt.id)
          expect(alternative.priceCents).toBe(item.alternatives[altIndex]!.unitPriceCents)
          expectLineAmounts(alternative, expectedAlt)
          expect(alternative.differenceCents).toBe(expectedAlt.differenceCents)
          alternativesChecked++
        })
        positionsChecked++
      })

      // Was das Template voraussetzt: Übertrag = Summe der gerundeten Zeilen, Gruppensumme = Summe ihrer Zeilen,
      // alle Beträge ganzzahlig.
      expect(positions.reduce((sum, p) => sum + p.lineTotalCents, 0)).toBe(data.totals.positionsSumCents)
      let current: number | null = null
      const sums = new Map<number, number>()
      data.positions.forEach((p, index) => {
        if (p.type === 'GROUP') {
          current = index
          sums.set(index, 0)
        } else if (current !== null) sums.set(current, (sums.get(current) ?? 0) + p.lineTotalCents)
      })
      for (const [index, sum] of sums) {
        const group = data.positions[index]
        expect(group?.type === 'GROUP' ? group.subtotalCents : undefined).toBe(sum)
      }
      const cents = JSON.stringify(data).match(/"\w+Cents":-?[\d.e+-]+/g) ?? []
      for (const entry of cents) expect(Number.isSafeInteger(Number(entry.split(':')[1])), entry).toBe(true)
    }
    // der Generator deckt die interessanten Fälle tatsächlich ab
    expect(positionsChecked).toBeGreaterThan(20_000)
    expect(alternativesChecked).toBeGreaterThan(10_000)
    expect(groupsChecked).toBeGreaterThan(2_000)
    // CPU-bound; the default 5 s is too tight while other suites run in parallel
  }, 60_000)
})
