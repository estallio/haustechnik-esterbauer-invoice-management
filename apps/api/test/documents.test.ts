import { DEFAULT_INVOICE_HEADER_TEXT, DEFAULT_OFFER_HEADER_TEXT, calculateDocumentTotals, convertOfferToInvoice } from '@hte/shared'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { documentNumbers, documents } from '../src/db/schema/index.ts'
import {
  ServiceError,
  convertOffer,
  createCustomer,
  createDocument,
  deleteDocument,
  duplicateDocument,
  getDocument,
  listDocuments,
  toDomainDocument,
  updateDocument,
} from '../src/services/index.ts'
import type { DocumentCreateInput } from '../src/services/index.ts'
import { sampleOfferInput, sampleTotals } from './fixtures.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

async function expectServiceError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ServiceError)
  expect((error as ServiceError).code).toBe(code)
  return error as ServiceError
}

const invoice = (overrides: Partial<Extract<DocumentCreateInput, { type: 'INVOICE' }>> = {}): DocumentCreateInput => ({
    type: 'INVOICE',
    date: '2027-03-01',
    customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
    items: [{ type: 'POSITION', title: 'Montage', quantity: 2, unit: 'HOURS', unitPriceCents: 6500 }],
    ...overrides,
  })

describe('numbers and reservations', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
  })
  afterAll(() => t.close())

  it('assigns the next number per type and year and reserves it', async () => {
    const a = await createDocument(t.ctx, invoice())
    const b = await createDocument(t.ctx, invoice({ date: '2027-03-02' }))
    const offer = await createDocument(t.ctx, { type: 'OFFER', date: '2027-03-02' })
    const nextYear = await createDocument(t.ctx, invoice({ date: '2028-01-02' }))
    expect([a.document.number, b.document.number, offer.document.number, nextYear.document.number]).toEqual([
      '2027-001',
      '2027-002',
      '2027-001',
      '2028-001',
    ])
    const reservation = await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, a.document.id))
    expect(reservation).toMatchObject([{ type: 'INVOICE', number: '2027-001' }])
    expect(a.warnings).toEqual([])
    expect(a.document).toMatchObject({ status: 'DRAFT', statusLabel: 'In Arbeit', version: 1, headline: 'Rechnung' })
    expect(a.document.footerText).toContain('Vielen Dank')
  })

  it('handles concurrent creates without duplicates', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => createDocument(t.ctx, invoice({ date: '2029-05-01' }))))
    const numbers = results.map((r) => r.document.number).sort()
    expect(numbers).toEqual(['2029-001', '2029-002', '2029-003', '2029-004', '2029-005', '2029-006'])
  })

  it('edits a number with warnings and moves the reservation', async () => {
    const created = await createDocument(t.ctx, invoice({ date: '2027-03-05' })) // 2027-003
    expect(created.document.number).toBe('2027-003')
    const updated = await updateDocument(t.ctx, created.document.id, { version: 1, number: '2027-010' })
    expect(updated.document.number).toBe('2027-010')
    expect(updated.document.version).toBe(2)
    expect(updated.warnings.map((w) => w.code)).toEqual(['GAP'])
    expect(updated.warnings[0]?.message).toContain('2027-003 bis 2027-009')
    const rows = await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, created.document.id))
    expect(rows.map((r) => r.number)).toEqual(['2027-010'])
    // The old number is free again, the sequence continues after the highest number.
    const next = await createDocument(t.ctx, invoice({ date: '2027-03-06' }))
    expect(next.document.number).toBe('2027-011')
    const manualOld = await createDocument(t.ctx, invoice({ date: '2027-03-06', number: '2027-003' }))
    expect(manualOld.document.number).toBe('2027-003')
    expect(manualOld.warnings.map((w) => w.code)).toContain('OUT_OF_SEQUENCE')
  })

  it('rejects a number taken by another document (409 via REST)', async () => {
    await expectServiceError(createDocument(t.ctx, invoice({ number: '2027-001' })), 'number_conflict')
    const doc = await createDocument(t.ctx, invoice({ date: '2027-04-01' }))
    const cookie = await signIn(t.app)
    const res = await api(t.app, cookie)('PATCH', `/api/documents/${doc.document.id}`, { version: 1, number: '2027-002' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'number_conflict', message: expect.stringContaining('2027-002') })
    // Same number for the other type is fine.
    const offer = await createDocument(t.ctx, { type: 'OFFER', date: '2027-04-01', number: '2027-002' })
    expect(offer.document.number).toBe('2027-002')
  })

  it('keeps the reservation of a deleted document', async () => {
    const doc = await createDocument(t.ctx, invoice({ date: '2030-01-10' }))
    expect(doc.document.number).toBe('2030-001')
    const deleted = await deleteDocument(t.ctx, doc.document.id, { version: 1 })
    expect(deleted.deletedAt).not.toBeNull()
    await expectServiceError(getDocument(t.ctx, doc.document.id), 'not_found')
    expect((await getDocument(t.ctx, doc.document.id, { includeDeleted: true })).number).toBe('2030-001')
    const next = await createDocument(t.ctx, invoice({ date: '2030-01-11' }))
    expect(next.document.number).toBe('2030-002')
    await expectServiceError(createDocument(t.ctx, invoice({ date: '2030-01-11', number: '2030-001' })), 'number_conflict')
  })

  it('allows documents without number and removing a number', async () => {
    const draft = await createDocument(t.ctx, invoice({ number: null }))
    expect(draft.document.number).toBeNull()
    const numbered = await createDocument(t.ctx, invoice({ date: '2031-02-01' }))
    const cleared = await updateDocument(t.ctx, numbered.document.id, { version: 1, number: null })
    expect(cleared.document.number).toBeNull()
    expect(await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, numbered.document.id))).toEqual([])
  })
})

