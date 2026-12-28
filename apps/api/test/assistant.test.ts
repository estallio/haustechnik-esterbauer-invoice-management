// Assistant features: number gaps, customer overview, item search/reuse, grouping, discount, agent delete, files and
// sites – as services, REST and MCP tools.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import {
  createCustomer,
  createDocument,
  createSite,
  customerOverview,
  deleteDocument,
  findNumberGaps,
  issueDocument,
  searchItems,
  updateCompanySettings,
  updateDocument,
  uploadFile,
} from '../src/services/index.ts'
import type { DocumentCreateInput } from '../src/services/index.ts'
import { sampleOfferInput } from './fixtures.ts'
import { TEST_PASSWORD, api, createTestApp, json, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>
type ToolResult = { isError?: boolean; structuredContent?: Record<string, any>; content: { type: string; [k: string]: any }[] }

const invoice = (overrides: Partial<Extract<DocumentCreateInput, { type: 'INVOICE' }>> = {}): DocumentCreateInput => ({
  type: 'INVOICE',
  date: '2027-03-01',
  customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
  servicePeriod: { kind: 'DATE', date: '2027-02-27' },
  items: [{ type: 'POSITION', title: 'Montage', quantity: 2, unit: 'HOURS', unitPriceCents: 6500 }],
  ...overrides,
})

const flatItems = [
  { type: 'POSITION' as const, title: 'Heizkörper tauschen', text: 'inkl. Thermostatkopf', quantity: 3, unit: 'PIECES' as const, unitPriceCents: 32_000 },
  { type: 'POSITION' as const, title: 'Rohrleitung Kupfer 15 mm', quantity: 12, unit: 'METERS' as const, unitPriceCents: 1_850 },
  { type: 'POSITION' as const, title: 'Waschtisch montieren', quantity: 1, unit: 'PIECES' as const, unitPriceCents: 24_000 },
]

async function connect(t: T, token: string) {
  const client = new Client({ name: 'test', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3000/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: (url, init) => Promise.resolve(t.app.fetch(new Request(url, init))),
  })
  await client.connect(transport)
  return client
}
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as unknown as ToolResult
const textOf = (r: ToolResult) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n')

describe('number gaps', () => {
  let t: T
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
  })
  afterAll(() => t.close())

  it('reports skipped, issued-then-deleted and renumbered numbers per year', async () => {
    const issued: string[] = []
    for (let i = 0; i < 4; i++) issued.push((await issueDocument(t.ctx, (await createDocument(t.ctx, invoice())).document.id)).document.id) // 2027-001…004
    await createDocument(t.ctx, invoice({ number: '2027-007' })) // reserved draft → 005, 006 skipped
    await deleteDocument(t.ctx, issued[1]!, { confirm: true, reason: 'Doppelt erfasst' }) // 2027-002
    const renumbered = await updateDocument(t.ctx, issued[2]!, { version: 3, number: '2027-010', confirm: true }) // 003 → 010
    expect(renumbered.document.number).toBe('2027-010')
    await issueDocument(t.ctx, (await createDocument(t.ctx, invoice({ date: '2028-01-05' }))).document.id) // 2028-001
    await createDocument(t.ctx, invoice({ number: 'Sonder-1' }))
    await createDocument(t.ctx, { type: 'OFFER', date: '2027-01-01' }) // other range

    const gaps = await findNumberGaps(t.ctx)
    expect(gaps).toMatchObject({ type: 'INVOICE', pattern: '{YYYY}-{SEQ:3}', unmatched: ['Sonder-1'] })
    expect(gaps.years).toEqual([
      { year: 2028, lastNumber: '2028-001', inUse: 1, missing: [], missingCount: 0, missingTruncated: false, deleted: [], retired: [] },
      {
        year: 2027,
        lastNumber: '2027-010',
        inUse: 4,
        missing: ['2027-005', '2027-006', '2027-008', '2027-009'],
        missingCount: 4,
        missingTruncated: false,
        deleted: [{ number: '2027-002', deletedAt: expect.any(String), reason: 'Doppelt erfasst', documentId: issued[1] }],
        retired: [{ number: '2027-003', documentId: issued[2], currentNumber: '2027-010' }],
      },
    ])
    expect((await findNumberGaps(t.ctx, { year: 2028 })).years.map((year) => year.year)).toEqual([2028])
    expect((await findNumberGaps(t.ctx, { type: 'OFFER' })).years).toEqual([
      { year: 2027, lastNumber: '2027-001', inUse: 1, missing: [], missingCount: 0, missingTruncated: false, deleted: [], retired: [] },
    ])

    // REST
    const res = await api(t.app, await signIn(t))('GET', '/api/number-gaps?type=INVOICE&year=2027')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { years: { missing: string[] }[] }).years[0]?.missing).toHaveLength(4)
  })

  it('survives mistyped numbers: long gap lists are truncated, absurdly long numbers are ignored', async () => {
    const t2 = await createTestApp()
    try {
      await updateCompanySettings(t2.ctx, company)
      await createDocument(t2.ctx, invoice({ number: '2027-1234567890123456789012' }))
      expect((await issueDocument(t2.ctx, (await createDocument(t2.ctx, invoice())).document.id)).document.number).toBe('2027-001')
      await createDocument(t2.ctx, invoice({ number: '2027-5000000' }))
      const gaps = await findNumberGaps(t2.ctx)
      expect(gaps.unmatched).toEqual(['2027-1234567890123456789012'])
      expect(gaps.years).toMatchObject([
        { year: 2027, lastNumber: '2027-5000000', inUse: 2, missingCount: 4_999_998, missingTruncated: true },
      ])
      expect(gaps.years[0]!.missing).toHaveLength(500)
      expect(gaps.years[0]!.missing[0]).toBe('2027-002')

      // The MCP tool says so.
      await signIn(t2)
      const session = await t2.app.request('/api/auth/sign-in/email', json({ email: 'test@example.com', password: TEST_PASSWORD }))
      const client = await connect(t2, session.headers.get('set-auth-token')!)
      const result = (await client.callTool({ name: 'find_number_gaps', arguments: {} })) as { content: { text: string }[] }
      expect(result.content[0]!.text).toMatch(/fehlend: 2027-002 bis 2027-501 … \(Liste gekürzt: insgesamt 4.999.998 fehlend/)
      await client.close()
    } finally {
      await t2.close()
    }
  })
})

