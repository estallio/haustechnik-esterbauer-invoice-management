// Review findings: input bounds, free-text search, invoice status rules, reverse charge, export date, export
// timeout/compensation, render concurrency (503), stored export PDFs.
import type { Check } from '@hte/shared'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { documentNumbers } from '../src/db/schema/index.ts'
import { RenderLimiter, ServiceError, createDocument, exportDocument, getDocument, updateCompanySettings, updateDocument } from '../src/services/index.ts'
import type { DocumentCreateInput, ServiceContext } from '../src/services/index.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>
type Body = { error?: string; message?: string; issues?: unknown[]; checks?: Check[]; document?: { id: string; version: number } }

const codes = (checks: Check[] | undefined) => (checks ?? []).map((check) => check.code)

const invoice = (overrides: Partial<Extract<DocumentCreateInput, { type: 'INVOICE' }>> = {}): Extract<DocumentCreateInput, { type: 'INVOICE' }> => ({
  type: 'INVOICE',
  date: '2027-03-01',
  customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
  servicePeriod: { kind: 'DATE', date: '2027-02-27' },
  items: [{ type: 'POSITION', title: 'Montage', quantity: 2, unit: 'HOURS', unitPriceCents: 6500 }],
  ...overrides,
})

async function serviceError(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ServiceError)
  return error as ServiceError
}

/** PDF service fake: numbered PDFs, optionally slow (honours the abort signal). */
function pdfService() {
  let count = 0
  let gate: Promise<void> | null = null
  let open: () => void = () => {}
  const service = {
    get count() {
      return count
    },
    /** Following renders wait until `release()`. */
    hold() {
      gate = new Promise((resolve) => (open = resolve))
    },
    release() {
      open()
      gate = null
    },
    /** Renders that never finish (until aborted by the timeout). */
    hang: false,
    fetch: (async (_url: unknown, init?: RequestInit) => {
      count++
      const signal = init?.signal
      if (service.hang) {
        await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }))
      }
      if (gate) await gate
      return new Response(new TextEncoder().encode(`%PDF-1.7\n%render ${count}\n`), { headers: { 'content-type': 'application/pdf' } })
    }) as typeof fetch,
  }
  return service
}

describe('input bounds (422 instead of 500)', () => {
  let t: T
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp()
    call = api(t.app, await signIn(t.app))
  })
  afterAll(() => t.close())

  const position = (extra: Record<string, unknown>) => ({ type: 'POSITION', title: 'X', quantity: 1, unit: 'PIECES', unitPriceCents: 100, ...extra })

  it('rejects huge quantities, prices, discounts and totals', async () => {
    for (const extra of [{ quantity: 1e12 }, { quantity: -1_000_001 }, { unitPriceCents: 1e15 }, { discountPercent: 5000 }]) {
      const res = await call('POST', '/api/documents', { type: 'OFFER', items: [position(extra)] })
      expect(res.status, JSON.stringify(extra)).toBe(422)
      expect(await res.json()).toMatchObject({ error: 'validation_error', issues: expect.any(Array) })
    }
    const max = position({ quantity: 1_000_000, unitPriceCents: 1_000_000_000 })
    const tooBig = await call('POST', '/api/documents', { type: 'OFFER', items: [max, max] })
    expect(tooBig.status).toBe(422)
    expect(await tooBig.json()).toMatchObject({ error: 'validation_error', message: expect.stringContaining('Belegsumme ist zu groß') })
    // Within the bounds it is saved.
    expect((await call('POST', '/api/documents', { type: 'OFFER', items: [position({ quantity: 1000, unitPriceCents: 1_000_000 })] })).status).toBe(201)
    const doc = (await (await call('POST', '/api/documents', { type: 'OFFER' })).json()) as Body
    expect((await call('PATCH', `/api/documents/${doc.document!.id}`, { version: 1, items: [max, max] })).status).toBe(422)
  })
})

describe('free-text search', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await createDocument(t.ctx, {
      type: 'OFFER',
      subject: 'Heizung',
      items: [
        { type: 'GROUP', title: 'Material' },
        {
          type: 'POSITION',
          title: 'Wärmepumpe',
          text: 'inkl. Montage',
          quantity: 1,
          unit: 'PIECES',
          unitPriceCents: 100,
          alternatives: [{ title: 'Gastherme', text: 'Edelstahl-Abgasrohr', quantity: 1, unit: 'PIECES', unitPriceCents: 90 }],
        },
      ],
    })
  })
  afterAll(() => t.close())

  const search = async (q: string) => (await api(t.app, await signIn(t.app))('GET', `/api/documents?q=${encodeURIComponent(q)}`)).json() as Promise<{ total: number }>

  it('finds titles and texts of groups, positions and alternatives – not JSON keys or enum values', async () => {
    for (const q of ['wärmepumpe', 'Montage', 'material', 'Gastherme', 'edelstahl']) expect((await search(q)).total, q).toBe(1)
    for (const q of ['unitPriceCents', 'alternatives', 'POSITION', 'PIECES', 'discountPercent', 'title', '"id"']) {
      expect((await search(q)).total, q).toBe(0)
    }
  })
})