describe('updates, totals, locking', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
  })
  afterAll(() => t.close())

  it('stores the totals of sample-v2.json (gross 27.769,26 €)', async () => {
    const { document } = await createDocument(t.ctx, sampleOfferInput())
    expect(document.totals).toEqual(sampleTotals)
    expect(document.number).toBe('2027-001')
    const [row] = await t.db.select().from(documents).where(eq(documents.id, document.id))
    expect(row).toMatchObject({
      positionsSumCents: 2_435_900,
      discountCents: 121_795,
      netCents: 2_314_105,
      vatCents: 462_821,
      grossCents: 2_776_926,
      vatRate: 20,
      discountPercent: 5,
    })
    expect(toDomainDocument(document).items).toEqual(sampleOfferInput().items)
  })

  it('recomputes totals on update and enforces the version', async () => {
    const { document } = await createDocument(t.ctx, sampleOfferInput())
    const updated = await updateDocument(t.ctx, document.id, { version: 1, discountPercent: 0, subject: 'Neu' })
    expect(updated.document.totals.netCents).toBe(2_435_900)
    expect(updated.document.totals.grossCents).toBe(2_923_080)
    expect(updated.document.subject).toBe('Neu')
    expect(updated.document.items).toEqual(document.items) // untouched
    const stale = await expectServiceError(updateDocument(t.ctx, document.id, { version: 1, subject: 'Alt' }), 'version_conflict')
    expect(stale.details).toEqual({ currentVersion: 2 })
    await expectServiceError(deleteDocument(t.ctx, document.id, { version: 1 }), 'version_conflict')
  })

  it('generates item IDs and validates the items', async () => {
    const { document } = await createDocument(t.ctx, {
      type: 'OFFER',
      items: [
        { type: 'GROUP', title: 'Material' },
        {
          type: 'POSITION',
          title: 'Rohr',
          quantity: 1.5,
          unit: 'METERS',
          unitPriceCents: 1000,
          alternatives: [{ title: 'Edelstahl', quantity: 1.5, unit: 'METERS', unitPriceCents: 2000 }],
        },
      ],
    })
    expect(document.items.every((item) => item.id.length > 0)).toBe(true)
    expect(document.totals.netCents).toBe(1500)
    const invalid = await expectServiceError(
      createDocument(t.ctx, {
        type: 'OFFER',
        items: [
          { type: 'POSITION', title: 'A', quantity: 1, unit: 'PIECES', unitPriceCents: 1 },
          { type: 'GROUP', title: 'G' },
        ],
      }),
      'validation_error',
    )
    expect(invalid.message).toContain('Erste Position muss eine Gruppe sein')
    await expectServiceError(updateDocument(t.ctx, document.id, { version: 1, status: 'PAID' }), 'validation_error')
  })

  it('takes the customer snapshot from a customer record and warns about a missing UID', async () => {
    const customer = await createCustomer(t.ctx, {
      customerNumber: 'K-0001',
      name: 'Bau GmbH',
      address: 'Industriestraße 5\n4030 Linz',
      isBusiness: true,
    })
    const big = await createDocument(t.ctx, {
      type: 'INVOICE',
      customerId: customer.id,
      items: [{ type: 'POSITION', title: 'Anlage', quantity: 1, unit: 'PIECES', unitPriceCents: 900_000 }],
    })
    expect(big.document.customerId).toBe(customer.id)
    expect(big.document.customer).toEqual({
      name: 'Bau GmbH',
      address: 'Industriestraße 5\n4030 Linz',
      uid: null,
      customerNumber: 'K-0001',
      isBusiness: true,
    })
    expect(big.warnings).toEqual([
      {
        code: 'RECIPIENT_UID_MISSING',
        message: 'Bei Rechnungen über 10.000 € brutto an Unternehmen ist die UID des Empfängers anzugeben.',
      },
    ])
    const withUid = await updateDocument(t.ctx, big.document.id, {
      version: 1,
      customer: { ...big.document.customer, uid: 'ATU12345678' },
    })
    expect(withUid.warnings).toEqual([])
    await expectServiceError(createDocument(t.ctx, { type: 'INVOICE', customerId: 'missing' }), 'validation_error')
  })

  it('duplicates as new draft with a new number', async () => {
    const { document } = await createDocument(t.ctx, { ...sampleOfferInput(), status: 'SENT', projectName: 'Berger Bad' })
    const copy = await duplicateDocument(t.ctx, document.id, { date: '2027-06-01' })
    expect(copy.document.id).not.toBe(document.id)
    expect(copy.document).toMatchObject({ status: 'DRAFT', date: '2027-06-01', projectName: 'Berger Bad', totals: sampleTotals })
    expect(copy.document.number).not.toBe(document.number)
    expect(copy.document.items.map((i) => i.title)).toEqual(document.items.map((i) => i.title))
    expect(copy.document.items[0]?.id).not.toBe(document.items[0]?.id)
  })
})