describe('customer overview and item search', () => {
  let t: T
  let customerId: string
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
    const customer = await createCustomer(t.ctx, { name: 'Familie Berger', address: 'Lindenweg 12\n4060 Leonding' })
    customerId = customer.id
    await createSite(t.ctx, customerId, { name: 'Ferienhaus' })
    await createDocument(t.ctx, { ...sampleOfferInput(), customer: undefined, customerId, status: 'SENT', headerText: 'Gerne bieten wir Ihnen die Wärmepumpe an.' })
    const open = await createDocument(t.ctx, invoice({ customer: undefined, customerId, items: flatItems }))
    await issueDocument(t.ctx, open.document.id)
    const paid = await createDocument(t.ctx, invoice({ customer: undefined, customerId, date: '2027-02-01' }))
    const issuedPaid = await issueDocument(t.ctx, paid.document.id)
    await updateDocument(t.ctx, paid.document.id, { version: issuedPaid.document.version, status: 'PAID' })
    await createDocument(t.ctx, invoice({ customer: undefined, customerId, subject: 'Entwurf' }))
    await uploadFile(t.ctx, { customerId }, { filename: 'Plan.pdf', data: new TextEncoder().encode('%PDF-1.7') })
    await createDocument(t.ctx, invoice({ customer: { name: 'Andere Kundin' }, items: [{ type: 'POSITION', title: 'Heizkörper entlüften', quantity: 1, unit: 'FLAT_RATE', unitPriceCents: 4_900 }] }))
  })
  afterAll(() => t.close())

  it('summarises documents, open invoices, sums, sites and activity of a customer', async () => {
    const overview = await customerOverview(t.ctx, customerId)
    expect(overview.customer.name).toBe('Familie Berger')
    expect(overview.sites.map((site) => site.name)).toEqual(['Ferienhaus'])
    expect(overview.offers).toEqual({ count: 1, byStatus: { SENT: 1 }, openGrossCents: 2_776_926 })
    const openGross = Math.round((3 * 32_000 + 12 * 1_850 + 24_000) * 1.2)
    expect(overview.invoices).toEqual({
      count: 3,
      byStatus: { SENT: 1, PAID: 1, DRAFT: 1 },
      invoicedGrossCents: openGross + 15_600,
      paidGrossCents: 15_600,
      openGrossCents: openGross,
    })
    expect(overview.openInvoices.map((doc) => doc.number)).toEqual(['2027-001'])
    expect(overview.recentDocuments).toHaveLength(4)
    expect(overview.fileCount).toBe(1)
    expect(overview.lastActivityAt).toBe(overview.recentDocuments[0]!.updatedAt)
    const res = await api(t.app, await signIn(t))('GET', `/api/customers/${customerId}/overview`)
    expect(res.status).toBe(200)
    expect((await api(t.app, await signIn(t))('GET', '/api/customers/nope/overview')).status).toBe(404)
  })

  it('finds positions, alternatives and texts across documents with prices and source', async () => {
    const hits = await searchItems(t.ctx, { q: 'heizkörper' })
    expect(hits.items.map((hit) => [hit.kind, hit.title, hit.customerName])).toEqual(
      expect.arrayContaining([
        ['POSITION', 'Heizkörper tauschen', 'Familie Berger'],
        ['POSITION', 'Heizkörper entlüften', 'Andere Kundin'],
      ]),
    )
    const tauschen = hits.items.find((hit) => hit.title === 'Heizkörper tauschen')!
    expect(tauschen).toMatchObject({ quantity: 3, unit: 'PIECES', unitPriceCents: 32_000, snippet: 'inkl. Thermostatkopf', documentNumber: '2027-001', positionId: null })
    // all words, also in the text; customer filter
    const both = (await searchItems(t.ctx, { q: 'heizkörper thermostat' })).items.map((hit) => hit.title)
    expect(both).toContain('Heizkörper tauschen')
    expect(both).not.toContain('Heizkörper entlüften')
    const ofCustomer = (await searchItems(t.ctx, { q: 'heizkörper', customerId })).items
    expect(ofCustomer.map((hit) => hit.customerName)).not.toContain('Andere Kundin')
    expect(ofCustomer.map((hit) => hit.title)).toContain('Heizkörper tauschen')
    // alternatives (from sample-v2) carry their parent position
    const alternatives = await searchItems(t.ctx, { q: 'wärmepumpe', kinds: ['ALTERNATIVE'] })
    expect(alternatives.items.length).toBeGreaterThan(0)
    expect(alternatives.items.every((hit) => hit.kind === 'ALTERNATIVE' && hit.positionId !== null)).toBe(true)
    // intro texts
    expect((await searchItems(t.ctx, { q: 'gerne bieten wärmepumpe', kinds: ['HEADER_TEXT'] })).items).toEqual([
      expect.objectContaining({ kind: 'HEADER_TEXT', itemId: null, snippet: 'Gerne bieten wir Ihnen die Wärmepumpe an.' }),
    ])
    // limit
    const limited = await searchItems(t.ctx, { q: 'heizkörper', limit: 1 })
    expect(limited).toMatchObject({ truncated: true })
    expect(limited.items).toHaveLength(1)
    // REST
    const res = await api(t.app, await signIn(t))('GET', `/api/items/search?q=${encodeURIComponent('kupfer')}&kinds=POSITION`)
    expect(((await res.json()) as { items: { title: string }[] }).items.map((hit) => hit.title)).toEqual(['Rohrleitung Kupfer 15 mm'])
  })
})

