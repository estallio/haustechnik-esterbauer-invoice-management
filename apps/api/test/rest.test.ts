import { toTypstData } from '@hte/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { legacyDexieExport, legacyRxdbDump } from '../../../packages/shared/src/__fixtures__/legacyDocuments.ts'
import { createDocument, getDocument, listDocuments, toDomainDocument } from '../src/services/index.ts'
import { sampleOfferInput } from './fixtures.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

describe('auth required', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
  })
  afterAll(() => t.close())

  it('rejects every domain route without a session', async () => {
    const doc = (await (await t.app.request('/openapi.json')).json()) as { paths: Record<string, Record<string, unknown>> }
    const routes = Object.entries(doc.paths)
      .filter(([path]) => path.startsWith('/api/'))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => [method.toUpperCase(), path.replace('{id}', 'x')] as const))
    expect(routes.length).toBeGreaterThanOrEqual(17)
    for (const [method, path] of routes) {
      const res = await t.app.request(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? null : '{}' })
      expect(res.status, `${method} ${path}`).toBe(401)
      expect(await res.json()).toMatchObject({ error: 'http_error', message: 'Nicht angemeldet' })
    }
  })

  it('documents all routes in /openapi.json', async () => {
    const doc = (await (await t.app.request('/openapi.json')).json()) as {
      paths: Record<string, Record<string, { security?: unknown }>>
      components: { schemas: Record<string, unknown>; securitySchemes: Record<string, unknown> }
    }
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/documents',
        '/api/documents/{id}',
        '/api/documents/{id}/duplicate',
        '/api/documents/{id}/convert',
        '/api/documents/{id}/pdf',
        '/api/customers',
        '/api/customers/{id}',
        '/api/settings/company',
        '/api/settings/number-ranges',
        '/api/import/legacy',
      ]),
    )
    expect(doc.paths['/api/documents']?.post?.security).toEqual([{ cookieAuth: [] }])
    expect(doc.components.securitySchemes.cookieAuth).toBeDefined()
    expect(Object.keys(doc.components.schemas)).toEqual(expect.arrayContaining(['Document', 'DocumentCreateInput', 'Customer', 'Error']))
  })
})

describe('customers and settings (REST)', () => {
  let t: T
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp()
    call = api(t.app, await signIn(t.app))
  })
  afterAll(() => t.close())

  it('creates, searches, updates and deletes customers', async () => {
    const res = await call('POST', '/api/customers', { customerNumber: 'K-0412', name: 'Familie Berger', address: 'Lindenweg 12\n4060 Leonding' })
    expect(res.status).toBe(201)
    const customer = (await res.json()) as { id: string; isBusiness: boolean; uid: string | null }
    expect(customer).toMatchObject({ isBusiness: false, uid: null })
    await call('POST', '/api/customers', { name: 'Bau GmbH', isBusiness: true, uid: 'ATU12345678' })

    const dup = await call('POST', '/api/customers', { customerNumber: 'K-0412', name: 'Andere' })
    expect(dup.status).toBe(409)
    expect(await dup.json()).toMatchObject({ error: 'conflict', message: 'Die Kundennummer K-0412 ist bereits vergeben.' })
    expect((await call('POST', '/api/customers', { name: '  ' })).status).toBe(422)

    const search = (await (await call('GET', '/api/customers?q=leonding')).json()) as { total: number; items: { name: string }[] }
    expect(search.total).toBe(1)
    expect(search.items[0]?.name).toBe('Familie Berger')

    const patched = await call('PATCH', `/api/customers/${customer.id}`, { email: 'berger@example.at' })
    expect(await patched.json()).toMatchObject({ email: 'berger@example.at', name: 'Familie Berger' })
    expect((await call('DELETE', `/api/customers/${customer.id}`)).status).toBe(200)
    expect((await call('GET', `/api/customers/${customer.id}`)).status).toBe(404)
    expect(((await (await call('GET', '/api/customers')).json()) as { total: number }).total).toBe(1)
  })

  it('stores company settings', async () => {
    const missing = await call('GET', '/api/settings/company')
    expect(missing.status).toBe(422)
    expect(await missing.json()).toMatchObject({ error: 'company_not_configured' })
    expect((await call('PUT', '/api/settings/company', { name: 'x' })).status).toBe(422)
    const put = await call('PUT', '/api/settings/company', company)
    expect(put.status).toBe(200)
    expect(await (await call('GET', '/api/settings/company')).json()).toEqual(company)
  })

  it('reads and validates number ranges; new pattern is used for new numbers', async () => {
    expect(await (await call('GET', '/api/settings/number-ranges')).json()).toEqual({
      OFFER: { pattern: '{YYYY}-{SEQ:3}' },
      INVOICE: { pattern: '{YYYY}-{SEQ:3}' },
    })
    const bad = await call('PUT', '/api/settings/number-ranges', { INVOICE: { pattern: 'R-{YYYY}' } })
    expect(bad.status).toBe(422)
    expect(((await bad.json()) as { message: string }).message).toContain('genau einen Platzhalter {SEQ}')
    const ok = await call('PUT', '/api/settings/number-ranges', { INVOICE: { pattern: 'R-{YY}/{SEQ:4}' } })
    expect(await ok.json()).toEqual({ OFFER: { pattern: '{YYYY}-{SEQ:3}' }, INVOICE: { pattern: 'R-{YY}/{SEQ:4}' } })
    const created = await call('POST', '/api/documents', { type: 'INVOICE', date: '2027-03-01' })
    expect(created.status).toBe(201)
    expect(((await created.json()) as { document: { number: string } }).document.number).toBe('R-27/0001')
  })

  it('updates documents via REST with warnings and optimistic locking', async () => {
    const created = (await (await call('POST', '/api/documents', { type: 'OFFER', date: '2027-03-01' })).json()) as {
      document: { id: string; number: string }
    }
    expect(created.document.number).toBe('2027-001')
    const res = await call('PATCH', `/api/documents/${created.document.id}`, { version: 1, number: '2026-005' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { warnings: { code: string }[] }
    expect(body.warnings.map((w) => w.code)).toEqual(['DIFFERENT_YEAR', 'GAP'])
    const stale = await call('PATCH', `/api/documents/${created.document.id}`, { version: 1, subject: 'x' })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'version_conflict', details: { currentVersion: 2 } })
    expect((await call('GET', '/api/documents/unknown')).status).toBe(404)
    expect((await call('DELETE', `/api/documents/${created.document.id}?version=2`)).status).toBe(200)
  })
})