describe('convert offer → invoice', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
  })
  afterAll(() => t.close())

  it('replaces positions by the selected alternatives and marks the offer INVOICED', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const selection = { p21: 'p21a', p43: 'p43a', p31: null }
    const result = await convertOffer(t.ctx, offer.id, { selection, date: '2027-05-02', version: 1 })
    const { invoice } = result
    expect(invoice).toMatchObject({ type: 'INVOICE', status: 'DRAFT', number: '2027-001', date: '2027-05-02', sourceDocumentId: offer.id })
    const positions = invoice.items.filter((i) => i.type === 'POSITION')
    expect(positions.every((p) => p.alternatives.length === 0)).toBe(true)
    const titles = positions.map((p) => p.title)
    expect(titles).toContain('Luft/Wasser-Wärmepumpe 10 kW, Split')
    expect(titles).not.toContain('Luft/Wasser-Wärmepumpe 8 kW, Monoblock')
    const expected = calculateDocumentTotals(convertOfferToInvoice(toDomainDocument(offer) as never, selection))
    expect(invoice.totals.grossCents).toBe(expected.grossCents)
    expect(invoice.totals.grossCents).not.toBe(sampleTotals.grossCents)
    expect(result.offer).toMatchObject({ status: 'INVOICED', statusLabel: 'Verrechnet', version: 2 })
    expect(result.warnings).toEqual([])

    await expectServiceError(convertOffer(t.ctx, offer.id), 'conflict')
    await expectServiceError(convertOffer(t.ctx, invoice.id), 'validation_error')
  })

  it('uses the default invoice intro unless the offer has its own header text', async () => {
    const intro = async (headerText: string | undefined) => {
      const { document } = await createDocument(t.ctx, { type: 'OFFER', date: '2027-04-01', ...(headerText === undefined ? {} : { headerText }) })
      return (await convertOffer(t.ctx, document.id)).invoice.headerText
    }
    expect(await intro(undefined)).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(await intro(DEFAULT_OFFER_HEADER_TEXT)).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(await intro('Sehr geehrter Herr Huber,')).toBe('Sehr geehrter Herr Huber,')
  })

  it('rejects unknown alternatives', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const error = await expectServiceError(convertOffer(t.ctx, offer.id, { selection: { p21: 'nope' } }), 'validation_error')
    expect(error.message).toContain('keine Alternative nope')
    expect((await getDocument(t.ctx, offer.id)).status).toBe('DRAFT')
  })

  it('converts via REST', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const call = api(t.app, await signIn(t.app))
    const res = await call('POST', `/api/documents/${offer.id}/convert`, { selection: { p21: 'p21b' }, date: '2027-05-03' })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { invoice: { number: string; type: string }; offer: { status: string } }
    expect(body.invoice).toMatchObject({ type: 'INVOICE', number: '2027-002' })
    expect(body.offer.status).toBe('INVOICED')
  })
})

