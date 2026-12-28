import { describe, expect, it } from 'vitest'

import { copyItems, groupItems } from './items.ts'
import type { DocumentItem } from './schemas.ts'

const position = (id: string, extra: Record<string, unknown> = {}): DocumentItem => ({
  id,
  type: 'POSITION',
  title: `Position ${id}`,
  text: '',
  quantity: 1,
  unit: 'PIECES',
  unitPriceCents: 1000,
  discountPercent: 0,
  alternatives: [],
  ...extra,
})
const group = (id: string, title = `Gruppe ${id}`): DocumentItem => ({ id, type: 'GROUP', title })

function counter() {
  let n = 0
  return () => `n${++n}`
}

const shape = (items: DocumentItem[]) => items.map((item) => (item.type === 'GROUP' ? `[${item.title}]` : item.id))

describe('groupItems', () => {
  const flat = [position('a'), position('b'), position('c'), position('d')]

  it('legt ohne Zuordnung eine Gruppe mit allen Positionen an', () => {
    const result = groupItems(flat, { newId: counter() })
    expect(shape(result)).toEqual(['[Allgemein]', 'a', 'b', 'c', 'd'])
    expect(result[0]).toEqual({ id: 'n1', type: 'GROUP', title: 'Allgemein' })
    expect(shape(groupItems(flat, { defaultTitle: 'Leistungen' }))).toEqual(['[Leistungen]', 'a', 'b', 'c', 'd'])
  })

  it('bildet Gruppen aus der Zuordnung und behält die Reihenfolge der Positionen', () => {
    const result = groupItems(flat, {
      groups: [
        { title: 'Bad', positionIds: ['c', 'd'] },
        { title: 'Heizung', positionIds: ['a', 'b'] },
      ],
    })
    expect(shape(result)).toEqual(['[Heizung]', 'a', 'b', '[Bad]', 'c', 'd'])
    // nicht zugeordnete Positionen → Standardgruppe (an der Stelle ihrer ersten Position)
    expect(shape(groupItems(flat, { groups: [{ title: 'Bad', positionIds: ['d', 'c'] }] }))).toEqual(['[Allgemein]', 'a', 'b', '[Bad]', 'c', 'd'])
    // Positionen behalten IDs und Inhalt
    expect(result.find((item) => item.id === 'c')).toEqual(flat[2])
  })

  it('lehnt Belege mit Gruppen, ohne Positionen und fehlerhafte Zuordnungen ab', () => {
    expect(() => groupItems([group('g'), position('a')])).toThrow('bereits Gruppen')
    expect(() => groupItems([])).toThrow('keine Positionen')
    expect(() => groupItems(flat, { groups: [{ title: 'X', positionIds: ['zz'] }] })).toThrow('Position zz')
    expect(() =>
      groupItems(flat, { groups: [{ title: 'X', positionIds: ['a'] }, { title: 'Y', positionIds: ['a'] }] }),
    ).toThrow('mehreren Gruppen')
    expect(() => groupItems(flat, { groups: [{ title: 'X', positionIds: [] }] })).toThrow('keine Positionen')
  })
})

describe('copyItems', () => {
  const alternative = { id: 'b1', title: 'Alternative', text: 'Text', quantity: 2, unit: 'HOURS' as const, unitPriceCents: 500, discountPercent: 10 }
  const source = [group('g1', 'Heizung'), position('a'), position('b', { alternatives: [alternative] }), group('g2', 'Bad'), position('c')]

  it('kopiert alle Elemente mit neuen IDs', () => {
    const result = copyItems(source, { newId: counter() })
    expect(shape(result)).toEqual(['[Heizung]', 'n2', 'n4', '[Bad]', 'n6'])
    expect(result[2]).toMatchObject({ title: 'Position b', alternatives: [{ ...alternative, id: 'n3' }] })
    expect(copyItems(source, { includeAlternatives: false }).flatMap((item) => (item.type === 'POSITION' ? item.alternatives : []))).toEqual([])
  })

  it('kopiert ausgewählte Gruppen (mit Positionen), Positionen und Alternativen (als Position) in der gewählten Reihenfolge', () => {
    const result = copyItems(source, { itemIds: ['c', 'g1', 'b1', 'a'], newId: counter() })
    expect(result.map((item) => item.title)).toEqual(['Position c', 'Heizung', 'Position a', 'Position b', 'Alternative'])
    expect(result[4]).toEqual({ ...alternative, id: 'n6', type: 'POSITION', alternatives: [] })
  })

  it('behält die Preisherkunft von Positionen und Alternativen', () => {
    const priceSource = {
      supplierId: 's1',
      supplierName: 'Holter',
      articleNo: '4711',
      listPriceCents: 500,
      purchasePriceCents: 400,
      origin: 'catalog' as const,
      date: '2026-12-01',
    }
    const items = [position('a', { priceSource, alternatives: [{ ...alternative, priceSource }] })]
    expect(copyItems(items)[0]).toMatchObject({ priceSource, alternatives: [{ priceSource }] })
    expect(copyItems(items, { itemIds: ['b1'] })[0]).toMatchObject({ type: 'POSITION', title: 'Alternative', priceSource })
    expect(copyItems([position('a')])[0]).not.toHaveProperty('priceSource')
  })

  it('lehnt unbekannte IDs ab', () => {
    expect(() => copyItems(source, { itemIds: ['nope'] })).toThrow('Element nope')
  })
})
