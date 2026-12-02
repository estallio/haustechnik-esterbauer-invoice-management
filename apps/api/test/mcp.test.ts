import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { updateCompanySettings } from '../src/services/index.ts'
import { sampleOfferInput } from './fixtures.ts'
import { cookieHeader, createTestApp, json, TEST_ORIGIN } from './helpers.ts'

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
  const creds = { email: 'agent@example.com', password: 'correct-horse-battery', name: 'Agent' }
  await t.app.request('/api/auth/sign-up/email', json(creds))
  const res = await t.app.request('/api/auth/sign-in/email', json({ email: creds.email, password: creds.password }))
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
        'calculate_totals',
        'convert_offer_to_invoice',
        'create_customer',
        'create_document',
        'duplicate_document',
        'get_company_settings',
        'get_customer',
        'get_document',
        'get_document_pdf',
        'get_number_ranges',
        'search_customers',
        'search_documents',
        'update_document',
      ].sort(),
    )
    for (const tool of tools) {
      expect(tool.description?.length).toBeGreaterThan(20)
      expect(tool.inputSchema.type).toBe('object')
      expect(tool.outputSchema?.type).toBe('object')
    }
    const create = tools.find((tool) => tool.name === 'create_document')!
    expect(Object.keys(create.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['type', 'items', 'customer', 'customerId']))
    expect(create.inputSchema.properties).not.toHaveProperty('status')
    expect(create.inputSchema.properties).not.toHaveProperty('number')
    const update = tools.find((tool) => tool.name === 'update_document')!
    expect(update.inputSchema.required).toEqual(expect.arrayContaining(['id', 'version']))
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

    // create offer (draft, automatic number, customer snapshot with customerNumber)
    const { type: _t, ...offerFields } = sampleOfferInput()
    const created = await call(client, 'create_document', { type: 'OFFER', ...offerFields, customer: undefined, customerId, date: '2027-03-12' })
    expect(created.isError).toBeFalsy()
    const offer = created.structuredContent!.document
    expect(offer).toMatchObject({ type: 'OFFER', status: 'DRAFT', number: '2027-001', customerId, version: 1 })
    expect(offer.customer).toMatchObject({ name: 'Bau GmbH', customerNumber: 'K-0001', isBusiness: true })
    expect(offer.totals.grossCents).toBe(2_776_926)
    expect(textOf(created)).toContain('2027-001')
    expect(created.structuredContent!.warnings).toEqual([])

    // search + get
    const search = await call(client, 'search_documents', { q: 'wärmepumpe', type: 'OFFER' })
    expect(search.structuredContent!.items.map((d: { id: string }) => d.id)).toEqual([offer.id])
    const got = await call(client, 'get_document', { id: offer.id })
    expect(got.structuredContent!.document.id).toBe(offer.id)

    // update: needs version, status limited to DRAFT/SENT
    const updated = await call(client, 'update_document', { id: offer.id, version: 1, subject: 'Heizungstausch', status: 'SENT' })
    expect(updated.structuredContent!.document).toMatchObject({ subject: 'Heizungstausch', status: 'SENT', version: 2 })
    const stale = await call(client, 'update_document', { id: offer.id, version: 1, subject: 'x' })
    expect(stale.isError).toBe(true)
    expect(textOf(stale)).toMatch(/version_conflict.*inzwischen geändert/)
    const paid = await call(client, 'update_document', { id: offer.id, version: 2, status: 'PAID' })
    expect(paid.isError).toBe(true)
    expect(textOf(paid)).toContain('status')
    const numbered = await call(client, 'update_document', { id: offer.id, version: 2, number: '2027-005' })
    expect(numbered.structuredContent!.warnings.map((w: { code: string }) => w.code)).toContain('GAP')

    // duplicate
    const copy = await call(client, 'duplicate_document', { id: offer.id, date: '2027-03-20' })
    expect(copy.structuredContent!.document).toMatchObject({ status: 'DRAFT', type: 'OFFER', date: '2027-03-20' })
    expect(copy.structuredContent!.document.number).not.toBe('2027-005')

    // convert with alternative selection
    const converted = await call(client, 'convert_offer_to_invoice', { id: offer.id, selection: { p21: 'p21a', p31: null }, date: '2027-05-02' })
    expect(converted.isError).toBeFalsy()
    const { invoice, offer: invoicedOffer } = converted.structuredContent!
    expect(invoice).toMatchObject({ type: 'INVOICE', status: 'DRAFT', number: '2027-001', sourceDocumentId: offer.id, customerId })
    expect(invoicedOffer).toMatchObject({ status: 'INVOICED' })
    // > 10.000 € brutto to a business without UID → warning in the result (and in the text for the agent)
    expect(converted.structuredContent!.warnings.map((w: { code: string }) => w.code)).toEqual(['RECIPIENT_UID_MISSING'])
    expect(textOf(converted)).toContain('Hinweise')
    expect(invoice.items.every((i: { type: string; alternatives?: unknown[] }) => i.type === 'GROUP' || i.alternatives!.length === 0)).toBe(true)
    // the offer is invoiced now: agents can neither change it nor convert it again
    const locked = await call(client, 'update_document', { id: offer.id, version: invoicedOffer.version, subject: 'nein' })
    expect(locked.isError).toBe(true)
    expect(textOf(locked)).toContain('Verrechnet')
    expect(textOf(await call(client, 'convert_offer_to_invoice', { id: offer.id }))).toContain('bereits verrechnet')

    // pdf: embedded resource, rendered by the (mocked) pdf service
    const pdf = await call(client, 'get_document_pdf', { id: invoice.id })
    expect(pdf.isError).toBeFalsy()
    expect(pdf.structuredContent).toMatchObject({ filename: 'Rechnung_2027-001.pdf', mimeType: 'application/pdf', sizeBytes: PDF_BYTES.length })
    const resource = pdf.content.find((c) => c.type === 'resource')!.resource
    expect(resource.mimeType).toBe('application/pdf')
    expect(Buffer.from(resource.blob, 'base64').subarray(0, 5).toString()).toBe('%PDF-')
    expect(pdfRequests.at(-1)).toMatchObject({ data: { type: 'INVOICE', documentId: '2027-001', customerId: 'K-0001' } })

    // settings
    expect((await call(client, 'get_company_settings')).structuredContent!.company).toEqual(company)
    expect((await call(client, 'get_number_ranges')).structuredContent).toEqual({
      OFFER: { pattern: '{YYYY}-{SEQ:3}' },
      INVOICE: { pattern: '{YYYY}-{SEQ:3}' },
    })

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
    const noPdf = await call(client, 'get_document_pdf', { id: 'gibt-es-nicht' })
    expect(noPdf.isError).toBe(true)
    await client.close()
  })
})
