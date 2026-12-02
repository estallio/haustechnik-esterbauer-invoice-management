// Files of documents and customers: storage abstraction, REST upload/list/download/rename/delete, limits, issued PDFs.
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { files } from '../src/db/schema/index.ts'
import {
  LocalFileStorage,
  ServiceError,
  cleanFilename,
  createCustomer,
  createDocument,
  deleteCustomer,
  deleteFile,
  issueDocument,
  renameFile,
  resolveContentType,
  updateCompanySettings,
  uploadFile,
} from '../src/services/index.ts'
import { TEST_ORIGIN, api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

async function serviceError(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ServiceError)
  return error as ServiceError
}

const invoice = {
  type: 'INVOICE' as const,
  date: '2027-03-01',
  customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
  servicePeriod: { kind: 'DATE' as const, date: '2027-02-27' },
  items: [{ type: 'POSITION' as const, title: 'Montage', quantity: 2, unit: 'HOURS' as const, unitPriceCents: 6500 }],
}

/** multipart/form-data upload with the session cookie. */
function upload(t: T, cookie: string, path: string, file: File, extra: Record<string, string> = {}) {
  const form = new FormData()
  form.set('file', file)
  for (const [key, value] of Object.entries(extra)) form.set(key, value)
  return t.app.request(path, { method: 'POST', headers: { cookie, origin: TEST_ORIGIN }, body: form })
}

