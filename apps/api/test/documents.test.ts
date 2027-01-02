import { DEFAULT_INVOICE_HEADER_TEXT, DEFAULT_OFFER_HEADER_TEXT, calculateDocumentTotals, convertOfferToInvoice } from '@hte/shared'
import type { Check } from '@hte/shared'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { auditLog, documentNumbers, documents, files, issuedNumbers } from '../src/db/schema/index.ts'
import {
  ServiceError,
  convertOffer,
  createCustomer,
  createDocument,
  deleteDocument,
  duplicateDocument,
  issueDocument,
  getDocument,
  getDocumentChecks,
  getDocumentResult,
  getFileInfo,
  listDocuments,
  listFiles,
  toDomainDocument,
  updateCompanySettings,
  updateDocument,
  updateNumberRanges,
  uploadFile,
} from '../src/services/index.ts'
import type { DocumentCreateInput } from '../src/services/index.ts'
import { sampleOfferInput, sampleTotals } from './fixtures.ts'
import { api, createTestApp, fakePdfFetch, signIn } from './helpers.ts'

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

const codes = (checks: Check[]) => checks.map((check) => check.code)

/** Complete invoice (no checks), issuable once the company settings exist. */
const invoice = (overrides: Partial<Extract<DocumentCreateInput, { type: 'INVOICE' }>> = {}): DocumentCreateInput => ({
  type: 'INVOICE',
  date: '2027-03-01',
  customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
  servicePeriod: { kind: 'DATE', date: '2027-02-27' },
  items: [{ type: 'POSITION', title: 'Montage', quantity: 2, unit: 'HOURS', unitPriceCents: 6500 }],
  ...overrides,
})

async function reservations(t: T, documentId: string) {
  return (await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, documentId))).map((r) => r.number)
}

