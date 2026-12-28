import { calculateDocumentTotals } from '@hte/shared'
import type { DocumentItem, Position } from '@hte/shared'
import { describe, expect, it } from 'vitest'
import { parseDecimal, parseMoneyCents, parseRounded } from '@/lib/numbers'
import {
  addAlternative,
  convertToGroups,
  draftPatch,
  duplicateItem,
  findItem,
  insertGroup,
  insertPosition,
  moveAlternativeBefore,
  moveGroupBefore,
  moveItem,
  movePositionBefore,
  newPosition,
  removeItem,
  toBlocks,
  updateLine,
  withPurchase,
} from './model'
import type { Draft } from './model'

let n = 0
const id = () => `n${++n}`
const pos = (posId: string, title = posId, extra: Partial<Position> = {}): Position => ({
  ...newPosition({ title, unitPriceCents: 1000 }, () => posId),
  ...extra,
})
const group = (groupId: string, title = groupId): DocumentItem => ({ id: groupId, type: 'GROUP', title })
const ids = (items: readonly DocumentItem[]) => items.map((i) => i.id)

const grouped = (): DocumentItem[] => [group('g1'), pos('a'), pos('b'), group('g2'), pos('c'), pos('d')]

describe('insert', () => {
  it('inserts a position after a position, as first of a group, or at the end', () => {
    expect(ids(insertPosition(grouped(), 'a', pos('x')).items)).toEqual(['g1', 'a', 'x', 'b', 'g2', 'c', 'd'])
    expect(ids(insertPosition(grouped(), 'g2', pos('x')).items)).toEqual(['g1', 'a', 'b', 'g2', 'x', 'c', 'd'])
    expect(ids(insertPosition(grouped(), null, pos('x')).items)).toEqual(['g1', 'a', 'b', 'g2', 'c', 'd', 'x'])
  })

  it('adds a group with an empty position after the current block', () => {
    const result = insertGroup(grouped(), 'a', id)
    const blocks = toBlocks(result.items)
    expect(blocks.map((b) => b.group?.id)).toEqual(['g1', result.groupId, 'g2'])
    expect(blocks[1]!.positions.map((p) => p.id)).toEqual([result.id])
  })

  it('converts a plain list before adding the first group', () => {
    const result = insertGroup([pos('a'), pos('b')], 'b', id)
    const blocks = toBlocks(result.items)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]!.group?.title).toBe('Allgemein')
    expect(blocks[0]!.positions.map((p) => p.id)).toEqual(['a', 'b'])
    expect(result.items[0]!.type).toBe('GROUP')
  })

  it('„In Gruppen umwandeln“ keeps ids and order', () => {
    const items = convertToGroups([pos('a'), pos('b')], id)
    expect(items.map((i) => i.type)).toEqual(['GROUP', 'POSITION', 'POSITION'])
    expect(ids(items).slice(1)).toEqual(['a', 'b'])
  })

  it('adds alternatives with the quantity and unit of the position', () => {
    const items = [pos('a', 'A', { quantity: 3, unit: 'METERS' })]
    const result = addAlternative(items, 'a', () => 'alt1')!
    const found = findItem(result.items, 'alt1')
    expect(found?.kind).toBe('alternative')
    expect(found?.kind === 'alternative' && found.alternative).toMatchObject({ quantity: 3, unit: 'METERS', title: '' })
  })
})

describe('delete and duplicate', () => {
  it('removes positions, alternatives and whole groups', () => {
    expect(ids(removeItem(grouped(), 'b'))).toEqual(['g1', 'a', 'g2', 'c', 'd'])
    expect(ids(removeItem(grouped(), 'g1'))).toEqual(['g2', 'c', 'd'])
    const withAlt = addAlternative(grouped(), 'a', () => 'alt')!.items
    const removed = removeItem(withAlt, 'alt')
    expect(findItem(removed, 'alt')).toBeNull()
    expect(ids(removed)).toEqual(ids(grouped()))
  })

  it('duplicates with new ids right after the original', () => {
    const position = duplicateItem(grouped(), 'a', id)!
    expect(ids(position.items)).toEqual(['g1', 'a', position.id, 'b', 'g2', 'c', 'd'])
    const block = duplicateItem(grouped(), 'g1', id)!
    expect(block.items).toHaveLength(9)
    expect(new Set(ids(block.items)).size).toBe(9)
    expect(toBlocks(block.items)[1]!.group?.id).toBe(block.id)
  })
})

