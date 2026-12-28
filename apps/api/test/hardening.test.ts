// Review findings: input bounds, free-text search, invoice status (free + warning), reverse charge, issue date, issue
// timeout/compensation, render concurrency (503), frozen issued PDFs vs. previews.
import type { Check } from '@hte/shared'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { documentNumbers } from '../src/db/schema/index.ts'
import {
  RenderLimiter,
  ServiceError,
  createDocument,
  findNumberGaps,
  getDocument,
  issueDocument,
  updateCompanySettings,
  updateDocument,
} from '../src/services/index.ts'
import type { DocumentCreateInput, ServiceContext } from '../src/services/index.ts'
import { asServiceError } from '../src/services/errors.ts'
import { api, createTestApp, fakePdfFetch, signIn } from './helpers.ts'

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
    call = api(t.app, await signIn(t))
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

  const search = async (q: string) => (await api(t.app, await signIn(t))('GET', `/api/documents?q=${encodeURIComponent(q)}`)).json() as Promise<{ total: number }>

  it('finds titles and texts of groups, positions and alternatives – not JSON keys or enum values', async () => {
    for (const q of ['wärmepumpe', 'Montage', 'material', 'Gastherme', 'edelstahl']) expect((await search(q)).total, q).toBe(1)
    for (const q of ['unitPriceCents', 'alternatives', 'POSITION', 'PIECES', 'discountPercent', 'title', '"id"']) {
      expect((await search(q)).total, q).toBe(0)
    }
  })
})

describe('invoice status: freely settable, warning when not issued', () => {
  let t: T
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
    call = api(t.app, await signIn(t))
  })
  afterAll(() => t.close())

  it('allows SENT/PAID/CANCELLED without issuing; SENT/PAID get the warning STATUS_NOT_ISSUED', async () => {
    const created = await call('POST', '/api/documents', { ...invoice(), status: 'SENT' })
    expect(created.status).toBe(201)
    expect(((await created.json()) as Body).checks).toEqual([
      {
        code: 'STATUS_NOT_ISSUED',
        severity: 'warning',
        message: expect.stringContaining('als „Wartet auf Zahlung“ markiert, wurde aber noch nicht ausgestellt'),
        path: ['status'],
      },
    ])
    const { document } = (await (await call('POST', '/api/documents', invoice())).json()) as Required<Body>
    let version = document.version
    for (const [status, expected] of [['PAID', ['STATUS_NOT_ISSUED']], ['CANCELLED', []], ['DRAFT', []]] as const) {
      const res = await call('PATCH', `/api/documents/${document.id}`, { version: version++, status })
      expect(res.status, status).toBe(200)
      expect(codes(((await res.json()) as Body).checks), status).toEqual(expected)
    }
    // Issued: no warning. Marked as paid afterwards: fine.
    const issued = (await (await call('POST', `/api/documents/${document.id}/issue`, {})).json()) as Required<Body>
    const paid = await call('PATCH', `/api/documents/${document.id}`, { version: issued.document.version, status: 'PAID' })
    expect(paid.status).toBe(200)
    expect(((await paid.json()) as Body).checks).toEqual([])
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

  it('is off by default; when set: no VAT, recipient UID required, issuing blocked without it', async () => {
    expect((await createDocument(t.ctx, invoice())).document.reverseCharge).toBe(false)
    const customer = { name: 'Bau GmbH', address: 'Industriestraße 1\n4020 Linz', isBusiness: true }
    const created = await createDocument(t.ctx, invoice({ customer, reverseCharge: true }))
    expect(created.document).toMatchObject({ reverseCharge: true, vatRate: 20, totals: { netCents: 13_000, vatCents: 0, grossCents: 13_000 } })
    expect(created.checks).toEqual([expect.objectContaining({ code: 'REVERSE_CHARGE_UID_MISSING', severity: 'error' })])
    expect((await serviceError(issueDocument(t.ctx, created.document.id))).code).toBe('issue_blocked')
    const fixed = await updateDocument(t.ctx, created.document.id, { version: 1, customer: { ...customer, uid: 'ATU12345678' } })
    expect(fixed.checks).toEqual([])
    expect((await issueDocument(t.ctx, created.document.id)).document).toMatchObject({ number: '2027-001', totals: { vatCents: 0 } })
    // Switching it off recomputes the VAT.
    const plain = await createDocument(t.ctx, invoice({ customer, reverseCharge: true }))
    expect((await updateDocument(t.ctx, plain.document.id, { version: 1, reverseCharge: false })).document.totals.vatCents).toBe(2_600)
    // 0 % without reverse charge: warning only.
    expect(codes((await createDocument(t.ctx, invoice({ vatRate: 0 }))).checks)).toEqual(['VAT_ZERO'])
  })
})