describe('invoice status only after export', () => {
  let t: T
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
    call = api(t.app, await signIn(t.app))
  })
  afterAll(() => t.close())

  it('rejects SENT/PAID/CANCELLED before the export with an explanatory check (422)', async () => {
    const created = await call('POST', '/api/documents', { ...invoice(), status: 'SENT' })
    expect(created.status).toBe(422)
    expect(await created.json()).toMatchObject({
      error: 'status_requires_export',
      checks: [{ code: 'STATUS_REQUIRES_EXPORT', severity: 'error', message: expect.stringContaining('„Wartet auf Zahlung“ ist erst nach dem Export') }],
    })
    const { document } = (await (await call('POST', '/api/documents', invoice())).json()) as Required<Body>
    for (const status of ['SENT', 'PAID', 'CANCELLED']) {
      const res = await call('PATCH', `/api/documents/${document.id}`, { version: 1, status })
      expect(res.status, status).toBe(422)
      expect(codes(((await res.json()) as Body).checks)).toEqual(['STATUS_REQUIRES_EXPORT'])
    }
    const exported = (await (await call('POST', `/api/documents/${document.id}/export`, {})).json()) as Required<Body>
    const paid = await call('PATCH', `/api/documents/${document.id}`, { version: exported.document.version, status: 'PAID' })
    expect(paid.status).toBe(200)
    // Back to DRAFT stays possible (editability); offers have no such rule.
    expect((await call('PATCH', `/api/documents/${document.id}`, { version: exported.document.version + 1, status: 'DRAFT' })).status).toBe(200)
    expect((await call('POST', '/api/documents', { type: 'OFFER', status: 'SENT' })).status).toBe(201)
  })
})

describe('reverse charge (Übergang der Steuerschuld)', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
  })
  afterAll(() => t.close())

  it('computes no VAT, requires the recipient UID and blocks the export without it', async () => {
    const customer = { name: 'Bau GmbH', address: 'Industriestraße 1\n4020 Linz', isBusiness: true }
    const created = await createDocument(t.ctx, invoice({ customer, reverseCharge: true }))
    expect(created.document).toMatchObject({ reverseCharge: true, vatRate: 20, totals: { netCents: 13_000, vatCents: 0, grossCents: 13_000 } })
    expect(created.checks).toEqual([expect.objectContaining({ code: 'REVERSE_CHARGE_UID_MISSING', severity: 'error' })])
    expect((await serviceError(exportDocument(t.ctx, created.document.id))).code).toBe('export_blocked')
    const fixed = await updateDocument(t.ctx, created.document.id, { version: 1, customer: { ...customer, uid: 'ATU12345678' } })
    expect(fixed.checks).toEqual([])
    expect((await exportDocument(t.ctx, created.document.id)).document).toMatchObject({ number: '2027-001', totals: { vatCents: 0 } })
    // Switching it off recomputes the VAT.
    const plain = await createDocument(t.ctx, invoice({ customer, reverseCharge: true }))
    expect((await updateDocument(t.ctx, plain.document.id, { version: 1, reverseCharge: false })).document.totals.vatCents).toBe(2_600)
    // 0 % without reverse charge: warning only.
    expect(codes((await createDocument(t.ctx, invoice({ vatRate: 0 }))).checks)).toEqual(['VAT_ZERO'])
  })
})