describe('move (buttons, Alt+↑/↓)', () => {
  it('moves within a group and across the group border', () => {
    expect(ids(moveItem(grouped(), 'a', 1))).toEqual(['g1', 'b', 'a', 'g2', 'c', 'd'])
    expect(ids(moveItem(grouped(), 'b', 1))).toEqual(['g1', 'a', 'g2', 'b', 'c', 'd'])
    expect(ids(moveItem(grouped(), 'c', -1))).toEqual(['g1', 'a', 'b', 'c', 'g2', 'd'])
    expect(ids(moveItem(grouped(), 'a', -1))).toEqual(ids(grouped()))
  })

  it('moves groups with their positions', () => {
    expect(ids(moveItem(grouped(), 'g2', -1))).toEqual(['g2', 'c', 'd', 'g1', 'a', 'b'])
    expect(ids(moveItem(grouped(), 'g2', 1))).toEqual(ids(grouped()))
  })

  it('moves positions in a plain list', () => {
    const items = [pos('a'), pos('b'), pos('c')]
    expect(ids(moveItem(items, 'c', -1))).toEqual(['a', 'c', 'b'])
  })

  it('moves alternatives within their position', () => {
    let items = addAlternative([pos('a')], 'a', () => 'x')!.items
    items = addAlternative(items, 'a', () => 'y')!.items
    const moved = moveItem(items, 'y', -1)
    expect((moved[0] as Position).alternatives.map((a) => a.id)).toEqual(['y', 'x'])
  })
})

describe('drag & drop', () => {
  it('inserts a position before another one, in its group', () => {
    expect(ids(movePositionBefore(grouped(), 'a', 'd'))).toEqual(['g1', 'b', 'g2', 'c', 'a', 'd'])
    expect(ids(movePositionBefore(grouped(), 'd', 'b'))).toEqual(['g1', 'a', 'd', 'b', 'g2', 'c'])
    expect(ids(movePositionBefore(grouped(), 'd', 'c'))).toEqual(['g1', 'a', 'b', 'g2', 'd', 'c'])
  })

  it('before a group header is the end of the group above, null the very end', () => {
    expect(ids(movePositionBefore(grouped(), 'a', 'g2'))).toEqual(['g1', 'b', 'a', 'g2', 'c', 'd'])
    expect(ids(movePositionBefore(grouped(), 'c', 'g2'))).toEqual(['g1', 'a', 'b', 'c', 'g2', 'd'])
    expect(ids(movePositionBefore(grouped(), 'a', null))).toEqual(['g1', 'b', 'g2', 'c', 'd', 'a'])
  })

  it('leaves the items unchanged for itself, unknown ids or non-positions', () => {
    expect(ids(movePositionBefore(grouped(), 'a', 'a'))).toEqual(ids(grouped()))
    expect(ids(movePositionBefore(grouped(), 'a', 'nope'))).toEqual(ids(grouped()))
    expect(ids(movePositionBefore(grouped(), 'g1', 'd'))).toEqual(ids(grouped()))
  })

  it('moves groups as blocks', () => {
    expect(ids(moveGroupBefore(grouped(), 'g1', null))).toEqual(['g2', 'c', 'd', 'g1', 'a', 'b'])
    expect(ids(moveGroupBefore(grouped(), 'g2', 'g1'))).toEqual(['g2', 'c', 'd', 'g1', 'a', 'b'])
    expect(ids(moveGroupBefore(grouped(), 'g1', 'g2'))).toEqual(ids(grouped()))
  })

  it('moves alternatives within their position', () => {
    let items = addAlternative([pos('a')], 'a', () => 'x')!.items
    items = addAlternative(items, 'a', () => 'y')!.items
    items = addAlternative(items, 'a', () => 'z')!.items
    const alts = (list: DocumentItem[]) => (list[0] as Position).alternatives.map((a) => a.id)
    expect(alts(moveAlternativeBefore(items, 'x', null))).toEqual(['y', 'z', 'x'])
    expect(alts(moveAlternativeBefore(items, 'z', 'x'))).toEqual(['z', 'x', 'y'])
    expect(alts(moveAlternativeBefore(items, 'x', 'z'))).toEqual(['y', 'x', 'z'])
  })

  it('keeps the totals when only the order changes', () => {
    const items = grouped()
    const before = calculateDocumentTotals({ items, vatRate: 20 }).positionsSumCents
    expect(calculateDocumentTotals({ items: movePositionBefore(items, 'a', null), vatRate: 20 }).positionsSumCents).toBe(before)
  })
})