describe('assistant MCP tools (agent)', () => {
  let t: T
  let client: Client
  beforeAll(async () => {
    t = await createTestApp()
    await updateCompanySettings(t.ctx, company)
    await signIn(t, 'agent@example.com')
    const res = await t.app.request('/api/auth/sign-in/email', json({ email: 'agent@example.com', password: TEST_PASSWORD }))
    client = await connect(t, res.headers.get('set-auth-token') ?? '')
  })
  afterAll(async () => {
    await client.close()
    await t.close()
  })

  it('groups a flat draft, sets the discount, copies items and texts from another document', async () => {
    const created = await call(client, 'create_document', { type: 'OFFER', date: '2027-03-01', customer: { name: 'Max', address: 'Linz' }, items: flatItems })
    const doc = created.structuredContent!.document
    const [heizung, rohr, bad] = doc.items.map((item: { id: string }) => item.id)

    const grouped = await call(client, 'convert_items_to_groups', {
      id: doc.id,
      version: 1,
      groups: [{ title: 'Bad', positionIds: [bad] }, { title: 'Heizung', positionIds: [heizung, rohr] }],
    })
    expect(grouped.isError).toBeFalsy()
    expect(grouped.structuredContent!.document.items.map((item: { type: string; title: string }) => (item.type === 'GROUP' ? `[${item.title}]` : item.title))).toEqual([
      '[Heizung]',
      'Heizkörper tauschen',
      'Rohrleitung Kupfer 15 mm',
      '[Bad]',
      'Waschtisch montieren',
    ])
    expect(textOf(grouped)).toContain('„Heizung“, „Bad“')
    const again = await call(client, 'convert_items_to_groups', { id: doc.id, version: 2 })
    expect(again.isError).toBe(true)
    expect(textOf(again)).toContain('bereits Gruppen')

    const discounted = await call(client, 'set_document_discount', { id: doc.id, version: 2, discountPercent: 5 })
    expect(discounted.structuredContent!.document).toMatchObject({ discountPercent: 5, version: 3 })
    expect(discounted.structuredContent!.document.totals.discountCents).toBe(Math.round((96_000 + 22_200 + 24_000) * 0.05))
    expect(textOf(discounted)).toContain('Belegrabatt 5 %')

    // copy a group (with alternatives) and the intro text of sample-v2 into an invoice draft: no alternatives by default
    const source = await createDocument(t.ctx, sampleOfferInput())
    const sourceGroup = source.document.items.find((item) => item.type === 'GROUP')!
    const target = await call(client, 'create_document', { type: 'INVOICE', customer: { name: 'Max', address: 'Linz' } })
    const targetDoc = target.structuredContent!.document
    const copied = await call(client, 'copy_items', {
      id: targetDoc.id,
      version: 1,
      sourceId: source.document.id,
      itemIds: [sourceGroup.id],
      copyTexts: { headerText: true },
    })
    expect(copied.isError).toBeFalsy()
    const items = copied.structuredContent!.document.items as { id: string; type: string; title: string; alternatives?: unknown[] }[]
    expect(items[0]).toMatchObject({ type: 'GROUP', title: sourceGroup.title })
    expect(items[0]!.id).not.toBe(sourceGroup.id)
    expect(items.every((item) => item.type === 'GROUP' || item.alternatives!.length === 0)).toBe(true)
    expect(copied.structuredContent!.document.headerText).toBe(source.document.headerText)
    // into an offer, at a position, alternatives included
    const intoOffer = await call(client, 'copy_items', { id: doc.id, version: 3, sourceId: source.document.id, itemIds: ['p21'], insertAt: 0 })
    const first = intoOffer.structuredContent!.document.items[0]
    expect(first).toMatchObject({ type: 'POSITION', title: source.document.items.find((item) => item.id === 'p21')!.title })
    expect(first.alternatives.length).toBeGreaterThan(0)
    const unknown = await call(client, 'copy_items', { id: doc.id, version: 4, sourceId: source.document.id, itemIds: ['nope'] })
    expect(textOf(unknown)).toContain('Element nope')

    // agents: only drafts that were never issued
    const issued = await issueDocument(t.ctx, (await createDocument(t.ctx, invoice({ items: flatItems }))).document.id)
    const denied = await call(client, 'set_document_discount', { id: issued.document.id, version: issued.document.version, discountPercent: 10 })
    expect(denied.isError).toBe(true)
    expect(textOf(denied)).toMatch(/forbidden.*ausgestellt/)
    const deniedCopy = await call(client, 'copy_items', { id: issued.document.id, version: issued.document.version, sourceId: doc.id })
    expect(deniedCopy.isError).toBe(true)

    // search_items + find_number_gaps as tools
    const found = await call(client, 'search_items', { q: 'kupfer' })
    expect(found.structuredContent!.items.length).toBeGreaterThan(0)
    expect(textOf(found)).toMatch(/Position „Rohrleitung Kupfer 15 mm“ · 12 Meter à 18,50\s€ \(Rechnung 2027-001 vom 01\.03\.2027, Max Muster\)/)
    const gaps = await call(client, 'find_number_gaps', {})
    expect(gaps.isError).toBeFalsy()
    expect(textOf(gaps)).toContain('Rechnungsnummern ({YYYY}-{SEQ:3})')
  })

  it('deletes only drafts that were never issued', async () => {
    const draft = (await call(client, 'create_document', { type: 'OFFER', date: '2027-09-01' })).structuredContent!.document
    const deleted = await call(client, 'delete_document', { id: draft.id, version: 1 })
    expect(deleted.isError).toBeFalsy()
    expect(textOf(deleted)).toContain('Gelöscht: Angebot')
    expect(deleted.structuredContent!.checks).toEqual([expect.objectContaining({ code: 'NUMBER_FREED' })])
    expect((await call(client, 'get_document', { id: draft.id })).isError).toBe(true)

    const issued = await issueDocument(t.ctx, (await createDocument(t.ctx, invoice())).document.id)
    const deniedIssued = await call(client, 'delete_document', { id: issued.document.id })
    expect(deniedIssued.isError).toBe(true)
    expect(textOf(deniedIssued)).toMatch(/forbidden.*nie ausgestellte Entwürfe löschen/)
    const sent = await createDocument(t.ctx, invoice({ status: 'SENT' })) // marked sent by a person, not issued
    expect((await call(client, 'delete_document', { id: sent.document.id })).isError).toBe(true)
  })

  it('manages sites, overview and files', async () => {
    const customer = (await call(client, 'create_customer', { name: 'Bau GmbH', isBusiness: true })).structuredContent!.customer
    const site = await call(client, 'create_customer_site', { customerId: customer.id, name: 'Baustelle Linz', address: 'Hafenstraße 1\n4020 Linz' })
    expect(site.structuredContent!.site).toMatchObject({ name: 'Baustelle Linz', customerId: customer.id })
    const siteId = site.structuredContent!.site.id
    const changed = await call(client, 'update_customer_site', { customerId: customer.id, siteId, notes: 'Zufahrt über Tor 3' })
    expect(changed.structuredContent!.site.notes).toBe('Zufahrt über Tor 3')
    expect(textOf(await call(client, 'list_customer_sites', { customerId: customer.id }))).toContain('Baustelle Linz · Hafenstraße 1, 4020 Linz')
    const doc = (await call(client, 'create_document', { type: 'OFFER', siteId })).structuredContent!.document
    expect(doc).toMatchObject({ customerId: customer.id, site: { name: 'Baustelle Linz' } })

    // files: attach (Base64 / data URL), list, get
    const attached = await call(client, 'attach_file', { documentId: doc.id, filename: 'Notiz.txt', base64: Buffer.from('Zufahrt Tor 3').toString('base64') })
    expect(attached.isError).toBeFalsy()
    expect(attached.structuredContent!.file).toMatchObject({ filename: 'Notiz.txt', contentType: 'text/plain', sizeBytes: 13 })
    const viaDataUrl = await call(client, 'attach_file', { customerId: customer.id, filename: 'Plan', base64: `data:application/pdf;base64,${Buffer.from('%PDF-1.7').toString('base64')}` })
    expect(viaDataUrl.structuredContent!.file).toMatchObject({ contentType: 'application/pdf', customerId: customer.id })
    // > 1 MB through MCP (above the JSON limit of the REST routes)
    const large = await call(client, 'attach_file', { documentId: doc.id, filename: 'Foto.jpg', base64: Buffer.alloc(1_200_000, 7).toString('base64') })
    expect(large.isError).toBeFalsy()
    for (const [args, message] of [
      [{ documentId: doc.id, customerId: customer.id, filename: 'a.txt', base64: 'YQ==' }, 'genau eines'],
      [{ filename: 'a.txt', base64: 'YQ==' }, 'genau eines'],
      [{ documentId: doc.id, filename: 'a.txt', base64: '***' }, 'kein gültiges Base64'],
      [{ documentId: doc.id, filename: 'a.exe', base64: 'YQ==' }, 'Dateityp nicht erlaubt'],
      [{ documentId: doc.id, filename: 'gross.pdf', base64: Buffer.alloc(5 * 1024 * 1024 + 10).toString('base64') }, 'payload_too_large'],
    ] as const) {
      const res = await call(client, 'attach_file', args)
      expect(res.isError, message).toBe(true)
      expect(textOf(res)).toContain(message)
    }
    const listed = await call(client, 'list_files', { documentId: doc.id })
    expect(listed.structuredContent!.items.map((file: { filename: string }) => file.filename)).toEqual(['Foto.jpg', 'Notiz.txt'])
    const got = await call(client, 'get_file', { fileId: attached.structuredContent!.file.id })
    const resource = got.content.find((c) => c.type === 'resource')!.resource
    expect(Buffer.from(resource.blob, 'base64').toString()).toBe('Zufahrt Tor 3')
    expect(resource.mimeType).toBe('text/plain')
    expect((await call(client, 'get_file', { fileId: attached.structuredContent!.file.id, metadataOnly: true })).content).toHaveLength(1)

    const overview = await call(client, 'customer_overview', { customerId: customer.id })
    expect(overview.structuredContent).toMatchObject({ fileCount: 1, offers: { count: 1 } })
    expect(textOf(overview)).toContain('Standorte:\n- Baustelle Linz')
  })
})