describe('issue: date, timeout, compensation, concurrency, frozen PDF', () => {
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
    call = api(t.app, await signIn(t))
  })
  afterAll(() => t.close())

  const reservations = async (id: string) => (await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, id))).map((r) => r.number)

  it('sets an earlier invoice date to the issue date (info check); later dates and offers stay', async () => {
    const early = await createDocument(ctx, invoice({ date: '2027-03-01' }))
    const exported = await issueDocument(ctx, early.document.id)
    expect(exported.document).toMatchObject({ date: '2027-04-01', number: '2027-001' })
    expect(exported.checks).toEqual([
      {
        code: 'DATE_SET_TO_ISSUE_DATE',
        severity: 'info',
        message: 'Das Rechnungsdatum wurde beim Ausstellen vom 01.03.2027 auf den 01.04.2027 (Ausstellungsdatum) gesetzt.',
        path: ['date'],
      },
    ])
    // Issuing again keeps the date of issue.
    expect((await issueDocument({ ...ctx, now: () => new Date('2027-05-01T08:00:00Z') }, early.document.id)).document.date).toBe('2027-04-01')
    const later = await createDocument(ctx, invoice({ date: '2027-04-10' }))
    expect((await issueDocument(ctx, later.document.id)).document.date).toBe('2027-04-10')
    const offer = await createDocument(ctx, { type: 'OFFER', date: '2027-01-10', customer: { name: 'Max', address: 'Linz' }, items: invoice().items! })
    expect((await issueDocument(ctx, offer.document.id)).document.date).toBe('2027-01-10')
  })

  it('aborts a hanging render after the timeout and consumes nothing (number and date restored, version counts up)', async () => {
    const draft = await createDocument(ctx, invoice({ date: '2027-03-15' }))
    pdf.hang = true
    try {
      const error = await serviceError(issueDocument(ctx, draft.document.id))
      expect(error).toMatchObject({ code: 'pdf_service_error', message: expect.stringContaining('zu lange') })
    } finally {
      pdf.hang = false
    }
    expect(await getDocument(ctx, draft.document.id)).toMatchObject({
      number: null,
      date: '2027-03-15',
      status: 'DRAFT',
      issuedAt: null,
      version: 3,
    })
    // Someone who loaded the document before (version 1) or during (version 2) the failed issue has to reload.
    for (const version of [1, 2]) {
      expect((await serviceError(updateDocument(ctx, draft.document.id, { version, subject: 'veraltet' }))).code).toBe('version_conflict')
    }
    expect(await reservations(draft.document.id)).toEqual([])
    // The number that was reserved during the failed issue is assigned next.
    expect((await issueDocument(ctx, draft.document.id)).document.number).toBe('2027-003')
  })

  it('answers 503 when all render slots are busy (no number consumed)', async () => {
    const a = await createDocument(ctx, invoice())
    const b = await createDocument(ctx, invoice())
    pdf.hold()
    const first = issueDocument(ctx, a.document.id)
    try {
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(limiter.active).toBe(1)
      const busy = await call('POST', `/api/documents/${b.document.id}/issue`, {})
      expect(busy.status).toBe(503)
      expect(await busy.json()).toMatchObject({ error: 'busy', message: expect.stringContaining('ausgelastet') })
      expect((await call('GET', `/api/documents/${b.document.id}/preview.pdf`)).status).toBe(503)
      expect(await getDocument(ctx, b.document.id)).toMatchObject({ number: null, version: 1 })
    } finally {
      pdf.release()
    }
    expect((await first).document.number).toBe('2027-004')
    expect(limiter.active).toBe(0)
  })

  it('serves the frozen PDF of the issue; preview.pdf renders the current state', async () => {
    const { document } = await createDocument(ctx, invoice({ date: '2027-04-02' }))
    const res = await call('POST', `/api/documents/${document.id}/issue`, {})
    expect(res.status).toBe(200)
    const result = (await res.json()) as { document: { version: number }; file: { downloadPath: string } }
    const issued = Buffer.from(await (await call('GET', result.file.downloadPath)).arrayBuffer())
    const rendersAfterIssue = pdf.count

    // Edited afterwards (still possible for people) – the frozen PDF stays what was issued.
    expect((await call('PATCH', `/api/documents/${document.id}`, { version: result.document.version, subject: 'geändert' })).status).toBe(200)
    const stored = await call('GET', `/api/documents/${document.id}/pdf`)
    expect(stored.status).toBe(200)
    expect(Buffer.from(await stored.arrayBuffer())).toEqual(issued)
    expect(pdf.count).toBe(rendersAfterIssue)

    const preview = await call('GET', `/api/documents/${document.id}/preview.pdf`)
    expect(Buffer.from(await preview.arrayBuffer())).not.toEqual(issued)
    expect(pdf.count).toBe(rendersAfterIssue + 1)
  })
})