describe('export: date, timeout, compensation, concurrency, stored PDF', () => {
  const pdf = pdfService()
  const limiter = new RenderLimiter({ concurrency: 1, maxQueue: 0 })
  let t: T
  let ctx: ServiceContext
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp({ pdfFetch: pdf.fetch, pdfTimeoutMs: 300, limiter })
    await updateCompanySettings(t.ctx, company)
    // Today = 2027-04-01 (Vienna).
    ctx = { ...t.ctx, now: () => new Date('2027-04-01T08:00:00Z') }
    call = api(t.app, await signIn(t.app))
  })
  afterAll(() => t.close())

  const reservations = async (id: string) => (await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, id))).map((r) => r.number)

  it('sets an earlier invoice date to the export date (info check); later dates and offers stay', async () => {
    const early = await createDocument(ctx, invoice({ date: '2027-03-01' }))
    const exported = await exportDocument(ctx, early.document.id)
    expect(exported.document).toMatchObject({ date: '2027-04-01', number: '2027-001' })
    expect(exported.checks).toEqual([
      {
        code: 'DATE_SET_TO_EXPORT_DATE',
        severity: 'info',
        message: 'Das Rechnungsdatum wurde beim Export vom 01.03.2027 auf den 01.04.2027 (Ausstellungsdatum) gesetzt.',
        path: ['date'],
      },
    ])
    // Re-export keeps the date of issue.
    expect((await exportDocument({ ...ctx, now: () => new Date('2027-05-01T08:00:00Z') }, early.document.id)).document.date).toBe('2027-04-01')
    const later = await createDocument(ctx, invoice({ date: '2027-04-10' }))
    expect((await exportDocument(ctx, later.document.id)).document.date).toBe('2027-04-10')
    const offer = await createDocument(ctx, { type: 'OFFER', date: '2027-01-10', customer: { name: 'Max', address: 'Linz' }, items: invoice().items! })
    expect((await exportDocument(ctx, offer.document.id)).document.date).toBe('2027-01-10')
  })

  it('aborts a hanging render after the timeout and consumes nothing (number, date, version restored)', async () => {
    const draft = await createDocument(ctx, invoice({ date: '2027-03-15' }))
    pdf.hang = true
    try {
      const error = await serviceError(exportDocument(ctx, draft.document.id))
      expect(error).toMatchObject({ code: 'pdf_service_error', message: expect.stringContaining('zu lange') })
    } finally {
      pdf.hang = false
    }
    expect(await getDocument(ctx, draft.document.id)).toMatchObject({ number: null, date: '2027-03-15', status: 'DRAFT', exportedAt: null, version: 1 })
    expect(await reservations(draft.document.id)).toEqual([])
    // The number that was reserved during the failed export is assigned next.
    expect((await exportDocument(ctx, draft.document.id)).document.number).toBe('2027-003')
  })

  it('answers 503 when all render slots are busy (no number consumed)', async () => {
    const a = await createDocument(ctx, invoice())
    const b = await createDocument(ctx, invoice())
    pdf.hold()
    const first = exportDocument(ctx, a.document.id)
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(limiter.active).toBe(1)
      const busy = await call('POST', `/api/documents/${b.document.id}/export`, {})
      expect(busy.status).toBe(503)
      expect(await busy.json()).toMatchObject({ error: 'busy', message: expect.stringContaining('ausgelastet') })
      expect((await call('GET', `/api/documents/${b.document.id}/pdf?preview=true`)).status).toBe(503)
      expect(await getDocument(ctx, b.document.id)).toMatchObject({ number: null, version: 1 })
    } finally {
      pdf.release()
    }
    expect((await first).document.number).toBe('2027-004')
    expect(limiter.active).toBe(0)
  })

  it('serves the stored PDF of the export; ?preview=true renders the current state', async () => {
    const { document } = await createDocument(ctx, invoice({ date: '2027-04-02' }))
    const res = await call('POST', `/api/documents/${document.id}/export`, {})
    expect(res.status).toBe(200)
    const exported = (await res.json()) as { document: { version: number }; pdf: { base64: string } }
    const issued = Buffer.from(exported.pdf.base64, 'base64')
    const rendersAfterExport = pdf.count

    // Edited afterwards (still possible for people) – the stored PDF stays what was issued.
    expect((await call('PATCH', `/api/documents/${document.id}`, { version: exported.document.version, subject: 'geändert' })).status).toBe(200)
    const stored = await call('GET', `/api/documents/${document.id}/pdf`)
    expect(stored.status).toBe(200)
    expect(stored.headers.get('x-pdf-source')).toBe('stored')
    expect(Buffer.from(await stored.arrayBuffer())).toEqual(issued)
    expect(pdf.count).toBe(rendersAfterExport)

    const preview = await call('GET', `/api/documents/${document.id}/pdf?preview=true`)
    expect(preview.headers.get('x-pdf-source')).toBe('preview')
    expect(Buffer.from(await preview.arrayBuffer())).not.toEqual(issued)
    expect(pdf.count).toBe(rendersAfterExport + 1)
    // Drafts: always a preview.
    const draft = await createDocument(ctx, invoice())
    expect((await call('GET', `/api/documents/${draft.document.id}/pdf`)).headers.get('x-pdf-source')).toBe('preview')
  })
})
