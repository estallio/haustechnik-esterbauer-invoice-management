// Customer sites (Standorte): CRUD and the site of a document (link + snapshot).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  ServiceError,
  convertOffer,
  createCustomer,
  createDocument,
  createSite,
  deleteCustomer,
  deleteSite,
  duplicateDocument,
  getDocument,
  listDocuments,
  updateDocument,
  updateSite,
} from '../src/services/index.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

async function serviceError(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ServiceError)
  return error as ServiceError
}

describe('customer sites', () => {
  let t: T
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp()
    call = api(t.app, await signIn(t))
  })
  afterAll(() => t.close())

  it('creates, lists, updates and deletes sites via REST', async () => {
    const customer = await createCustomer(t.ctx, { name: 'Familie Berger' })
    const created = await call('POST', `/api/customers/${customer.id}/sites`, { name: 'Ferienhaus', address: 'Seeweg 3\n4880 St. Georgen', notes: 'Schlüssel beim Nachbarn' })
    expect(created.status).toBe(201)
    const site = (await created.json()) as { id: string }
    expect(site).toMatchObject({ customerId: customer.id, name: 'Ferienhaus', address: 'Seeweg 3\n4880 St. Georgen', notes: 'Schlüssel beim Nachbarn' })
    await call('POST', `/api/customers/${customer.id}/sites`, { name: 'Bad', address: 'Lindenweg 12' })
    const list = (await (await call('GET', `/api/customers/${customer.id}/sites`)).json()) as { items: { name: string }[] }
    expect(list.items.map((item) => item.name)).toEqual(['Bad', 'Ferienhaus'])

    const updated = await call('PATCH', `/api/customers/${customer.id}/sites/${site.id}`, { name: 'Ferienhaus Attersee' })
    expect(await updated.json()).toMatchObject({ name: 'Ferienhaus Attersee', notes: 'Schlüssel beim Nachbarn' })
    expect((await call('POST', `/api/customers/${customer.id}/sites`, { name: ' ' })).status).toBe(422)
    expect((await call('GET', '/api/customers/nope/sites')).status).toBe(404)
    const other = await createCustomer(t.ctx, { name: 'Andere' })
    expect((await call('PATCH', `/api/customers/${other.id}/sites/${site.id}`, { name: 'x' })).status).toBe(404)

    expect((await call('DELETE', `/api/customers/${customer.id}/sites/${site.id}`)).status).toBe(200)
    expect(((await (await call('GET', `/api/customers/${customer.id}/sites`)).json()) as { items: unknown[] }).items).toHaveLength(1)
  })

  it('snapshots the site into documents; site implies the customer; deleting keeps the snapshot', async () => {
    const customer = await createCustomer(t.ctx, { name: 'Bau GmbH', address: 'Industriestraße 5\n4030 Linz', isBusiness: true })
    const site = await createSite(t.ctx, customer.id, { name: 'Baustelle Leonding', address: 'Bahnweg 2\n4060 Leonding' })
    const { document } = await createDocument(t.ctx, { type: 'OFFER', siteId: site.id })
    expect(document).toMatchObject({
      customerId: customer.id,
      customer: { name: 'Bau GmbH' },
      siteId: site.id,
      site: { name: 'Baustelle Leonding', address: 'Bahnweg 2\n4060 Leonding' },
    })
    expect((await listDocuments(t.ctx, { customerId: customer.id })).items[0]).toMatchObject({ siteId: site.id, site: { name: 'Baustelle Leonding' } })

    // Changing the site record doesn't change documents (snapshot).
    await updateSite(t.ctx, customer.id, site.id, { name: 'Baustelle Leonding Nord' })
    expect((await getDocument(t.ctx, document.id)).site?.name).toBe('Baustelle Leonding')

    // Copies and invoices keep the site.
    expect((await duplicateDocument(t.ctx, document.id)).document).toMatchObject({ siteId: site.id, site: { name: 'Baustelle Leonding' } })
    expect((await convertOffer(t.ctx, document.id)).invoice).toMatchObject({ siteId: site.id, site: { name: 'Baustelle Leonding' } })

    // Deleting the site keeps the snapshot, clears the link.
    await deleteSite(t.ctx, customer.id, site.id)
    expect(await getDocument(t.ctx, document.id)).toMatchObject({ siteId: null, site: { name: 'Baustelle Leonding' } })
    // Deleting the customer deletes its sites.
    const second = await createSite(t.ctx, customer.id, { name: 'Halle' })
    await deleteCustomer(t.ctx, customer.id)
    expect((await serviceError(createDocument(t.ctx, { type: 'OFFER', siteId: second.id }))).code).toBe('validation_error')
  })

  it('validates the site against the customer; changing the customer drops a foreign site', async () => {
    const a = await createCustomer(t.ctx, { name: 'A' })
    const b = await createCustomer(t.ctx, { name: 'B' })
    const siteA = await createSite(t.ctx, a.id, { name: 'Haus A' })
    const siteB = await createSite(t.ctx, b.id, { name: 'Haus B' })
    const mismatch = await serviceError(createDocument(t.ctx, { type: 'OFFER', customerId: a.id, siteId: siteB.id }))
    expect(mismatch).toMatchObject({ code: 'validation_error', message: expect.stringContaining('anderen Kunden') })

    const { document } = await createDocument(t.ctx, { type: 'OFFER', siteId: siteA.id })
    // Free-text site, then a linked one, then none.
    const free = await updateDocument(t.ctx, document.id, { version: 1, site: { name: 'Gartenhaus', address: '' } })
    expect(free.document).toMatchObject({ siteId: siteA.id, site: { name: 'Gartenhaus' } })
    const removed = await updateDocument(t.ctx, document.id, { version: 2, siteId: null })
    expect(removed.document).toMatchObject({ siteId: null, site: null })
    const linked = await updateDocument(t.ctx, document.id, { version: 3, siteId: siteA.id })
    expect(linked.document).toMatchObject({ siteId: siteA.id, site: { name: 'Haus A' } })
    // Other customer without new site: the site of A is dropped.
    const moved = await updateDocument(t.ctx, document.id, { version: 4, customerId: b.id })
    expect(moved.document).toMatchObject({ customerId: b.id, customer: { name: 'B' }, siteId: null, site: null })
    // Other customer with its site.
    const both = await updateDocument(t.ctx, document.id, { version: 5, customerId: a.id, siteId: siteA.id })
    expect(both.document).toMatchObject({ customerId: a.id, siteId: siteA.id })
    // Unrelated edits keep the site.
    expect((await updateDocument(t.ctx, document.id, { version: 6, subject: 'x' })).document.siteId).toBe(siteA.id)
    // Other customer with a free-text site: the text stays, the link to the site of A doesn't.
    const freeText = await updateDocument(t.ctx, document.id, { version: 7, customerId: b.id, site: { name: 'Gartenhaus', address: '' } })
    expect(freeText.document).toMatchObject({ customerId: b.id, siteId: null, site: { name: 'Gartenhaus' } })
  })
})