describe('LocalFileStorage', () => {
  it('writes atomically, reads, deletes idempotently and rejects keys outside its root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hte-files-'))
    try {
      const storage = new LocalFileStorage(root)
      await storage.put('2027/03/abc', new Uint8Array([1, 2, 3]))
      expect([...(await storage.get('2027/03/abc'))]).toEqual([1, 2, 3])
      expect(await readdir(join(root, '2027/03'))).toEqual(['abc']) // no temp files left
      await storage.delete('2027/03/abc')
      await storage.delete('2027/03/abc')
      expect((await serviceError(storage.get('2027/03/abc'))).code).toBe('not_found')
      await expect(storage.put('../escape', new Uint8Array([1]))).rejects.toThrow('Invalid storage key')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('file names and types', () => {
  it('cleans names and resolves allowed content types', () => {
    expect(cleanFilename('C:\\fakepath\\Aufmaß "Bad".pdf')).toBe('Aufmaß Bad.pdf')
    expect(cleanFilename('../../etc/passwd')).toBe('passwd')
    expect(() => cleanFilename('  ')).toThrow()
    expect(resolveContentType('a.pdf', 'application/pdf; charset=binary')).toBe('application/pdf')
    expect(resolveContentType('Foto.JPG', 'application/octet-stream')).toBe('image/jpeg')
    expect(resolveContentType('liste.xlsx', '')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(() => resolveContentType('x.html', 'text/html')).toThrow('Dateityp nicht erlaubt')
    expect(() => resolveContentType('x.exe', undefined)).toThrow('Dateityp nicht erlaubt')
    expect(() => resolveContentType('bild.svg', 'image/svg+xml')).toThrow('Dateityp nicht erlaubt')
  })
})

describe('request body limits for files', () => {
  it('accepts uploads above the 1 MB JSON limit up to the file limit', async () => {
    const t = await createTestApp()
    try {
      const cookie = await signIn(t)
      const { document } = await createDocument(t.ctx, invoice)
      const res = await upload(t, cookie, `/api/documents/${document.id}/files`, new File([new Uint8Array(1_500_000)], 'plan.pdf', { type: 'application/pdf' }))
      expect(res.status).toBe(201)
      // The JSON routes keep the 1 MB limit.
      const json = await api(t.app, cookie)('PATCH', `/api/documents/${document.id}`, { version: 1, subject: 'x'.repeat(1_100_000) })
      expect(json.status).toBe(413)
    } finally {
      await t.close()
    }
  })
})

describe('files (REST)', () => {
  let t: T
  let cookie: string
  let call: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp({ files: { maxBytes: 1024, agentMaxBytes: 512 } })
    await updateCompanySettings(t.ctx, company)
    cookie = await signIn(t)
    call = api(t.app, cookie)
  })
  afterAll(() => t.close())

  it('uploads, lists, downloads, renames and deletes files of a document', async () => {
    const { document } = await createDocument(t.ctx, invoice)
    const res = await upload(t, cookie, `/api/documents/${document.id}/files`, new File(['Aufmaß'], 'aufmass.txt', { type: 'text/plain' }))
    expect(res.status).toBe(201)
    const file = (await res.json()) as { id: string; downloadPath: string }
    expect(file).toMatchObject({ kind: 'upload', documentId: document.id, customerId: null, filename: 'aufmass.txt', contentType: 'text/plain', sizeBytes: 7 })

    const named = await upload(t, cookie, `/api/documents/${document.id}/files`, new File([new Uint8Array([0x89, 0x50])], 'blob', { type: 'image/png' }), {
      filename: 'Foto Bad.png',
    })
    expect(await named.json()).toMatchObject({ filename: 'Foto Bad.png', contentType: 'image/png' })

    const list = (await (await call('GET', `/api/documents/${document.id}/files`)).json()) as { items: { filename: string }[] }
    expect(list.items.map((item) => item.filename)).toEqual(['Foto Bad.png', 'aufmass.txt'])

    const download = await call('GET', file.downloadPath)
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toBe('text/plain')
    expect(download.headers.get('content-disposition')).toMatch(/^attachment; filename="aufmass.txt"/) // text: never inline
    expect(download.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await download.text()).toBe('Aufmaß')
    const image = (await (await call('GET', `/api/documents/${document.id}/files`)).json()) as { items: { downloadPath: string }[] }
    expect((await call('GET', image.items[0]!.downloadPath)).headers.get('content-disposition')).toMatch(/^inline/)

    const renamed = await call('PATCH', `/api/files/${file.id}`, { filename: 'Aufmaß Bad.txt' })
    expect(await renamed.json()).toMatchObject({ filename: 'Aufmaß Bad.txt' })
    expect((await call('GET', `/api/files/${file.id}`)).status).toBe(200)

    const deleted = await call('DELETE', `/api/files/${file.id}`)
    expect(deleted.status).toBe(200)
    expect((await call('GET', `/api/files/${file.id}`)).status).toBe(404)
    expect((await call('GET', file.downloadPath)).status).toBe(404)
    expect(t.storage.blobs.size).toBe(1)
  })

  it('validates type, size, owner and the form', async () => {
    const { document } = await createDocument(t.ctx, invoice)
    const path = `/api/documents/${document.id}/files`
    const html = await upload(t, cookie, path, new File(['<script>'], 'x.html', { type: 'text/html' }))
    expect(html.status).toBe(422)
    expect(await html.json()).toMatchObject({ error: 'validation_error', message: expect.stringContaining('Dateityp nicht erlaubt') })
    const big = await upload(t, cookie, path, new File([new Uint8Array(2000)], 'gross.pdf', { type: 'application/pdf' }))
    expect(big.status).toBe(413)
    expect(await big.json()).toMatchObject({ error: 'payload_too_large', message: expect.stringContaining('zu groß') })
    const empty = await upload(t, cookie, path, new File([], 'leer.pdf', { type: 'application/pdf' }))
    expect(empty.status).toBe(422)
    expect((await upload(t, cookie, '/api/documents/nope/files', new File(['x'], 'a.txt'))).status).toBe(404)
    const noFile = await t.app.request(path, { method: 'POST', headers: { cookie, origin: TEST_ORIGIN }, body: new FormData() })
    expect(noFile.status).toBe(422)
    expect(await noFile.json()).toMatchObject({ error: 'validation_error' })
  })

  it('keeps issued PDFs read-only and lists them with the document', async () => {
    const { document } = await createDocument(t.ctx, invoice)
    const issued = await issueDocument(t.ctx, document.id)
    const list = (await (await call('GET', `/api/documents/${document.id}/files`)).json()) as { items: { id: string; kind: string }[] }
    expect(list.items).toEqual([expect.objectContaining({ id: issued.file.id, kind: 'issued_pdf' })])
    for (const [method, body] of [
      ['PATCH', { filename: 'x.pdf' }],
      ['DELETE', undefined],
    ] as const) {
      const res = await call(method, `/api/files/${issued.file.id}`, body)
      expect(res.status, method).toBe(403)
      expect(await res.json()).toMatchObject({ error: 'forbidden', message: expect.stringContaining('aufbewahrt') })
    }
  })

  it('stores files per customer; deleting the customer deletes them', async () => {
    const customer = await createCustomer(t.ctx, { name: 'Bau GmbH' })
    const res = await upload(t, cookie, `/api/customers/${customer.id}/files`, new File(['%PDF-1.7'], 'Vertrag.pdf', { type: 'application/pdf' }))
    expect(res.status).toBe(201)
    const file = (await res.json()) as { id: string }
    expect(file).toMatchObject({ customerId: customer.id, documentId: null })
    const list = (await (await call('GET', `/api/customers/${customer.id}/files`)).json()) as { items: unknown[] }
    expect(list.items).toHaveLength(1)
    const [row] = await t.db.select().from(files).where(eq(files.id, file.id))
    await deleteCustomer(t.ctx, customer.id)
    expect(await t.db.select().from(files).where(eq(files.id, file.id))).toEqual([])
    expect(t.storage.blobs.has(row!.storageKey)).toBe(false)
    expect((await call('GET', `/api/customers/${customer.id}/files`)).status).toBe(404)
  })

  it('lets agents attach files (smaller limit) but not rename or delete them', async () => {
    const { document } = await createDocument(t.ctx, invoice)
    const agent = { ...t.ctx, userId: null, actor: { kind: 'agent' as const, role: 'admin' as const } }
    const file = await uploadFile(agent, { documentId: document.id }, { filename: 'notiz.txt', data: new TextEncoder().encode('hallo') })
    expect(file.contentType).toBe('text/plain')
    expect((await serviceError(uploadFile(agent, { documentId: document.id }, { filename: 'a.pdf', data: new Uint8Array(600) }))).code).toBe(
      'payload_too_large',
    )
    expect((await uploadFile(t.ctx, { documentId: document.id }, { filename: 'a.pdf', data: new Uint8Array(600) })).sizeBytes).toBe(600)
    expect((await serviceError(renameFile(agent, file.id, { filename: 'x.txt' }))).code).toBe('forbidden')
    expect((await serviceError(deleteFile(agent, file.id))).code).toBe('forbidden')
  })
})
