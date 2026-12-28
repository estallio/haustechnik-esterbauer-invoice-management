import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { createSupplier, issueDocument, setDiscountGroups, startCatalogImport, updateCompanySettings } from '../src/services/index.ts'
import { sampleOfferInput } from './fixtures.ts'
import { TEST_PASSWORD, cookieHeader, createTestApp, json, signIn, TEST_ORIGIN } from './helpers.ts'

const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n%mock\n')

let t: Awaited<ReturnType<typeof createTestApp>>
let cookie: string
let token: string
const pdfRequests: unknown[] = []

beforeAll(async () => {
  t = await createTestApp({
    pdfFetch: (async (_url: unknown, init?: RequestInit) => {
      pdfRequests.push(JSON.parse(String(init?.body)))
      return new Response(PDF_BYTES, { status: 200, headers: { 'content-type': 'application/pdf' } })
    }) as typeof fetch,
  })
  await signIn(t, 'agent@example.com')
  const res = await t.app.request('/api/auth/sign-in/email', json({ email: 'agent@example.com', password: TEST_PASSWORD }))
  cookie = cookieHeader(res)
  token = res.headers.get('set-auth-token') ?? ''
  await updateCompanySettings(t.ctx, company)
})
afterAll(() => t.close())

/** MCP client talking to the in-process app (no network). */
async function connect(headers: Record<string, string>) {
  const client = new Client({ name: 'test', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3000/mcp'), {
    requestInit: { headers },
    fetch: (url, init) => Promise.resolve(t.app.fetch(new Request(url, init))),
  })
  await client.connect(transport)
  return client
}

type ToolResult = { isError?: boolean; structuredContent?: Record<string, any>; content: { type: string; [k: string]: any }[] }
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as unknown as ToolResult
const textOf = (r: ToolResult) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')

describe('auth', () => {
  const init = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
  }
  const post = (headers: Record<string, string>) =>
    t.app.request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(init),
    })

  it('rejects unauthenticated requests', async () => {
    for (const method of ['POST', 'GET', 'DELETE']) {
      const res = await t.app.request('/mcp', { method, headers: { accept: 'application/json, text/event-stream' } })
      expect(res.status).toBe(401)
    }
    expect((await post({ authorization: 'Bearer wrong' })).status).toBe(401)
  })

  it('answers GET/DELETE of authenticated clients with 405 (stateless server)', async () => {
    const headers = { authorization: `Bearer ${token}`, accept: 'text/event-stream' }
    for (const method of ['GET', 'DELETE']) {
      const res = await t.app.request('/mcp', { method, headers })
      expect(res.status).toBe(405)
      expect(res.headers.get('allow')).toBe('POST')
    }
  })

  it('accepts the session cookie and a bearer token', async () => {
    expect(token).not.toBe('')
    expect((await post({ cookie, origin: TEST_ORIGIN })).status).toBe(200)
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200)
  })
})