describe('list filters', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await createDocument(t.ctx, { ...sampleOfferInput(), subject: 'Heizungstausch', projectName: 'Berger Leonding Bad' })
    await createDocument(t.ctx, invoice({ date: '2027-01-15', subject: 'Reparatur Therme', customer: { name: 'Erika Musterfrau' } }))
    await createDocument(t.ctx, invoice({ date: '2027-02-20', subject: 'Wartung', customer: { name: 'Max 50%_Rabatt' } }))
    const gone = await createDocument(t.ctx, invoice({ date: '2027-02-21', subject: 'Gelöscht' }))
    await deleteDocument(t.ctx, gone.document.id)
  })
  afterAll(() => t.close())

  const subjects = async (filter: Parameters<typeof listDocuments>[1]) =>
    (await listDocuments(t.ctx, filter)).items.map((d) => d.subject)

  it('sorts by date desc and hides deleted documents', async () => {
    const result = await listDocuments(t.ctx)
    expect(result.total).toBe(3)
    expect(result.items.map((d) => d.date)).toEqual(['2027-03-12', '2027-02-20', '2027-01-15'])
    expect(result.items[0]).toMatchObject({ type: 'OFFER', statusLabel: 'In Arbeit', projectName: 'Berger Leonding Bad', totals: sampleTotals })
    expect(result.items[0]).not.toHaveProperty('items')
    expect(await subjects({ includeDeleted: true })).toContain('Gelöscht')
  })

  it('filters like the old app', async () => {
    expect(await subjects({ type: 'OFFER' })).toEqual(['Heizungstausch'])
    expect(await subjects({ type: 'INVOICE', number: '002' })).toEqual(['Wartung'])
    expect(await subjects({ customerName: 'musterFRAU' })).toEqual(['Reparatur Therme'])
    expect(await subjects({ customerName: '50%_' })).toEqual(['Wartung'])
    expect(await subjects({ customerName: '%' })).toEqual(['Wartung']) // wildcard escaped
    expect(await subjects({ subject: 'therme' })).toEqual(['Reparatur Therme'])
    expect(await subjects({ projectName: 'leonding' })).toEqual(['Heizungstausch'])
    expect(await subjects({ dateFrom: '2027-02-01', dateTo: '2027-02-28' })).toEqual(['Wartung'])
    expect(await subjects({ netMinCents: 1_000_000 })).toEqual(['Heizungstausch'])
    expect(await subjects({ netMinCents: 13_000, netMaxCents: 13_000 })).toEqual(['Wartung', 'Reparatur Therme'])
  })

  it('searches free text in all words (incl. positions and project name)', async () => {
    expect(await subjects({ q: 'wärmepumpe berger' })).toEqual(['Heizungstausch'])
    expect(await subjects({ q: 'Leonding Bad' })).toEqual(['Heizungstausch'])
    expect(await subjects({ q: 'Montage Erika' })).toEqual(['Reparatur Therme'])
    expect(await subjects({ q: 'gibtsnicht' })).toEqual([])
  })

  it('pages', async () => {
    const page = await listDocuments(t.ctx, { limit: 2, offset: 2 })
    expect(page).toMatchObject({ total: 3, limit: 2, offset: 2 })
    expect(page.items).toHaveLength(1)
  })

  it('validates query parameters via REST', async () => {
    const call = api(t.app, await signIn(t.app))
    const ok = await call('GET', '/api/documents?type=INVOICE&netMinCents=13000&limit=1')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ total: 2, limit: 1 })
    const bad = await call('GET', '/api/documents?type=FOO')
    expect(bad.status).toBe(422)
    expect(await bad.json()).toMatchObject({ error: 'validation_error' })
  })
})

describe('migration 0002 (customer number key)', () => {
  it('renames customer.customerId to customer.customerNumber in stored documents', async () => {
    const { readFileSync } = await import('node:fs')
    const t = await createTestApp()
    try {
      const { document } = await createDocument(t.ctx, invoice())
      await t.db.execute(sql`update documents set customer = customer - 'customerNumber' || '{"customerId": "K-0412"}'::jsonb where id = ${document.id}`)
      const migration = readFileSync(new URL('../drizzle/0002_customer_number_rename.sql', import.meta.url), 'utf8')
      await t.db.execute(sql.raw(migration))
      expect((await getDocument(t.ctx, document.id)).customer).toMatchObject({ customerNumber: 'K-0412' })
      const [row] = await t.db.select({ customer: documents.customer }).from(documents).where(eq(documents.id, document.id))
      expect(row?.customer).not.toHaveProperty('customerId')
    } finally {
      await t.close()
    }
  })
})