describe('lines, pricing, patch', () => {
  it('updates positions and alternatives by id', () => {
    const items = addAlternative(grouped(), 'a', () => 'alt')!.items
    const next = updateLine(updateLine(items, 'a', { quantity: 2 }), 'alt', { unitPriceCents: 500 })
    const a = findItem(next, 'a')
    const alt = findItem(next, 'alt')
    expect(a?.kind === 'position' && a.position.quantity).toBe(2)
    expect(alt?.kind === 'alternative' && alt.alternative.unitPriceCents).toBe(500)
  })

  it('keeps a purchase source only while it has content', () => {
    const source = withPurchase(null, { purchasePriceCents: 1000 }, '2026-12-02')
    expect(source).toMatchObject({ purchasePriceCents: 1000, origin: 'manual', supplierId: null, date: '2026-12-02' })
    expect(withPurchase(source, { purchasePriceCents: null }, '2026-12-02')).toBeNull()
  })

  it('keeps a markup typed before the purchase price', () => {
    const source = withPurchase(null, { markupPercent: 25 }, '2026-12-02')
    expect(source).toMatchObject({ markupPercent: 25, purchasePriceCents: null })
    expect(withPurchase(source, { purchasePriceCents: 1000 }, '2026-12-02')).toMatchObject({ markupPercent: 25, purchasePriceCents: 1000 })
    expect(withPurchase(source, { markupPercent: null }, '2026-12-02')).toBeNull()
  })

  it('sends only changed fields', () => {
    const base = {
      type: 'OFFER',
      number: '2026-001',
      date: '2026-12-02',
      validUntil: null,
      status: 'DRAFT',
      customerId: null,
      customer: { name: 'A', address: '', uid: null, customerNumber: null, isBusiness: false },
      siteId: null,
      site: null,
      subject: '',
      projectName: '',
      headline: 'Angebot',
      headerText: '',
      footerText: '',
      vatRate: 20,
      discountPercent: 0,
      reverseCharge: false,
      servicePeriod: null,
      items: grouped(),
    } satisfies Draft
    expect(draftPatch(base, { ...base })).toEqual({})
    expect(draftPatch(base, { ...base, subject: 'Bad', items: moveItem(base.items, 'a', 1) })).toEqual({
      subject: 'Bad',
      items: moveItem(base.items, 'a', 1),
    })
    expect(draftPatch({ ...base, type: 'INVOICE' }, { ...base, type: 'INVOICE', validUntil: '2027-01-01' })).toEqual({})
  })
})

describe('German number input', () => {
  it('parses decimals, money and percentages', () => {
    expect(parseDecimal('1.234,56')).toBe(1234.56)
    expect(parseDecimal('1.234')).toBe(1234)
    expect(parseDecimal('12.5')).toBe(12.5)
    expect(parseDecimal('−3')).toBe(-3)
    expect(parseDecimal('abc')).toBeNull()
    expect(parseMoneyCents('9.840,00 €')).toBe(984000)
    expect(parseMoneyCents('0,005')).toBe(1)
    expect(parseRounded('10 %', 2)).toBe(10)
    expect(parseRounded('1,23456', 3)).toBe(1.235)
  })
})
