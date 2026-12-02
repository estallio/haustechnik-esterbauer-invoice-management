// Test data for the editor tests (not imported by the app).
import { createEmptyDocument } from '@hte/shared'
import type { DocumentItem } from '@hte/shared'
import type { DocumentResult, StoredDocument } from '@/api/types'

export function storedDocument(overrides: Partial<StoredDocument> = {}, items: DocumentItem[] = []): StoredDocument {
  const doc = createEmptyDocument('OFFER', { id: 'doc-1', now: '2026-12-02T08:00:00.000Z' })
  return {
    ...doc,
    number: '2026-010',
    customer: { name: 'Familie Berger', address: 'Lindenweg 12\n4060 Leonding', uid: null, customerNumber: 'K-0001', isBusiness: false },
    items,
    customerId: null,
    siteId: null,
    version: 1,
    createdBy: null,
    statusLabel: 'In Arbeit',
    totals: { positionsSumCents: 0, discountCents: 0, netCents: 0, vatCents: 0, grossCents: 0 },
    ...overrides,
  } as StoredDocument
}

export const result = (document: StoredDocument): DocumentResult => ({ document, checks: [] })
