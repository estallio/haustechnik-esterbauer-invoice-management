import { describe, expect, it } from 'vitest'
import { AppTargetSchema, isListTarget, locationToTarget, sameTarget, targetKey, targetToLocation } from './targets'
import type { AppTarget } from './targets'

const routes: Record<string, string> = {
  '/belege': '/belege',
  '/belege/$id': '/belege/$id',
  '/kunden': '/kunden',
  '/kunden/$id': '/kunden/$id',
  '/artikel': '/artikel',
  '/einstellungen': '/einstellungen',
}

describe('targets', () => {
  const examples: AppTarget[] = [
    { page: 'documents' },
    { page: 'documents', filter: { type: 'INVOICE', view: 'open-invoices', q: 'huber', year: 2026, ids: ['a', 'b'] } },
    { page: 'document', id: 'd1' },
    { page: 'document', id: 'd1', positionId: 'p3' },
    { page: 'customers', q: 'berger', id: 'c1' },
    { page: 'customer', id: 'c1', tab: 'sites' },
    { page: 'catalog', q: 'pufferspeicher', supplierId: 's1' },
    { page: 'settings', section: 'numbers' },
  ]

  it.each(examples)('maps %j to a router location and back', (target) => {
    expect(AppTargetSchema.parse(target)).toEqual(target)
    const location = targetToLocation(target)
    const params = 'params' in location ? location.params : {}
    const back = locationToTarget(routes[location.to]!, params, location.search as Record<string, unknown>)
    expect(back).toEqual(target)
  })

  it('ignores invalid search params instead of failing', () => {
    expect(locationToTarget('/belege', {}, { type: 'NOPE', view: 'todo', year: 'abc' })).toEqual({
      page: 'documents',
      filter: { view: 'todo' },
    })
    expect(locationToTarget('/login', {}, {})).toBeNull()
  })

  it('identifies tabs by page and id', () => {
    expect(targetKey({ page: 'document', id: 'a', positionId: 'x' })).toBe(targetKey({ page: 'document', id: 'a' }))
    expect(targetKey({ page: 'documents', filter: { view: 'todo' } })).toBe('documents')
    expect(isListTarget({ page: 'catalog' })).toBe(true)
    expect(isListTarget({ page: 'customer', id: 'c' })).toBe(false)
    expect(sameTarget({ page: 'customers', q: 'a', id: undefined }, { page: 'customers', q: 'a' })).toBe(true)
  })

  it('rejects free URLs and unknown pages', () => {
    expect(AppTargetSchema.safeParse({ page: 'http://evil' }).success).toBe(false)
    expect(AppTargetSchema.safeParse({ page: 'document' }).success).toBe(false)
  })
})