describe('tools', () => {
  it('lists all tools with German descriptions and object schemas', async () => {
    const client = await connect({ authorization: `Bearer ${token}` })
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [
        'article_to_position',
        'attach_file',
        'calculate_totals',
        'check_document',
        'compare_prices',
        'convert_items_to_groups',
        'convert_offer_to_invoice',
        'copy_items',
        'create_customer',
        'create_customer_site',
        'create_document',
        'customer_overview',
        'delete_document',
        'duplicate_document',
        'find_number_gaps',
        'get_article',
        'get_company_settings',
        'get_customer',
        'get_document',
        'get_file',
        'get_issued_pdf',
        'get_number_ranges',
        'issue_document',
        'list_customer_sites',
        'list_files',
        'list_suppliers',
        'preview_document_pdf',
        'search_articles',
        'search_customers',
        'search_documents',
        'search_items',
        'set_document_discount',
        'update_customer_site',
        'update_document',
      ].sort(),
    )
    for (const tool of tools) {
      expect(tool.description?.length).toBeGreaterThan(20)
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.outputSchema?.type).toBe('object')
    }
    const create = tools.find((tool) => tool.name === 'create_document')!
    expect(Object.keys(create.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['type', 'items', 'customer', 'customerId', 'siteId']))
    expect(create.inputSchema.required ?? []).not.toContain('reverseCharge')
    expect(JSON.stringify(create.inputSchema.properties?.reverseCharge)).toContain('ausgeblendet')
    expect(create.inputSchema.properties).not.toHaveProperty('status')
    expect(create.inputSchema.properties).not.toHaveProperty('number')
    const update = tools.find((tool) => tool.name === 'update_document')!
    expect(update.inputSchema.required).toEqual(expect.arrayContaining(['id', 'version']))
    expect(tools.find((tool) => tool.name === 'delete_document')!.annotations).toMatchObject({ destructiveHint: true })
    expect(tools.find((tool) => tool.name === 'search_items')!.annotations).toMatchObject({ readOnlyHint: true })
    await client.close()
  })

  it('create → search → convert → pdf, plus customers, settings and totals', async () => {
    const client = await connect({ cookie, origin: TEST_ORIGIN })

    // customer
    const customer = await call(client, 'create_customer', { name: 'Bau GmbH', address: 'Industriestraße 5\n4030 Linz', isBusiness: true, customerNumber: 'K-0001' })
    expect(customer.isError).toBeFalsy()
    const customerId = customer.structuredContent!.customer.id as string
    const found = await call(client, 'search_customers', { q: 'bau' })
    expect(found.structuredContent!.total).toBe(1)
    expect((await call(client, 'get_customer', { id: customerId })).structuredContent!.customer.customerNumber).toBe('K-0001')

    expect(textOf(await call(client, 'get_customer', { id: customerId }))).toMatch(/K-0001 · Bau GmbH/)

    // create offer (draft, automatic number, customer snapshot with customerNumber)
    const { type: _t, ...offerFields } = sampleOfferInput()
    const created = await call(client, 'create_document', { type: 'OFFER', ...offerFields, customer: undefined, customerId, date: '2027-03-12' })
    expect(created.isError).toBeFalsy()
    const offer = created.structuredContent!.document
    expect(offer).toMatchObject({ type: 'OFFER', status: 'DRAFT', number: '2027-001', customerId, version: 1 })
    expect(offer.customer).toMatchObject({ name: 'Bau GmbH', customerNumber: 'K-0001', isBusiness: true })
    expect(offer.totals.grossCents).toBe(2_776_926)
    expect(textOf(created)).toContain('2027-001')
    expect(created.structuredContent!.checks).toEqual([])
    expect(created.structuredContent).not.toHaveProperty('invoicing')

    // search + get
    const search = await call(client, 'search_documents', { q: 'wärmepumpe', type: 'OFFER' })
    expect(search.structuredContent!.items.map((d: { id: string }) => d.id)).toEqual([offer.id])
    const got = await call(client, 'get_document', { id: offer.id })
    expect(got.structuredContent!.document.id).toBe(offer.id)
    expect(got.structuredContent!.checks).toEqual([])
    // Clients that pass only the text to the model still get customer, positions with ids and amounts.
    const detail = textOf(got)
    expect(detail).toContain(`[customerId: ${customerId}]`)
    for (const item of got.structuredContent!.document.items as { id: string }[]) expect(detail).toContain(`[id: ${item.id}]`)
    expect(detail).toMatch(/Alternative A \(zählt nicht zur Summe\)/)
    expect(detail).toMatch(/netto .* brutto 27\.769,26/)

    // update: needs version; agents may only edit drafts, keep status DRAFT and never change numbers
    const updated = await call(client, 'update_document', { id: offer.id, version: 1, subject: 'Heizungstausch', status: 'DRAFT' })
    expect(updated.structuredContent!.document).toMatchObject({ subject: 'Heizungstausch', status: 'DRAFT', version: 2 })
    const stale = await call(client, 'update_document', { id: offer.id, version: 1, subject: 'x' })
    expect(stale.isError).toBe(true)
    expect(textOf(stale)).toMatch(/version_conflict.*inzwischen geändert/)
    for (const status of ['SENT', 'PAID']) {
      const denied = await call(client, 'update_document', { id: offer.id, version: 2, status })
      expect(denied.isError).toBe(true)
      expect(textOf(denied)).toContain('status')
    }
    // `number` is not part of the tool schema: it is ignored, the number stays.
    const numbered = await call(client, 'update_document', { id: offer.id, version: 2, number: '2027-005' })
    expect(numbered.structuredContent!.document).toMatchObject({ number: '2027-001', version: 3 })

    // duplicate
    const copy = await call(client, 'duplicate_document', { id: offer.id, date: '2027-03-20' })
    expect(copy.structuredContent!.document).toMatchObject({ status: 'DRAFT', type: 'OFFER', date: '2027-03-20' })
    expect(copy.structuredContent!.document.number).not.toBe('2027-001')

    // convert with alternative selection: invoice draft without number
    const converted = await call(client, 'convert_offer_to_invoice', { id: offer.id, selection: { p21: 'p21a', p31: null }, date: '2027-05-02' })
    expect(converted.isError).toBeFalsy()
    const { invoice, offer: invoicedOffer } = converted.structuredContent!
    expect(invoice).toMatchObject({ type: 'INVOICE', status: 'DRAFT', number: null, sourceDocumentId: offer.id, customerId })
    expect(invoicedOffer).toMatchObject({ status: 'INVOICED' })
    // > 10.000 € brutto to a business without UID → error in the result (and in the text for the agent)
    expect(converted.structuredContent!.checks.map((c: { code: string }) => c.code)).toEqual(['RECIPIENT_UID_MISSING'])
    expect(textOf(converted)).toContain('Prüfungen:\n- Fehler: Bei Rechnungen über 10.000 €')
    expect(invoice.items.every((i: { type: string; alternatives?: unknown[] }) => i.type === 'GROUP' || i.alternatives!.length === 0)).toBe(true)
    // the offer is invoiced now: agents can't change it any more, but can convert it again (another invoice)
    const locked = await call(client, 'update_document', { id: offer.id, version: invoicedOffer.version, subject: 'nein' })
    expect(locked.isError).toBe(true)
    expect(textOf(locked)).toContain('Verrechnet')
    const again = await call(client, 'convert_offer_to_invoice', { id: offer.id, date: '2027-06-01' })
    expect(again.isError).toBeFalsy()
    expect(again.structuredContent).not.toHaveProperty('invoicing')

    // checks + issue: the invoice gets its number when issued
    const checked = await call(client, 'check_document', { id: invoice.id })
    expect(checked.structuredContent).toEqual({
      checks: [expect.objectContaining({ code: 'RECIPIENT_UID_MISSING', severity: 'error' })],
      issuable: false,
    })
    expect(textOf(checked)).toContain('Ausstellen nicht möglich')
    const withUid = await call(client, 'update_document', { id: invoice.id, version: 1, customer: { ...invoice.customer, uid: 'ATU12345678' } })
    expect(withUid.structuredContent!.checks).toEqual([])
    // Agents may issue (number, frozen PDF) like people.
    const exported = await call(client, 'issue_document', { id: invoice.id, version: 2 })
    expect(exported.isError).toBeFalsy()
    expect(exported.structuredContent!.document).toMatchObject({ number: '2027-001', status: 'SENT', statusLabel: 'Wartet auf Zahlung', version: 4 })
    expect(exported.structuredContent!.file).toMatchObject({ kind: 'issued_pdf', filename: 'Rechnung_2027-001.pdf', documentId: invoice.id })
    const exportedPdf = exported.content.find((c) => c.type === 'resource')!.resource
    expect(Buffer.from(exportedPdf.blob, 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    expect(textOf(exported)).toContain('Ausgestellt: Rechnung 2027-001')
    // blocked: tool error with the failing checks; a missing service period is only a warning
    const emptyInvoice = await call(client, 'create_document', { type: 'INVOICE', customer: { name: 'Leer' } })
    expect(emptyInvoice.structuredContent!.document.number).toBeNull()
    const blocked = await call(client, 'issue_document', { id: emptyInvoice.structuredContent!.document.id })
    expect(blocked.isError).toBe(true)
    expect(textOf(blocked)).toMatch(/issue_blocked.*Ausstellen nicht möglich/)
    expect(textOf(blocked)).toContain('NO_POSITIONS')
    expect(textOf(blocked)).toContain('Warnung: Das Leistungsdatum')
    expect((await call(client, 'check_document', { id: emptyInvoice.structuredContent!.document.id })).structuredContent!.issuable).toBe(false)

    // issued: agents can't change it any more
    const afterIssue = await call(client, 'update_document', { id: invoice.id, version: 4, subject: 'nachträglich' })
    expect(afterIssue.isError).toBe(true)
    expect(textOf(afterIssue)).toMatch(/forbidden.*ausgestellt/)

    // pdf: the frozen PDF of the issue, or a preview of the current state (any document, never issues)
    const requestsBefore = pdfRequests.length
    const pdf = await call(client, 'get_issued_pdf', { id: invoice.id })
    expect(pdf.isError).toBeFalsy()
    expect(pdf.structuredContent).toMatchObject({ filename: 'Rechnung_2027-001.pdf', mimeType: 'application/pdf', sizeBytes: PDF_BYTES.length })
    expect(pdfRequests.length).toBe(requestsBefore) // not rendered again
    const preview = await call(client, 'preview_document_pdf', { id: invoice.id })
    expect(preview.structuredContent).toMatchObject({ filename: 'Rechnung_2027-001_Vorschau.pdf', downloadPath: `/api/documents/${invoice.id}/preview.pdf` })
    const notIssued = await call(client, 'get_issued_pdf', { id: emptyInvoice.structuredContent!.document.id })
    expect(notIssued.isError).toBe(true)
    expect(textOf(notIssued)).toContain('noch nicht ausgestellt')
    const draftPreview = await call(client, 'preview_document_pdf', { id: emptyInvoice.structuredContent!.document.id })
    expect(draftPreview.isError).toBeFalsy()
    const resource = pdf.content.find((c) => c.type === 'resource')!.resource
    expect(resource.mimeType).toBe('application/pdf')
    expect(Buffer.from(resource.blob, 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdfRequests.at(-2)).toMatchObject({ data: { type: 'INVOICE', documentId: '2027-001', customerId: 'K-0001' } })

    // settings
    expect((await call(client, 'get_company_settings')).structuredContent!.company).toEqual(company)
    const ranges = await call(client, 'get_number_ranges')
    expect(ranges.structuredContent).toEqual({
      OFFER: { pattern: '{YYYY}-{SEQ:3}', assignOn: 'create' },
      INVOICE: { pattern: '{YYYY}-{SEQ:3}', assignOn: 'issue' },
      CUSTOMER: { pattern: 'K-{SEQ:4}' },
    })
    expect(textOf(ranges)).toContain('Rechnungen: {YYYY}-{SEQ:3} (beim Ausstellen)')

    // pure totals preview (nothing stored)
    const before = (await call(client, 'search_documents', {})).structuredContent!.total
    const totals = await call(client, 'calculate_totals', {
      items: [{ type: 'POSITION', title: 'Montage', quantity: 2, unit: 'HOURS', unitPriceCents: 6500, discountPercent: 10 }],
      discountPercent: 5,
    })
    expect(totals.structuredContent!.totals).toEqual({ positionsSumCents: 11_700, discountCents: 585, netCents: 11_115, vatCents: 2_223, grossCents: 13_338 })
    expect((await call(client, 'search_documents', {})).structuredContent!.total).toBe(before)
    await client.close()
  })

  it('checks the agent rules on the locked row (document issued meanwhile)', async () => {
    const client = await connect({ authorization: `Bearer ${token}` })
    const created = await call(client, 'create_document', {
      type: 'INVOICE',
      date: '2027-08-01',
      customer: { name: 'Max', address: 'Weg 1\n4020 Linz' },
      servicePeriod: { kind: 'DATE', date: '2027-07-30' },
      items: [{ type: 'POSITION', title: 'Service', quantity: 1, unit: 'FLAT_RATE', unitPriceCents: 9000 }],
    })
    const doc = created.structuredContent!.document
    expect(doc).toMatchObject({ status: 'DRAFT', number: null })
    // A person issues it after the agent read it; the agent's update (even with the current version) is refused.
    const exported = await issueDocument(t.ctx, doc.id)
    const late = await call(client, 'update_document', { id: doc.id, version: exported.document.version, subject: 'x' })
    expect(late.isError).toBe(true)
    expect(textOf(late)).toContain('forbidden')
    await client.close()
  })

  it('maps service errors to German tool errors', async () => {
    const client = await connect({ authorization: `Bearer ${token}` })
    const missing = await call(client, 'get_document', { id: 'gibt-es-nicht' })
    expect(missing.isError).toBe(true)
    expect(textOf(missing)).toBe('Fehler (not_found): Beleg gibt-es-nicht nicht gefunden.')
    const badCustomer = await call(client, 'create_document', { type: 'INVOICE', customerId: 'missing' })
    expect(badCustomer.isError).toBe(true)
    expect(textOf(badCustomer)).toContain('validation_error')
    const duplicate = await call(client, 'create_customer', { name: 'Zweiter', customerNumber: 'K-0001' })
    expect(textOf(duplicate)).toContain('bereits vergeben')
    const auto = await call(client, 'create_customer', { name: 'Dritter' })
    expect(auto.structuredContent!.customer.customerNumber).toMatch(/^K-\d{4}$/)
    const missing2 = await call(client, 'check_document', { id: 'gibt-es-nicht' })
    expect(textOf(missing2)).toContain('not_found')
    const noPdf = await call(client, 'preview_document_pdf', { id: 'gibt-es-nicht' })
    expect(noPdf.isError).toBe(true)
    const nul = await call(client, 'create_customer', { name: 'a\u0000b' })
    expect(textOf(nul)).toMatch(/validation_error.*ungültige Zeichen/)
    await client.close()
  })

  it('searches catalogs and compares prices (read-only catalog tools)', async () => {
    const supplier = await createSupplier(t.ctx, { name: 'IMPEX' })
    const file = ['A;N;K-1;00;Kugelhahn 1/2 Zoll;;1;0;Stk;2490;R10;S18; ;', 'B;N;K-1;; ; ;0;0;0;4001234567890; ;70;0;0; ; ;'].join('\n')
    await startCatalogImport(t.ctx, { supplierId: supplier.id, fileName: 'k.001', data: new TextEncoder().encode(file) }, { wait: true })
    await setDiscountGroups(t.ctx, supplier.id, { groups: [{ discountGroup: 'R10', percent: 40 }] })
    const client = await connect({ authorization: `Bearer ${token}` })
    const found = await call(client, 'search_articles', { q: 'kugelhahn' })
    expect(textOf(found)).toContain('IMPEX K-1: Kugelhahn 1/2 Zoll – Liste 24,90')
    expect(textOf(found)).toContain('EK 14,94')
    const compared = await call(client, 'compare_prices', { supplierId: supplier.id, articleNo: 'K-1' })
    expect(compared.structuredContent!.cheapestIndex).toBe(0)
    expect(textOf(await call(client, 'list_suppliers'))).toContain('IMPEX: 1 Artikel, 1 Rabattgruppen')
    const position = await call(client, 'article_to_position', { supplierId: supplier.id, articleNo: 'K-1', quantity: 2, pricing: { mode: 'hiddenDiscount', percent: 10 } })
    expect(textOf(position).replace(/\u00a0/g, ' ')).toBe('2 × Kugelhahn 1/2 Zoll: 22,41 € · Marge 7,47 € je Einheit (33,3 %), 10 % unter Liste')
    await client.close()
  })
})