describe('numbers: offers on create, invoices when issued', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
  })
  afterAll(() => t.close())

  it('numbers offers on create (per year) and keeps invoice drafts without number', async () => {
    const a = await createDocument(t.ctx, { type: 'OFFER', date: '2027-03-01' })
    const b = await createDocument(t.ctx, { type: 'OFFER', date: '2027-03-02' })
    const nextYear = await createDocument(t.ctx, { type: 'OFFER', date: '2028-01-02' })
    expect([a.document.number, b.document.number, nextYear.document.number]).toEqual(['2027-001', '2027-002', '2028-001'])
    expect(await reservations(t, a.document.id)).toEqual(['2027-001'])
    expect(a.document).toMatchObject({ status: 'DRAFT', statusLabel: 'In Arbeit', version: 1, headline: 'Angebot', issuedAt: null })
    expect(a.document.headerText).toBe(DEFAULT_OFFER_HEADER_TEXT)

    const draft = await createDocument(t.ctx, invoice())
    expect(draft.document).toMatchObject({ number: null, status: 'DRAFT', headline: 'Rechnung', issuedAt: null })
    expect(draft.document.footerText).toContain('Vielen Dank')
    expect(draft.checks).toEqual([])
    expect(await reservations(t, draft.document.id)).toEqual([])
  })

  it('issues: assigns the next number, sets SENT and the issue time, freezes the PDF as file', async () => {
    const { document } = await createDocument(t.ctx, invoice())
    const exported = await issueDocument(t.ctx, document.id, { version: 1 })
    // Version: +1 for the number (committed before rendering), +1 for issuing itself.
    expect(exported.document).toMatchObject({ number: '2027-001', status: 'SENT', statusLabel: 'Wartet auf Zahlung', version: 3 })
    expect(exported.document.issuedAt).not.toBeNull()
    expect(exported.checks).toEqual([])
    expect(exported.pdf.filename).toBe('Rechnung_2027-001.pdf')
    expect(new TextDecoder().decode(exported.pdf.pdf.subarray(0, 5))).toBe('%PDF-')
    expect(exported.file).toMatchObject({
      kind: 'issued_pdf',
      documentId: document.id,
      customerId: null,
      filename: 'Rechnung_2027-001.pdf',
      contentType: 'application/pdf',
      sizeBytes: exported.pdf.pdf.length,
      downloadPath: `/api/files/${exported.file.id}/content`,
    })
    expect(t.storage.blobs.size).toBe(1)
    expect(await reservations(t, document.id)).toEqual(['2027-001'])

    // Issue again: same number, nothing changes (first issue time stays), another frozen PDF is stored.
    const again = await issueDocument(t.ctx, document.id)
    expect(again.document).toMatchObject({ number: '2027-001', version: 3, issuedAt: exported.document.issuedAt })
    await expectServiceError(issueDocument(t.ctx, document.id, { version: 1 }), 'version_conflict')
    expect(await t.db.select().from(issuedNumbers).where(eq(issuedNumbers.documentId, document.id))).toEqual([
      expect.objectContaining({ type: 'INVOICE', number: '2027-001' }),
    ])
    const log = await t.db.select().from(auditLog).where(eq(auditLog.documentId, document.id))
    expect(log.map((entry) => [entry.action, entry.number, entry.details?.firstIssue])).toEqual([
      ['issue', '2027-001', true],
      ['issue', '2027-001', false],
    ])
    expect(await t.db.select({ id: files.id }).from(files).where(and(eq(files.documentId, document.id), eq(files.kind, 'issued_pdf')))).toHaveLength(2)
  })

  it('assigns unique, gapless numbers for concurrent exports (also of the same document)', async () => {
    const drafts = await Promise.all(Array.from({ length: 6 }, () => createDocument(t.ctx, invoice({ date: '2029-05-01' }))))
    const ids = drafts.map((d) => d.document.id)
    const results = await Promise.all([...ids, ids[0]!, ids[1]!].map((id) => issueDocument(t.ctx, id)))
    const byId = new Map(results.map((r) => [r.document.id, r.document.number]))
    expect([...byId.values()].sort()).toEqual(['2029-001', '2029-002', '2029-003', '2029-004', '2029-005', '2029-006'])
    expect(results.filter((r) => r.document.id === ids[0]).map((r) => r.document.number)).toEqual([byId.get(ids[0]!), byId.get(ids[0]!)])
    const rows = await t.db.select().from(documentNumbers).where(sql`${documentNumbers.number} like '2029-%'`)
    expect(rows).toHaveLength(6)
  })

  it('keeps manual numbers editable and reserved; export continues after the highest number', async () => {
    const draft = await createDocument(t.ctx, invoice({ date: '2027-03-05' }))
    // Manual number on a draft: reserved, hint about the gap (2027-002 … 2027-009).
    const manual = await updateDocument(t.ctx, draft.document.id, { version: 1, number: '2027-010' })
    expect(manual.document.number).toBe('2027-010')
    expect(manual.checks).toEqual([
      expect.objectContaining({ code: 'GAP', severity: 'warning', path: ['number'], message: expect.stringContaining('2027-002 bis 2027-009') }),
    ])
    expect(await reservations(t, draft.document.id)).toEqual(['2027-010'])
    // Export keeps the manual number.
    expect((await issueDocument(t.ctx, draft.document.id)).document.number).toBe('2027-010')
    // The next export continues after it.
    const next = await createDocument(t.ctx, invoice({ date: '2027-03-06' }))
    expect((await issueDocument(t.ctx, next.document.id)).document.number).toBe('2027-011')
    // Renumber an exported invoice afterwards: only with confirmation (error check otherwise); the old number stays consumed.
    const unconfirmed = await expectServiceError(updateDocument(t.ctx, next.document.id, { version: 3, number: '2027-002' }), 'confirmation_required')
    expect(codes(unconfirmed.checks ?? [])).toEqual(['ISSUED_INVOICE_RENUMBER'])
    expect(unconfirmed.checks?.[0]).toMatchObject({ severity: 'error', message: expect.stringContaining('stornieren') })
    const renumbered = await updateDocument(t.ctx, next.document.id, { version: 3, number: '2027-002', confirm: true, reason: 'Tippfehler' })
    expect(renumbered.document.number).toBe('2027-002')
    expect(codes(renumbered.checks)).toEqual(['NUMBER_RETIRED', 'OUT_OF_SEQUENCE'])
    expect(await reservations(t, next.document.id)).toEqual(['2027-002'])
    // Stored number without change: no change-hints.
    expect((await getDocumentResult(t.ctx, next.document.id)).checks).toEqual([])
    // 2027-011 is never reissued: the next export continues with 2027-012; nobody else may take 2027-011.
    const after = await createDocument(t.ctx, invoice({ date: '2027-03-07' }))
    expect((await issueDocument(t.ctx, after.document.id)).document.number).toBe('2027-012')
    const taken = await expectServiceError(createDocument(t.ctx, invoice({ number: '2027-011' })), 'number_conflict')
    expect(taken.message).toContain('nicht erneut vergeben')
    const [entry] = await t.db.select().from(auditLog).where(and(eq(auditLog.documentId, next.document.id), eq(auditLog.action, 'renumber')))
    expect(entry).toMatchObject({ number: '2027-002', previousNumber: '2027-011', reason: 'Tippfehler', actor: 'system' })
  })

  it('rejects a number taken by another document (409 via REST), also at create', async () => {
    await expectServiceError(createDocument(t.ctx, invoice({ number: '2027-001' })), 'number_conflict')
    const doc = await createDocument(t.ctx, invoice({ date: '2027-04-01' }))
    const cookie = await signIn(t)
    const res = await api(t.app, cookie)('PATCH', `/api/documents/${doc.document.id}`, { version: 1, number: '2027-010' })
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'number_conflict', message: expect.stringContaining('2027-010') })
    // Same number for the other type is fine.
    const offer = await createDocument(t.ctx, { type: 'OFFER', date: '2027-04-01', number: '2027-010' })
    expect(offer.document.number).toBe('2027-010')
  })

  it('removing a number of a draft frees it; the number of an exported invoice stays consumed', async () => {
    const doc = await createDocument(t.ctx, invoice({ date: '2031-02-01', number: '2031-001' }))
    const second = await createDocument(t.ctx, invoice({ date: '2031-02-02' }))
    await issueDocument(t.ctx, second.document.id) // 2031-002
    const cleared = await updateDocument(t.ctx, doc.document.id, { version: 1, number: null })
    expect(cleared.document.number).toBeNull()
    expect(cleared.checks).toEqual([
      { code: 'NUMBER_FREED', severity: 'warning', message: 'Rechnungsnummer 2031-001 wird frei – Lücke im Nummernkreis.', path: ['number'] },
    ])
    expect(await reservations(t, doc.document.id)).toEqual([])

    // Exported: removing the number needs confirmation; the number is retired, not freed.
    const removed = await updateDocument(t.ctx, second.document.id, { version: 3, number: null, confirm: true })
    expect(codes(removed.checks)).toEqual(['NUMBER_RETIRED'])
    const third = await createDocument(t.ctx, invoice({ date: '2031-02-03' }))
    expect((await issueDocument(t.ctx, third.document.id)).document.number).toBe('2031-003')
  })

  it('follows the per-type setting assignOn', async () => {
    await updateNumberRanges(t.ctx, { INVOICE: { assignOn: 'create' }, OFFER: { assignOn: 'issue' } })
    try {
      const inv = await createDocument(t.ctx, invoice({ date: '2032-01-10' }))
      expect(inv.document.number).toBe('2032-001')
      const offer = await createDocument(t.ctx, { ...sampleOfferInput(), date: '2032-01-10' })
      expect(offer.document.number).toBeNull()
      const exported = await issueDocument(t.ctx, offer.document.id)
      expect(exported.document).toMatchObject({ number: '2032-001', status: 'SENT', statusLabel: 'Beim Kunden' })
    } finally {
      await updateNumberRanges(t.ctx, { INVOICE: { assignOn: 'issue' }, OFFER: { assignOn: 'create' } })
    }
  })
})