describe('failed issue: no permanent gap in the invoice numbers', () => {
  /** Next renders, in order; without entry: a normal PDF. */
  const renders: (() => Promise<void>)[] = []
  let t: T
  let ctx: ServiceContext
  beforeAll(async () => {
    t = await createTestApp({
      pdfFetch: (async (...args: Parameters<typeof fetch>) => {
        await renders.shift()?.()
        return fakePdfFetch(...args)
      }) as typeof fetch,
    })
    await updateCompanySettings(t.ctx, company)
    ctx = { ...t.ctx, now: () => new Date('2027-04-01T08:00:00Z') }
  })
  afterAll(() => t.close())

  const draft = async () => (await createDocument(ctx, invoice())).document.id
  const numbers = async (id: string) =>
    (await t.db.select().from(documentNumbers).where(eq(documentNumbers.documentId, id))).map((r) => r.number)

  /** Starts issuing `id`; the render waits (`started` resolves when it began) until `finish()` lets it succeed or fail. */
  function heldIssue(id: string) {
    let finish: (error?: Error) => void = () => {}
    let begin: () => void = () => {}
    const started = new Promise<void>((resolve) => (begin = resolve))
    renders.push(() => {
      begin()
      return new Promise<void>((resolve, reject) => (finish = (error) => (error ? reject(error) : resolve())))
    })
    const result = issueDocument(ctx, id)
    result.catch(() => {}) // awaited later
    return { started, result, finish: (error?: Error) => finish(error) }
  }

  it('keeps the number on the draft if a higher one was assigned meanwhile; issuing again uses it', async () => {
    const [a, b, c] = [await draft(), await draft(), await draft()]
    const held = heldIssue(a)
    await held.started
    expect((await issueDocument(ctx, b)).document.number).toBe('2027-002')
    held.finish(new Error('connection refused'))
    expect((await serviceError(held.result)).code).toBe('pdf_service_error')

    expect(await getDocument(ctx, a)).toMatchObject({ number: '2027-001', date: '2027-03-01', status: 'DRAFT', issuedAt: null, version: 3 })
    expect(await numbers(a)).toEqual(['2027-001'])
    expect((await issueDocument(ctx, c)).document.number).toBe('2027-003')
    expect((await issueDocument(ctx, a, { version: 3 })).document).toMatchObject({ number: '2027-001', date: '2027-04-01', status: 'SENT' })
    expect((await findNumberGaps(ctx)).years).toMatchObject([{ year: 2027, lastNumber: '2027-003', missing: [] }])
  })

  it('is compensated as well when storing the PDF fails (disk full)', async () => {
    const id = await draft()
    const put = t.storage.put.bind(t.storage)
    t.storage.put = () => Promise.reject(new Error('ENOSPC: no space left on device'))
    try {
      await expect(issueDocument(ctx, id)).rejects.toThrow('ENOSPC')
    } finally {
      t.storage.put = put
    }
    expect(await getDocument(ctx, id)).toMatchObject({ number: null, date: '2027-03-01', status: 'DRAFT', issuedAt: null, version: 3 })
    expect(await numbers(id)).toEqual([])
    expect((await issueDocument(ctx, id)).document.number).toBe('2027-004')
  })

  it('leaves a document alone that was edited while rendering (409, the number stays on it)', async () => {
    const id = await draft()
    const held = heldIssue(id)
    await held.started
    await updateDocument(ctx, id, { version: 2, subject: 'inzwischen geändert' })
    held.finish()
    expect((await serviceError(held.result)).code).toBe('version_conflict')
    expect(await getDocument(ctx, id)).toMatchObject({ number: '2027-005', subject: 'inzwischen geändert', status: 'DRAFT', version: 3 })
    expect((await issueDocument(ctx, id)).document.number).toBe('2027-005')
  })
})

describe('NUL characters (422 instead of 500)', () => {
  it('rejects them in text columns, jsonb and the search', async () => {
    const t = await createTestApp()
    try {
      const call = api(t.app, await signIn(t))
      const requests: [string, string, unknown?][] = [
        ['POST', '/api/documents', { type: 'OFFER', subject: 'a\u0000b' }],
        [
          'POST',
          '/api/documents',
          { type: 'OFFER', items: [{ type: 'POSITION', title: 'a\u0000b', quantity: 1, unit: 'PIECES', unitPriceCents: 1 }] },
        ],
        ['POST', '/api/customers', { name: 'a\u0000b' }],
        ['GET', '/api/documents?q=a%00b'],
      ]
      for (const [method, path, body] of requests) {
        const res = await call(method, path, body)
        expect(res.status, `${method} ${path}`).toBe(422)
        expect(await res.json()).toMatchObject({ error: 'validation_error', message: expect.stringContaining('ungültige Zeichen') })
      }
    } finally {
      await t.close()
    }
  })

  it('maps the SQLSTATEs of text and jsonb, also when wrapped; other errors stay internal', () => {
    for (const code of ['22021', '22P05']) {
      const driverError = Object.assign(new Error('driver'), { code })
      expect(asServiceError(driverError)).toMatchObject({ code: 'validation_error' })
      expect(asServiceError(new Error('Failed query', { cause: driverError }))).toMatchObject({ code: 'validation_error' })
    }
    expect(asServiceError(Object.assign(new Error('driver'), { code: '23505' }))).toBeNull()
    expect(asServiceError(new Error('x'))).toBeNull()
  })
})