describe('legacy import', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
  })
  afterAll(() => t.close())

  it('reports a dry run without writing', async () => {
    const call = api(t.app, await signIn(t.app))
    const res = await call('POST', '/api/import/legacy', { dump: legacyDexieExport, dryRun: true })
    expect(res.status).toBe(200)
    const report = (await res.json()) as { dryRun: boolean; imported: { legacyId: string; number: string | null; warnings: string[] }[]; skipped: unknown[] }
    expect(report.dryRun).toBe(true)
    expect(report.imported.map((d) => [d.legacyId, d.number])).toEqual([
      ['OFFER-plain', '2026-007'],
      ['INVOICE-loose', null],
    ])
    expect(report.imported[0]?.warnings.length).toBeGreaterThan(0)
    expect(report.skipped).toHaveLength(1) // deleted document
    expect((await listDocuments(t.ctx, { includeDeleted: true })).total).toBe(0)
  })

  it('imports with old numbers, reports number conflicts and skips re-imports', async () => {
    await createDocument(t.ctx, { type: 'INVOICE', date: '2021-10-01', number: '2021-042' })
    const { importLegacyDocuments } = await import('../src/services/legacyImport.ts')
    const report = await importLegacyDocuments(t.ctx, { dump: legacyRxdbDump })
    expect(report.format).toBe('RXDB_DUMP')
    expect(report.imported.map((d) => [d.id, d.number])).toEqual([
      ['INVOICE-abc123', null],
      ['OFFER-old0', '2020-001'],
    ])
    expect(report.numberConflicts).toEqual([
      expect.objectContaining({ id: 'INVOICE-abc123', number: '2021-042', message: expect.stringContaining('bereits vergeben') }),
    ])
    const imported = await getDocument(t.ctx, 'OFFER-old0')
    expect(imported).toMatchObject({ number: '2020-001', date: '2020-09-13', vatRate: 20, totals: { netCents: 120_000, grossCents: 144_000 } })
    const again = await importLegacyDocuments(t.ctx, { dump: legacyRxdbDump })
    expect(again.imported).toEqual([])
    expect(again.skipped.map((s) => s.reason)).toEqual([expect.stringContaining('bereits vorhanden'), expect.stringContaining('bereits vorhanden')])
    await expect(importLegacyDocuments(t.ctx, { dump: { foo: 1 } })).rejects.toMatchObject({ code: 'validation_error' })
  })
})

describe('PDF', () => {
  const calls: { url: string; body: unknown }[] = []
  let upstreamStatus = 200
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
    if (upstreamStatus !== 200) {
      return new Response(JSON.stringify({ error: 'template_error', message: 'Feld fehlt' }), { status: upstreamStatus })
    }
    return new Response(new TextEncoder().encode('%PDF-1.7\n…'), { headers: { 'content-type': 'application/pdf' } })
  }) as typeof fetch

  let t: T
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp({ pdfFetch: fakeFetch })
    call = api(t.app, await signIn(t.app))
  })
  afterAll(() => t.close())

  it('needs company settings', async () => {
    const { document } = await createDocument(t.ctx, sampleOfferInput())
    const res = await call('GET', `/api/documents/${document.id}/pdf`)
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ error: 'company_not_configured' })
    expect(calls).toHaveLength(0)
  })

  it('renders through the PDF service', async () => {
    await call('PUT', '/api/settings/company', company)
    const { document } = await createDocument(t.ctx, { ...sampleOfferInput(), subject: 'Heizungstausch', projectName: 'intern' })
    const res = await call('GET', `/api/documents/${document.id}/pdf?download=true`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('content-disposition')).toContain(`attachment; filename="Angebot_${document.number}.pdf"`)
    expect(new TextDecoder().decode((await res.arrayBuffer()).slice(0, 5))).toBe('%PDF-')
    const last = calls.at(-1)!
    expect(last.url).toBe('http://pdf.test/render')
    expect(last.body).toEqual(JSON.parse(JSON.stringify(toTypstData(toDomainDocument(document), company))))
    expect((last.body as { data: { subject?: string } }).data.subject).toBe('Heizungstausch')
    expect(JSON.stringify(last.body)).not.toContain('intern')
  })

  it('maps PDF service errors to 502', async () => {
    upstreamStatus = 422
    const { document } = await createDocument(t.ctx, sampleOfferInput())
    const res = await call('GET', `/api/documents/${document.id}/pdf`)
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ error: 'pdf_service_error', message: 'PDF-Erstellung fehlgeschlagen: Feld fehlt' })
    upstreamStatus = 200
  })
})