describe('issue blocking and rollback', () => {
  let pdfDown = false
  let t: T
  beforeAll(async () => {
    t = await createTestApp({
      pdfFetch: ((...args: Parameters<typeof fetch>) =>
        pdfDown ? Promise.reject(new Error('connection refused')) : fakePdfFetch(...args)) as typeof fetch,
    })
  })
  afterAll(() => t.close())

  it('is blocked by errors (422 with checks) and uses no number', async () => {
    const { document } = await createDocument(t.ctx, invoice({ items: [] }))
    // Saving works despite errors.
    expect(codes((await getDocumentResult(t.ctx, document.id)).checks)).toEqual(['NO_POSITIONS', 'COMPANY_MISSING'])
    const blocked = await expectServiceError(issueDocument(t.ctx, document.id), 'issue_blocked')
    expect(blocked.message).toContain('Ausstellen nicht möglich (2 Fehler)')
    expect(codes(blocked.checks ?? [])).toEqual(['NO_POSITIONS', 'COMPANY_MISSING'])

    const call = api(t.app, await signIn(t))
    const res = await call('POST', `/api/documents/${document.id}/issue`)
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({
      error: 'issue_blocked',
      checks: [expect.objectContaining({ code: 'NO_POSITIONS', severity: 'error' }), expect.objectContaining({ code: 'COMPANY_MISSING' })],
    })
    const checks = (await (await call('GET', `/api/documents/${document.id}/checks`)).json()) as { issuable: boolean; checks: Check[] }
    expect(checks.issuable).toBe(false)

    await updateCompanySettings(t.ctx, company)
    const fixed = await updateDocument(t.ctx, document.id, {
      version: 1,
      items: [{ type: 'POSITION', title: 'Montage', quantity: 1, unit: 'HOURS', unitPriceCents: 6500 }],
    })
    expect(fixed.checks).toEqual([])
    expect(await getDocumentChecks(t.ctx, document.id)).toEqual({ checks: [], issuable: true })
    expect((await getDocument(t.ctx, document.id)).number).toBeNull()

    // Warnings and infos don't block – e.g. a missing service period (optional) or a total of 0.
    const warned = await createDocument(
      t.ctx,
      invoice({ servicePeriod: null, items: [{ type: 'POSITION', title: 'Gratis', quantity: 1, unit: 'PIECES', unitPriceCents: 0 }] }),
    )
    expect(warned.checks.map((check) => [check.code, check.severity])).toEqual([
      ['SERVICE_PERIOD_MISSING', 'warning'],
      ['TOTAL_ZERO', 'info'],
    ])
    expect((await issueDocument(t.ctx, warned.document.id)).document.number).toBe('2027-001')
  })

  it('rolls back number and status when the PDF service fails', async () => {
    const { document } = await createDocument(t.ctx, invoice({ date: '2027-06-01' }))
    pdfDown = true
    try {
      await expectServiceError(issueDocument(t.ctx, document.id), 'pdf_service_error')
    } finally {
      pdfDown = false
    }
    expect(await getDocument(t.ctx, document.id)).toMatchObject({ number: null, status: 'DRAFT', issuedAt: null, version: 3 })
    expect(await reservations(t, document.id)).toEqual([])
    expect(await t.db.select().from(files).where(eq(files.documentId, document.id))).toEqual([])
    expect((await issueDocument(t.ctx, document.id)).document.number).toBe('2027-002')
  })

  it('issues via REST; the issued PDF is frozen, a preview is always possible and never issues', async () => {
    const { document } = await createDocument(t.ctx, invoice({ date: '2027-07-01' }))
    const call = api(t.app, await signIn(t))
    // Before issuing: no issued PDF (404 pointing to the preview), but a preview of the draft.
    const none = await call('GET', `/api/documents/${document.id}/pdf`)
    expect(none.status).toBe(404)
    expect(await none.json()).toMatchObject({ error: 'not_found', message: expect.stringContaining('preview.pdf') })
    const draftPreview = await call('GET', `/api/documents/${document.id}/preview.pdf`)
    expect(draftPreview.status).toBe(200)
    expect(draftPreview.headers.get('content-type')).toBe('application/pdf')
    expect(draftPreview.headers.get('content-disposition')).toContain('Rechnung_Entwurf_Vorschau.pdf')
    expect(await getDocument(t.ctx, document.id)).toMatchObject({ number: null, status: 'DRAFT', issuedAt: null, version: 1 })

    const res = await call('POST', `/api/documents/${document.id}/issue`, { version: 1 })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { document: { number: string; status: string }; checks: unknown[]; file: { id: string; kind: string; downloadPath: string } }
    expect(body.document).toMatchObject({ number: '2027-003', status: 'SENT' })
    expect(body.checks).toEqual([])
    expect(body.file).toMatchObject({ kind: 'issued_pdf', filename: 'Rechnung_2027-003.pdf' })
    expect(body).not.toHaveProperty('pdf')

    const issued = await call('GET', `/api/documents/${document.id}/pdf?download=true`)
    expect(issued.status).toBe(200)
    expect(issued.headers.get('content-disposition')).toBe(`attachment; filename="Rechnung_2027-003.pdf"; filename*=UTF-8''Rechnung_2027-003.pdf`)
    expect(Buffer.from(await issued.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-')
    const asFile = await call('GET', body.file.downloadPath)
    expect(asFile.status).toBe(200)
    expect(asFile.headers.get('content-type')).toBe('application/pdf')
    // Preview of an issued invoice: allowed, marked as preview, changes nothing.
    const preview = await call('GET', `/api/documents/${document.id}/preview.pdf`)
    expect(preview.headers.get('content-disposition')).toContain('Rechnung_2027-003_Vorschau.pdf')
    expect((await getDocument(t.ctx, document.id)).version).toBe(3)
  })
})

describe('delete (permanent)', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
  })
  afterAll(() => t.close())

  it('deletes drafts without hints and frees numbers for reuse', async () => {
    const draft = await createDocument(t.ctx, invoice())
    const deleted = await deleteDocument(t.ctx, draft.document.id, { version: 1 })
    expect(deleted).toMatchObject({ document: { id: draft.document.id }, checks: [] })
    await expectServiceError(getDocument(t.ctx, draft.document.id), 'not_found')
    expect(await t.db.select().from(documents).where(eq(documents.id, draft.document.id))).toEqual([])
    await expectServiceError(deleteDocument(t.ctx, draft.document.id), 'not_found')

    // The highest number of a never issued draft is assigned again after deleting it.
    const numbered = await createDocument(t.ctx, invoice({ number: '2027-001' }))
    const freed = await deleteDocument(t.ctx, numbered.document.id)
    expect(freed.checks).toEqual([
      { code: 'NUMBER_FREED', severity: 'warning', message: 'Rechnungsnummer 2027-001 wird frei und als nächste Nummer erneut vergeben.', path: ['number'] },
    ])

    // Issued invoice: deleting needs confirmation; its number stays consumed (tombstone) and is never reissued.
    const first = await createDocument(t.ctx, invoice())
    await issueDocument(t.ctx, first.document.id) // 2027-001
    const unconfirmed = await expectServiceError(deleteDocument(t.ctx, first.document.id), 'confirmation_required')
    expect(unconfirmed.checks).toEqual([expect.objectContaining({ code: 'ISSUED_INVOICE_DELETE', severity: 'error' })])
    const removed = await deleteDocument(t.ctx, first.document.id, { confirm: true, reason: 'Doppelt erfasst' })
    expect(removed.checks).toEqual([
      {
        code: 'NUMBER_RETIRED',
        severity: 'info',
        message: 'Rechnungsnummer 2027-001 wurde bereits ausgestellt und bleibt gesperrt – sie wird nicht erneut vergeben.',
        path: ['number'],
      },
    ])
    expect(await reservations(t, first.document.id)).toEqual([])
    expect(await t.db.select().from(issuedNumbers).where(eq(issuedNumbers.number, '2027-001'))).toEqual([
      expect.objectContaining({ type: 'INVOICE', documentId: null }),
    ])
    const again = await createDocument(t.ctx, invoice())
    expect((await issueDocument(t.ctx, again.document.id)).document.number).toBe('2027-002')
    await expectServiceError(updateDocument(t.ctx, again.document.id, { version: 3, number: '2027-001', confirm: true }), 'number_conflict')
    // Audit log keeps a snapshot of the deleted invoice; it is append-only.
    const [entry] = await t.db.select().from(auditLog).where(and(eq(auditLog.documentId, first.document.id), eq(auditLog.action, 'delete')))
    expect(entry).toMatchObject({ number: '2027-001', reason: 'Doppelt erfasst', documentType: 'INVOICE' })
    expect((entry?.details as { document: { id: string } }).document.id).toBe(first.document.id)
    await expect(t.db.update(auditLog).set({ reason: 'x' }).where(eq(auditLog.id, entry!.id))).rejects.toThrow()
    await expect(t.db.delete(auditLog)).rejects.toThrow()
    // The issued PDF is kept (retention) and still readable by ID – but no listing shows it.
    const [kept] = await t.db.select().from(files).where(eq(files.documentId, first.document.id))
    expect(kept).toMatchObject({ kind: 'issued_pdf' })
    expect(t.storage.blobs.has(kept!.storageKey)).toBe(true)
    await expectServiceError(listFiles(t.ctx, { documentId: first.document.id }), 'not_found')
    expect((await getFileInfo(t.ctx, kept!.id)).documentId).toBe(first.document.id)
  })

  it('deletes the uploads of a document with it', async () => {
    const draft = await createDocument(t.ctx, invoice())
    const upload = await uploadFile(t.ctx, { documentId: draft.document.id }, { filename: 'Foto.png', contentType: 'image/png', data: new Uint8Array([1, 2, 3]) })
    const row = (await t.db.select().from(files).where(eq(files.id, upload.id)))[0]!
    expect(t.storage.blobs.has(row.storageKey)).toBe(true)
    await deleteDocument(t.ctx, draft.document.id)
    expect(await t.db.select().from(files).where(eq(files.id, upload.id))).toEqual([])
    expect(t.storage.blobs.has(row.storageKey)).toBe(false)
  })

  it('deletes an issued invoice via REST only with confirm=true and as admin', async () => {
    const a = await createDocument(t.ctx, invoice({ date: '2027-03-02' }))
    const b = await createDocument(t.ctx, invoice({ date: '2027-03-03' }))
    await issueDocument(t.ctx, a.document.id) // 2027-003
    await issueDocument(t.ctx, b.document.id) // 2027-004
    const call = api(t.app, await signIn(t)) // first user: admin
    const stale = await call('DELETE', `/api/documents/${a.document.id}?version=1`)
    expect(stale.status).toBe(409)
    const unconfirmed = await call('DELETE', `/api/documents/${a.document.id}?version=3`)
    expect(unconfirmed.status).toBe(409)
    expect(await unconfirmed.json()).toMatchObject({
      error: 'confirmation_required',
      checks: [{ code: 'ISSUED_INVOICE_DELETE', severity: 'error', message: expect.stringContaining('Gutschrift') }],
    })
    // A user without admin role may not, even with confirmation.
    const plain = api(t.app, await signIn(t, 'user@example.com'))
    const denied = await plain('DELETE', `/api/documents/${a.document.id}?version=3&confirm=true`)
    expect(denied.status).toBe(403)
    expect(await denied.json()).toMatchObject({ error: 'forbidden' })

    const res = await call('DELETE', `/api/documents/${a.document.id}?version=3&confirm=true&reason=${encodeURIComponent('Kunde storniert')}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({
      document: { id: a.document.id, number: '2027-003' },
      checks: [{ code: 'NUMBER_RETIRED', severity: 'info' }],
    })
    expect((await call('GET', `/api/documents/${a.document.id}`)).status).toBe(404)
    // No gap hint: the consumed number still counts.
    expect(codes((await getDocumentResult(t.ctx, b.document.id)).checks)).toEqual([])
    // Drafts may be deleted by every user without confirmation.
    const draft = await createDocument(t.ctx, invoice())
    expect((await plain('DELETE', `/api/documents/${draft.document.id}`)).status).toBe(200)
  })

  it('keeps invoices of a deleted offer (source link cleared)', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const { invoice: inv } = await convertOffer(t.ctx, offer.id)
    const deleted = await deleteDocument(t.ctx, offer.id)
    expect(deleted.checks).toEqual([
      expect.objectContaining({ code: 'NUMBER_FREED', severity: 'info', message: 'Angebotsnummer 2027-001 wird frei und als nächste Nummer erneut vergeben.' }),
    ])
    expect(await getDocument(t.ctx, inv.id)).toMatchObject({ sourceDocumentId: null, type: 'INVOICE' })
  })
})

describe('updates, totals, checks, locking', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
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

  it('generates item IDs; structure problems are checks, not errors', async () => {
    const { document } = await createDocument(t.ctx, {
      type: 'OFFER',
      customer: { name: 'Max', address: 'Linz' },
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

    // Positions before the first group and a discount out of range are saved – and reported.
    const loose = await createDocument(t.ctx, {
      type: 'OFFER',
      date: '2026-11-02', // not the year of the sample (2027), whose number would be out of order
      customer: { name: 'Max', address: 'Linz' },
      items: [
        { type: 'POSITION', title: 'A', quantity: 1, unit: 'PIECES', unitPriceCents: 100, discountPercent: 150 },
        { type: 'GROUP', title: 'G' },
        { type: 'POSITION', title: 'B', quantity: 1, unit: 'PIECES', unitPriceCents: 100 },
      ],
    })
    expect(loose.checks.map((c) => [c.code, c.severity])).toEqual([
      ['GROUP_NOT_FIRST', 'warning'],
      ['DISCOUNT_OUT_OF_RANGE', 'error'],
    ])
    expect(loose.document.totals.positionsSumCents).toBe(50) // −50 + 100
    // Structurally invalid input is still rejected.
    await expectServiceError(updateDocument(t.ctx, document.id, { version: 1, status: 'PAID' }), 'validation_error')
    await expectServiceError(
      createDocument(t.ctx, { type: 'OFFER', items: [{ type: 'POSITION', title: 'A', quantity: 1, unit: 'KILO' as never, unitPriceCents: 1 }] }),
      'validation_error',
    )
  })

  it('takes the customer snapshot from a customer record and reports a missing UID', async () => {
    const customer = await createCustomer(t.ctx, {
      customerNumber: 'K-0001',
      name: 'Bau GmbH',
      address: 'Industriestraße 5\n4030 Linz',
      isBusiness: true,
    })
    const big = await createDocument(t.ctx, {
      ...invoice(),
      customer: undefined,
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
    expect(big.checks).toEqual([
      {
        code: 'RECIPIENT_UID_MISSING',
        severity: 'error',
        message: 'Bei Rechnungen über 10.000 € brutto an Unternehmen ist die UID des Empfängers anzugeben.',
        path: ['customer', 'uid'],
      },
    ])
    const withUid = await updateDocument(t.ctx, big.document.id, {
      version: 1,
      customer: { ...big.document.customer, uid: 'ATU12345678' },
    })
    expect(withUid.checks).toEqual([])
    await expectServiceError(createDocument(t.ctx, { type: 'INVOICE', customerId: 'missing' }), 'validation_error')
  })

  it('duplicates as new draft (offers get a new number, invoices none)', async () => {
    const { document } = await createDocument(t.ctx, { ...sampleOfferInput(), status: 'SENT', projectName: 'Berger Bad' })
    const copy = await duplicateDocument(t.ctx, document.id, { date: '2027-06-01' })
    expect(copy.document.id).not.toBe(document.id)
    expect(copy.document).toMatchObject({ status: 'DRAFT', date: '2027-06-01', projectName: 'Berger Bad', totals: sampleTotals, issuedAt: null })
    expect(copy.document.number).not.toBeNull()
    expect(copy.document.number).not.toBe(document.number)
    expect(copy.document.items.map((i) => i.title)).toEqual(document.items.map((i) => i.title))
    expect(copy.document.items[0]?.id).not.toBe(document.items[0]?.id)
    const inv = await createDocument(t.ctx, invoice({ number: '2027-050' }))
    expect((await duplicateDocument(t.ctx, inv.document.id)).document.number).toBeNull()
  })

  it('does not copy the service period and „gültig bis“ (outdated dates)', async () => {
    const offer = await createDocument(t.ctx, {
      ...sampleOfferInput(),
      validUntil: '2027-04-30',
      servicePeriod: { kind: 'TEXT', text: 'März 2027' },
    })
    expect((await duplicateDocument(t.ctx, offer.document.id)).document).toMatchObject({
      type: 'OFFER',
      validUntil: null,
      servicePeriod: null,
    })
    const inv = await createDocument(t.ctx, invoice())
    const copy = await duplicateDocument(t.ctx, inv.document.id)
    expect(copy.document.servicePeriod).toBeNull()
    expect(copy.document).not.toHaveProperty('validUntil')
    expect(codes(copy.checks)).toContain('SERVICE_PERIOD_MISSING')
    // An invoice from an offer is the same job: it keeps the agreed service period (no „gültig bis“).
    const converted = (await convertOffer(t.ctx, offer.document.id)).invoice
    expect(converted.servicePeriod).toEqual({ kind: 'TEXT', text: 'März 2027' })
    expect(converted).not.toHaveProperty('validUntil')
  })
})

describe('issued documents: content only by admins, status by everyone', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
  })
  afterAll(() => t.close())

  it('rejects content changes of an issued invoice by a non-admin, allows status changes, logs admin edits and marks the list', async () => {
    const admin = api(t.app, await signIn(t, 'chefin@example.com', 'admin'))
    const plain = api(t.app, await signIn(t, 'mitarbeiter@example.com', 'user'))
    const { document } = await createDocument(t.ctx, invoice())
    const issued = (await issueDocument(t.ctx, document.id)).document
    const listed = async () => ((await (await admin('GET', '/api/documents')).json()) as { items: { id: string; changedAfterIssue: boolean }[] }).items.find((d) => d.id === document.id)
    expect(await listed()).toMatchObject({ changedAfterIssue: false })

    // Non-admin: items, customer, texts – 403, nothing stored.
    const items = issued.items.map((i) => (i.type === 'POSITION' ? { ...i, unitPriceCents: i.unitPriceCents + 100_000 } : i))
    for (const body of [{ items }, { customer: { ...issued.customer, name: 'Geändert' } }, { footerText: 'neu' }]) {
      const res = await plain('PATCH', `/api/documents/${document.id}`, { version: issued.version, ...body })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ error: 'forbidden', message: expect.stringContaining('Administratoren') })
    }
    expect(await getDocument(t.ctx, document.id)).toMatchObject({ version: issued.version, totals: issued.totals })

    // Non-admin: the status is free (also with unchanged content sent along).
    const paid = await plain('PATCH', `/api/documents/${document.id}`, { version: issued.version, status: 'PAID', subject: issued.subject, items: issued.items })
    expect(paid.status).toBe(200)
    const afterStatus = ((await paid.json()) as { document: { version: number; status: string } }).document
    expect(afterStatus.status).toBe('PAID')
    expect(await listed()).toMatchObject({ changedAfterIssue: false })

    // Admin: content change allowed and logged; the list marks it until it is issued again.
    const edited = await admin('PATCH', `/api/documents/${document.id}`, { version: afterStatus.version, footerText: 'Korrigiert', reason: 'Tippfehler' })
    expect(edited.status).toBe(200)
    const [entry] = await t.db.select().from(auditLog).where(and(eq(auditLog.documentId, document.id), eq(auditLog.action, 'edit')))
    expect(entry).toMatchObject({ number: issued.number, reason: 'Tippfehler', details: { fields: ['footerText'] } })
    expect(await listed()).toMatchObject({ changedAfterIssue: true })
    const reissued = await issueDocument(t.ctx, document.id)
    expect(await listed()).toMatchObject({ changedAfterIssue: false })

    // Renumbering alone: the frozen PDF shows the old number.
    const renumbered = await admin('PATCH', `/api/documents/${document.id}`, {
      version: reissued.document.version,
      number: '2027-090',
      confirm: true,
    })
    expect(renumbered.status).toBe(200)
    expect(await listed()).toMatchObject({ changedAfterIssue: true })
    await issueDocument(t.ctx, document.id)
    expect(await listed()).toMatchObject({ changedAfterIssue: false })

    // Drafts stay free for everyone.
    const draft = await createDocument(t.ctx, invoice())
    expect((await plain('PATCH', `/api/documents/${draft.document.id}`, { version: 1, footerText: 'frei' })).status).toBe(200)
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
    const { invoice: inv } = result
    expect(inv).toMatchObject({ type: 'INVOICE', status: 'DRAFT', number: null, date: '2027-05-02', sourceDocumentId: offer.id })
    const positions = inv.items.filter((i) => i.type === 'POSITION')
    expect(positions.every((p) => p.alternatives.length === 0)).toBe(true)
    const titles = positions.map((p) => p.title)
    expect(titles).toContain('Luft/Wasser-Wärmepumpe 10 kW, Split')
    expect(titles).not.toContain('Luft/Wasser-Wärmepumpe 8 kW, Monoblock')
    const expected = calculateDocumentTotals(convertOfferToInvoice(toDomainDocument(offer) as never, selection))
    expect(inv.totals.grossCents).toBe(expected.grossCents)
    expect(inv.totals.grossCents).not.toBe(sampleTotals.grossCents)
    expect(result.offer).toMatchObject({ status: 'INVOICED', statusLabel: 'Verrechnet', version: 2 })
    // Service period „KW 16–18/2027“ taken from the offer.
    expect(codes(result.checks)).toEqual(['COMPANY_MISSING'])
    expect(result).not.toHaveProperty('invoicing')
    await expectServiceError(convertOffer(t.ctx, inv.id), 'validation_error')
  })

  it('converts an offer several times – each time simply a new invoice, nothing is blocked or summed up', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const first = await convertOffer(t.ctx, offer.id, { date: '2027-04-01' })
    expect(first.offer.version).toBe(2)
    const second = await convertOffer(t.ctx, offer.id, { date: '2027-05-01' })
    expect(second.offer).toMatchObject({ status: 'INVOICED', version: 2 }) // unchanged after the first conversion
    expect(second.invoice.id).not.toBe(first.invoice.id)
    expect([first.invoice.sourceDocumentId, second.invoice.sourceDocumentId]).toEqual([offer.id, offer.id])
    const result = await getDocumentResult(t.ctx, offer.id)
    expect(Object.keys(result).sort()).toEqual(['checks', 'document'])
  })

  it('uses the default invoice intro unless the offer has its own header text', async () => {
    const intro = async (headerText: string | undefined) => {
      const { document } = await createDocument(t.ctx, { type: 'OFFER', date: '2027-04-01', ...(headerText === undefined ? {} : { headerText }) })
      return (await convertOffer(t.ctx, document.id)).invoice.headerText
    }
    expect(await intro(undefined)).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(await intro(DEFAULT_OFFER_HEADER_TEXT)).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(await intro('')).toBe(DEFAULT_INVOICE_HEADER_TEXT)
    expect(await intro('Sehr geehrter Herr Huber,')).toBe('Sehr geehrter Herr Huber,')
  })

  it('rejects unknown alternatives', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const error = await expectServiceError(convertOffer(t.ctx, offer.id, { selection: { p21: 'nope' } }), 'validation_error')
    expect(error.message).toContain('keine Alternative nope')
    expect((await getDocument(t.ctx, offer.id)).status).toBe('DRAFT')
  })

  it('converts via REST, twice', async () => {
    const { document: offer } = await createDocument(t.ctx, sampleOfferInput())
    const call = api(t.app, await signIn(t))
    const res = await call('POST', `/api/documents/${offer.id}/convert`, { selection: { p21: 'p21b' }, date: '2027-05-03' })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { invoice: { id: string; number: string | null; type: string }; offer: { status: string } }
    expect(body.invoice).toMatchObject({ type: 'INVOICE', number: null })
    expect(body.offer.status).toBe('INVOICED')
    const again = await call('POST', `/api/documents/${offer.id}/convert`)
    expect(again.status).toBe(201)
    expect(((await again.json()) as typeof body).invoice.id).not.toBe(body.invoice.id)
    expect((await listDocuments(t.ctx, { type: 'INVOICE' })).items.filter((doc) => doc.sourceDocumentId === offer.id)).toHaveLength(2)
  })
})

describe('list filters', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await createDocument(t.ctx, { ...sampleOfferInput(), subject: 'Heizungstausch', projectName: 'Berger Leonding Bad' })
    await createDocument(t.ctx, invoice({ date: '2027-01-15', number: '2027-001', subject: 'Reparatur Therme', customer: { name: 'Erika Musterfrau' } }))
    await createDocument(t.ctx, invoice({ date: '2027-02-20', number: '2027-002', subject: 'Wartung', customer: { name: 'Max 50%_Rabatt' } }))
    const gone = await createDocument(t.ctx, invoice({ date: '2027-02-21', subject: 'Gelöscht' }))
    await deleteDocument(t.ctx, gone.document.id)
  })
  afterAll(() => t.close())

  const subjects = async (filter: Parameters<typeof listDocuments>[1]) =>
    (await listDocuments(t.ctx, filter)).items.map((d) => d.subject)

  it('sorts by date desc; deleted documents are gone', async () => {
    const result = await listDocuments(t.ctx)
    expect(result.total).toBe(3)
    expect(result.items.map((d) => d.date)).toEqual(['2027-03-12', '2027-02-20', '2027-01-15'])
    expect(result.items[0]).toMatchObject({ type: 'OFFER', statusLabel: 'In Arbeit', projectName: 'Berger Leonding Bad', totals: sampleTotals, issuedAt: null })
    expect(result.items[0]).not.toHaveProperty('items')
    expect(await subjects({})).not.toContain('Gelöscht')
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
    const call = api(t.app, await signIn(t))
    const ok = await call('GET', '/api/documents?type=INVOICE&netMinCents=13000&limit=1')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ total: 2, limit: 1 })
    const bad = await call('GET', '/api/documents?type=FOO')
    expect(bad.status).toBe(422)
    expect(await bad.json()).toMatchObject({ error: 'validation_error' })
  })
})

describe('migrations', () => {
  it('0002 renames customer.customerId to customer.customerNumber in stored documents', async () => {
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

  it('0007 renames export to issue (columns, settings) and refuses to drop stored export PDFs', async () => {
    const { readFileSync } = await import('node:fs')
    const { PGlite } = await import('@electric-sql/pglite')
    const migrations = ['0000_auth_init.sql', '0001_domain.sql', '0002_customer_number_rename.sql', '0003_hard_delete.sql', '0004_export_numbering.sql', '0005_security_numbers_audit.sql', '0006_audit_append_only.sql']
    const setup = async () => {
      const client = new PGlite()
      for (const file of migrations) {
        const text = readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8')
        for (const statement of text.split('--> statement-breakpoint')) await client.exec(statement)
      }
      await client.exec(`
        insert into documents (id, type, number, status, date, customer, vat_rate, exported_at) values
          ('inv', 'INVOICE', '2027-001', 'SENT', '2027-01-02', '{"name":"x"}', 20, '2027-01-02T10:00:00Z');
        insert into number_ranges (type, pattern, assign_on) values ('INVOICE', 'R-{SEQ}', 'export'), ('OFFER', '{YYYY}-{SEQ:3}', 'create');
        insert into app_settings (id, agents_may_export) values (1, true);
      `)
      return client
    }
    const migrate = async (client: Awaited<ReturnType<typeof setup>>) => {
      const text = readFileSync(new URL('../drizzle/0007_issue_files_sites.sql', import.meta.url), 'utf8')
      for (const statement of text.split('--> statement-breakpoint')) await client.exec(statement)
    }
    const client = await setup()
    try {
      await migrate(client)
      expect((await client.query('select id, issued_at is not null as issued, site, site_id from documents')).rows).toEqual([
        { id: 'inv', issued: true, site: null, site_id: null },
      ])
      expect((await client.query('select type, assign_on from number_ranges order by type')).rows).toEqual([
        { type: 'INVOICE', assign_on: 'issue' },
        { type: 'OFFER', assign_on: 'create' },
      ])
      expect((await client.query('select agents_may_issue from app_settings')).rows).toEqual([{ agents_may_issue: true }])
    } finally {
      await client.close()
    }
    const withPdf = await setup()
    try {
      await withPdf.exec(`insert into document_exports (id, document_id, filename, pdf, size_bytes, sha256) values ('e1', 'inv', 'R.pdf', '\\x25504446', 4, 'x')`)
      await expect(migrate(withPdf)).rejects.toThrow(/document_exports contains PDFs/)
    } finally {
      await withPdf.close()
    }
  })

  it('0003 removes soft-deleted rows for good and clears dangling source links', async () => {
    const { readFileSync } = await import('node:fs')
    const { PGlite } = await import('@electric-sql/pglite')
    const client = new PGlite()
    const run = async (file: string) => {
      const text = readFileSync(new URL(`../drizzle/${file}`, import.meta.url), 'utf8')
      for (const statement of text.split('--> statement-breakpoint')) await client.exec(statement)
    }
    try {
      for (const file of ['0000_auth_init.sql', '0001_domain.sql', '0002_customer_number_rename.sql']) await run(file)
      await client.exec(`
        insert into customers (id, name, deleted_at) values ('c-live', 'Live', null), ('c-gone', 'Gone', now());
        insert into documents (id, type, number, status, date, customer, vat_rate, source_document_id, deleted_at, customer_id) values
          ('offer-gone', 'OFFER', '2027-001', 'INVOICED', '2027-01-01', '{"name":"x"}', 20, null, now(), null),
          ('inv-live', 'INVOICE', null, 'DRAFT', '2027-01-02', '{"name":"x"}', 20, 'offer-gone', null, 'c-gone'),
          ('inv-orphan', 'INVOICE', null, 'DRAFT', '2027-01-03', '{"name":"x"}', 20, 'never-existed', null, null);
        insert into document_numbers (type, number, document_id) values ('OFFER', '2027-001', 'offer-gone');
      `)
      await run('0003_hard_delete.sql')
      await run('0004_export_numbering.sql')
      const docs = await client.query<{ id: string; source_document_id: string | null; customer_id: string | null }>(
        'select id, source_document_id, customer_id from documents order by id',
      )
      expect(docs.rows).toEqual([
        { id: 'inv-live', source_document_id: null, customer_id: null },
        { id: 'inv-orphan', source_document_id: null, customer_id: null },
      ])
      expect((await client.query('select id from customers')).rows).toEqual([{ id: 'c-live' }])
      expect((await client.query('select * from document_numbers')).rows).toEqual([])
    } finally {
      await client.close()
    }
  })
})
