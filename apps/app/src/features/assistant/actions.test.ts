// The assistant's actions: each one goes through the right API call / editor function, runs directly with an undo
// (or waits for confirmation: issue, delete), and errors come back to the model.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentItem } from '@hte/shared'
import { ApiError } from '@/api/client'
import type { DocumentResult, DocumentUpdateInput, StoredDocument } from '@/api/types'
import { EditorController } from '@/features/editor/editorStore'
import { result, storedDocument } from '@/features/editor/fixtures'
import type { ActionDeps } from './actions'
import { pending, pendingStore, setActionDeps } from './pending'

const ITEMS: DocumentItem[] = [
  { id: 'p1', type: 'POSITION', title: 'Montage', text: '', quantity: 3, unit: 'HOURS', unitPriceCents: 6500, discountPercent: 0, alternatives: [] },
  { id: 'p2', type: 'POSITION', title: 'Kleinmaterial', text: '', quantity: 1, unit: 'FLAT_RATE', unitPriceCents: 2500, discountPercent: 0, alternatives: [] },
]

const customer = (fields: Record<string, unknown> = {}) => ({
  id: 'c-new',
  customerNumber: 'K-0042',
  name: 'Hans Maier',
  address: 'Hauptstraße 1\n4020 Linz',
  isBusiness: false,
  uid: null,
  email: null,
  phone: null,
  notes: '',
  createdAt: '2026-12-03T08:00:00.000Z',
  updatedAt: '2026-12-03T08:00:00.000Z',
  ...fields,
})

function setup(doc: StoredDocument = storedDocument({ type: 'INVOICE', status: 'DRAFT', number: null } as Partial<StoredDocument>, ITEMS)) {
  let server = doc
  const patch = vi.fn(async (_id: string, body: DocumentUpdateInput): Promise<DocumentResult> => {
    const { version: _v, ...fields } = body
    server = { ...server, ...fields, version: server.version + 1 } as StoredDocument
    return result(server)
  })
  const editor = new EditorController(result(server), { patch, load: async () => result(server), autosaveMs: 50 })
  const api = {
    get: vi.fn(async (path: string, _query?: unknown): Promise<unknown> => {
      throw new ApiError(404, { error: 'not_found', message: `Nicht gefunden: ${path}` })
    }),
    post: vi.fn(async (path: string, _body?: unknown): Promise<unknown> => {
      throw new ApiError(404, { error: 'not_found', message: `Nicht gefunden: ${path}` })
    }),
    patch: vi.fn(async (path: string, _body?: unknown): Promise<unknown> => {
      throw new ApiError(404, { error: 'not_found', message: `Nicht gefunden: ${path}` })
    }),
    delete: vi.fn(async (_path: string, _query?: unknown): Promise<unknown> => ({ checks: [] })),
  }
  let n = 0
  const deps: ActionDeps = {
    api: api as unknown as ActionDeps['api'],
    ensureEditor: vi.fn(async () => editor),
    getEditor: vi.fn(() => editor),
    openTab: vi.fn(() => 'tab-1'),
    closeTabsOf: vi.fn(),
    forgetEditors: vi.fn(),
    invalidate: vi.fn(),
    flash: vi.fn(),
    isAdmin: () => false,
    today: () => '2026-12-03',
    newId: () => `n${++n}`,
  }
  setActionDeps(deps)
  const outputs: { id: string; output: unknown }[] = []
  /** Registers a tool call like `onToolCall` does and waits until it ran (or waits for confirmation). */
  const call = async (id: string, name: string, input: unknown) => {
    pending.register(id, name, input, (output) => outputs.push({ id, output }))
    await vi.waitFor(() => {
      const phase = pending.get(id)?.phase
      expect(phase === 'done' || phase === 'ready').toBe(true)
    })
    return outputs.find((o) => o.id === id)?.output as Record<string, unknown> | undefined
  }
  return { editor, patch, api, deps, call, outputs, server: () => server }
}

beforeEach(() => pending.clear())
afterEach(() => setActionDeps(undefined))

describe('customer actions', () => {
  it('create_customer runs directly as the user, opens and highlights the customer, undo deletes it again', async () => {
    const { api, deps, call } = setup()
    api.post.mockResolvedValueOnce(customer())
    const out = await call('t1', 'create_customer', { name: 'Hans Maier', address: 'Hauptstraße 1\n4020 Linz' })
    expect(api.post).toHaveBeenCalledWith('/api/customers', { name: 'Hans Maier', address: 'Hauptstraße 1\n4020 Linz' })
    expect(out).toMatchObject({ status: 'executed', customerId: 'c-new', customerNumber: 'K-0042' })
    expect(deps.openTab).toHaveBeenCalledWith({ page: 'customer', id: 'c-new' }, 'Kunde · Hans Maier')
    expect(deps.flash).toHaveBeenCalledWith(['[data-flash-key="customer:c-new"]'])
    expect(pending.get('t1')?.undo?.state).toBe('available')

    api.get.mockImplementation(async (path: string) => (path.endsWith('/overview') ? { offers: { count: 0 }, invoices: { count: 0 } } : customer()))
    await pending.undo('t1')
    expect(api.delete).toHaveBeenCalledWith('/api/customers/c-new')
    expect(pending.get('t1')?.undo).toMatchObject({ state: 'done', message: 'Kunde „Hans Maier“ wieder gelöscht.' })
    // The model learns about it with the next request.
    expect(pending.notes()[0]).toContain('Rückgängig gemacht')
  })

  it('undo of a new customer is refused once it has documents', async () => {
    const { api, call } = setup()
    api.post.mockResolvedValueOnce(customer())
    await call('t1', 'create_customer', { name: 'Hans Maier' })
    api.get.mockImplementation(async (path: string) => (path.endsWith('/overview') ? { offers: { count: 0 }, invoices: { count: 1 } } : customer()))
    await pending.undo('t1')
    expect(api.delete).not.toHaveBeenCalled()
    expect(pending.get('t1')?.undo).toMatchObject({ state: 'failed' })
    expect(pending.get('t1')?.undo?.message).toContain('hat inzwischen Belege')
  })

  it('update_customer patches only the changed fields; undo restores the previous values', async () => {
    const { api, call } = setup()
    api.get.mockResolvedValue(customer({ phone: null }))
    api.patch.mockResolvedValueOnce(customer({ phone: '0664 123', updatedAt: '2026-12-03T09:00:00.000Z' }))
    const out = await call('t1', 'update_customer', { customerId: 'c-new', changes: { phone: '0664 123' } })
    expect(api.patch).toHaveBeenCalledWith('/api/customers/c-new', { phone: '0664 123' })
    expect(out).toMatchObject({ status: 'executed' })
    api.get.mockResolvedValue(customer({ phone: '0664 123', updatedAt: '2026-12-03T09:00:00.000Z' }))
    api.patch.mockResolvedValueOnce(customer())
    await pending.undo('t1')
    expect(api.patch).toHaveBeenLastCalledWith('/api/customers/c-new', { phone: null })
  })

  it('an API error comes back to the model as failed with the German message', async () => {
    const { api, call } = setup()
    api.post.mockRejectedValueOnce(new ApiError(422, { error: 'validation_error', message: 'Der Name fehlt.' }))
    const out = await call('t1', 'create_customer', { name: 'X' })
    expect(out).toEqual({ status: 'failed', error: 'Der Name fehlt.' })
  })

  it('invalid input never reaches the API', async () => {
    const { api, call } = setup()
    const out = await call('t1', 'create_customer', { address: 'ohne Namen' })
    expect(out).toMatchObject({ status: 'failed' })
    expect(String(out?.error)).toContain('Ungültige Eingabe (name)')
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('document actions', () => {
  it('create_document creates the draft, opens it; undo deletes it while unchanged', async () => {
    const { api, deps, call } = setup()
    const created = storedDocument({ id: 'd-new', type: 'INVOICE', number: null, version: 1 } as Partial<StoredDocument>)
    api.post.mockResolvedValueOnce(result(created))
    const out = await call('t1', 'create_document', { type: 'INVOICE', customerId: 'c-new' })
    expect(api.post).toHaveBeenCalledWith('/api/documents', { type: 'INVOICE', customerId: 'c-new' })
    expect(out).toMatchObject({ status: 'executed', documentId: 'd-new', tabId: 'tab-1' })
    expect(deps.openTab).toHaveBeenCalledWith({ page: 'document', id: 'd-new' }, expect.stringContaining('Rechnung'))

    ;(deps.getEditor as ReturnType<typeof vi.fn>).mockReturnValue(undefined)
    api.get.mockResolvedValueOnce(result({ ...created, version: 2 }))
    await pending.undo('t1')
    expect(pending.get('t1')?.undo?.state).toBe('failed')
    expect(api.delete).not.toHaveBeenCalled()
  })

  it('issue_document waits for confirmation with the checks, then issues the saved version', async () => {
    const { api, call, outputs } = setup()
    const doc = storedDocument({ id: 'doc-1', type: 'INVOICE', number: null, version: 4 } as Partial<StoredDocument>, ITEMS)
    api.get.mockImplementation(async (path: string) => (path.endsWith('/checks') ? { checks: [{ code: 'SERVICE_PERIOD_MISSING', severity: 'warning', message: 'Leistungszeitraum fehlt.' }], issuable: true } : result(doc)))
    await call('t1', 'issue_document', { documentId: 'doc-1' })
    const entry = pending.get('t1')!
    expect(entry.mode).toBe('confirm')
    expect(entry.phase).toBe('ready')
    expect(entry.proposal?.checks).toHaveLength(1)
    expect(api.post).not.toHaveBeenCalled()
    expect(outputs).toHaveLength(0)

    api.post.mockResolvedValueOnce({ document: { ...doc, number: '2026-041', status: 'SENT' }, checks: [], file: { downloadPath: '/api/files/f1/content' } })
    await pending.accept('t1')
    expect(api.post).toHaveBeenCalledWith('/api/documents/doc-1/issue', { version: 4 })
    expect(outputs[0]!.output).toMatchObject({ status: 'executed', number: '2026-041' })
  })

  it('a failed issue refreshes the open editor, so the next edit has the current version', async () => {
    const { api, call, outputs, editor, server } = setup()
    api.get.mockImplementation(async (path: string) => (path.endsWith('/checks') ? { checks: [], issuable: true } : result(server())))
    await call('t1', 'issue_document', { documentId: 'doc-1' })
    const refresh = vi.spyOn(editor, 'refresh').mockImplementation(async () => editor.adopt(result({ ...server(), version: 3 })))
    api.post.mockRejectedValueOnce(new ApiError(500, { error: 'internal_error', message: 'Das PDF konnte nicht erzeugt werden.' }))
    await pending.accept('t1')
    expect(outputs[0]!.output).toEqual({ status: 'failed', error: 'Das PDF konnte nicht erzeugt werden.' })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(editor.state.base.version).toBe(3)
  })

  it('issue_document is blocked when the checks have errors; cancelling reports rejected', async () => {
    const { api, call, outputs } = setup()
    const doc = storedDocument({ id: 'doc-1', type: 'INVOICE' } as Partial<StoredDocument>, ITEMS)
    api.get.mockImplementation(async (path: string) => (path.endsWith('/checks') ? { checks: [{ code: 'X', severity: 'error', message: 'Kunde fehlt.' }], issuable: false } : result(doc)))
    await call('t1', 'issue_document', { documentId: 'doc-1' })
    expect(pending.get('t1')?.proposal?.blocked).toContain('Fehler verhindern')
    await pending.accept('t1')
    expect(api.post).not.toHaveBeenCalled()
    pending.reject('t1')
    expect(outputs[0]!.output).toMatchObject({ status: 'rejected' })
  })

  it('deleting a pre-existing document needs a card; one created in this chat is deleted directly', async () => {
    const { api, call } = setup()
    api.get.mockResolvedValue(result(storedDocument({ id: 'old' })))
    await call('t1', 'delete_document', { documentId: 'old' })
    expect(pending.get('t1')).toMatchObject({ mode: 'confirm', phase: 'ready' })
    expect(api.delete).not.toHaveBeenCalled()

    api.post.mockResolvedValueOnce(result(storedDocument({ id: 'd-new' })))
    await call('t2', 'create_document', { type: 'OFFER' })
    api.get.mockImplementation(async (path: string) => (path.endsWith('/files') ? { items: [] } : result(storedDocument({ id: 'd-new' }))))
    const out = await call('t3', 'delete_document', { documentId: 'd-new' })
    expect(pending.get('t3')?.mode).toBe('direct')
    expect(api.delete).toHaveBeenCalledWith('/api/documents/d-new', undefined)
    expect(out).toMatchObject({ status: 'executed', deleted: true })
  })

  it('convert_offer_to_invoice asks for the alternatives first (failed), runs with a selection', async () => {
    const offerItems: DocumentItem[] = [
      { ...(ITEMS[0] as Extract<DocumentItem, { type: 'POSITION' }>), alternatives: [{ id: 'a1', title: 'Wärmepumpe', text: '', quantity: 1, unit: 'PIECES', unitPriceCents: 900000, discountPercent: 0 }] },
    ]
    const offer = storedDocument({ id: 'o1', version: 2 }, offerItems)
    const { api, call, deps } = setup(offer)
    ;(deps.getEditor as ReturnType<typeof vi.fn>).mockReturnValue(undefined)
    api.get.mockResolvedValue(result(offer))
    const first = await call('t1', 'convert_offer_to_invoice', { offerId: 'o1' })
    expect(first).toMatchObject({ status: 'failed' })
    expect(String(first?.error)).toContain('Alternativen bei Position 1')
    const invoice = storedDocument({ id: 'i1', type: 'INVOICE', number: null } as Partial<StoredDocument>)
    api.post.mockResolvedValueOnce({ invoice, offer, checks: [] })
    const out = await call('t2', 'convert_offer_to_invoice', { offerId: 'o1', selection: [{ positionRef: '1', alternativeRef: '1A' }] })
    expect(api.post).toHaveBeenCalledWith('/api/documents/o1/convert', { selection: { p1: 'a1' } })
    expect(out).toMatchObject({ status: 'executed', documentId: 'i1' })
  })
})

describe('deleting without a card: only what this chat created and nobody else touched', () => {
  const site = (fields: Record<string, unknown> = {}) => ({ id: 's-new', customerId: 'c-old', name: 'Baustelle', address: '', notes: '', createdAt: 'x', updatedAt: 'x', ...fields })
  const overview = (fields: Record<string, unknown> = {}) => ({ customer: customer(), sites: [], offers: { count: 0 }, invoices: { count: 0 }, fileCount: 0, ...fields })

  it('create_site does not make its existing customer deletable', async () => {
    const { api, call } = setup()
    api.post.mockResolvedValueOnce(site())
    expect(await call('t1', 'create_site', { customerId: 'c-old', name: 'Baustelle' })).toMatchObject({ status: 'executed', customerId: 'c-old' })
    api.get.mockImplementation(async (path: string) => (path.endsWith('/overview') ? overview({ customer: customer({ id: 'c-old' }) }) : customer({ id: 'c-old' })))
    await call('t2', 'delete_customer', { customerId: 'c-old' })
    expect(pending.get('t2')).toMatchObject({ mode: 'confirm', phase: 'ready' })
    expect(api.delete).not.toHaveBeenCalled()
    // The site itself is new: deleted directly – unless somebody changed it.
    api.get.mockImplementation(async (path: string) => (path.endsWith('/sites') ? { items: [site({ updatedAt: 'later' })] } : customer({ id: 'c-old' })))
    await call('t3', 'delete_site', { customerId: 'c-old', siteId: 's-new' })
    expect(pending.get('t3')).toMatchObject({ mode: 'confirm', phase: 'ready' })
    api.get.mockImplementation(async (path: string) => (path.endsWith('/sites') ? { items: [site()] } : customer({ id: 'c-old' })))
    expect(await call('t4', 'delete_site', { customerId: 'c-old', siteId: 's-new' })).toMatchObject({ status: 'executed', deleted: true })
  })

  it.each([
    ['duplicate_item', { documentId: 'doc-1', ref: '1' }],
    ['convert_to_groups', { documentId: 'doc-1' }],
  ])('%s does not make the existing document deletable', async (name, input) => {
    const { api, call, server } = setup()
    expect(await call('t1', name, input)).toMatchObject({ status: 'executed', documentId: 'doc-1' })
    api.get.mockImplementation(async (path: string) => (path.endsWith('/files') ? { items: [] } : result(server())))
    await call('t2', 'delete_document', { documentId: 'doc-1' })
    expect(pending.get('t2')).toMatchObject({ mode: 'confirm', phase: 'ready' })
    expect(api.delete).not.toHaveBeenCalled()
  })

  /** A document created in the chat (open in the editor), and what the server has when it is to be deleted. */
  async function created() {
    const s = setup()
    s.api.post.mockResolvedValueOnce(result(s.server()))
    await s.call('new', 'create_document', { type: 'INVOICE' })
    const remove = async (now: Partial<StoredDocument> = {}, files: unknown[] = []) => {
      s.api.get.mockImplementation(async (path: string) => (path.endsWith('/files') ? { items: files } : result({ ...s.server(), ...now } as StoredDocument)))
      await s.call('del', 'delete_document', { documentId: 'doc-1' })
      return pending.get('del')
    }
    return { ...s, remove }
  }

  it('a new document changed only by the assistant is deleted directly', async () => {
    const { call, remove, api } = await created()
    await call('t1', 'update_item', { documentId: 'doc-1', ref: '1', changes: { quantity: 4 } })
    expect(await remove()).toMatchObject({ mode: 'direct', phase: 'done' })
    expect(api.delete).toHaveBeenCalledTimes(1)
  })

  it('a new document gets the card once it is issued, changed by someone, has files or cannot be loaded', async () => {
    const card = { mode: 'confirm', phase: 'ready' }
    expect(await (await created()).remove({ issuedAt: '2026-12-03T12:00:00.000Z' })).toMatchObject(card)
    pending.clear()
    expect(await (await created()).remove({ version: 7 })).toMatchObject(card)
    pending.clear()
    expect(await (await created()).remove({}, [{ id: 'f1' }])).toMatchObject(card)
    pending.clear()
    const broken = await created()
    broken.api.get.mockImplementation(async (path: string) => {
      if (path.endsWith('/files')) throw new ApiError(500, { error: 'internal_error', message: 'kaputt' })
      return result(broken.server())
    })
    await broken.call('del', 'delete_document', { documentId: 'doc-1' })
    expect(pending.get('del')).toMatchObject(card)
    expect(broken.api.delete).not.toHaveBeenCalled()
  })

  it('edits of the user saved along with an assistant action count as changes of someone else', async () => {
    const { call, editor, remove } = await created()
    editor.edit((d) => ({ ...d, subject: 'Vom Benutzer' }), { key: 'subject' })
    await call('t1', 'update_item', { documentId: 'doc-1', ref: '1', changes: { quantity: 4 } })
    expect(await remove()).toMatchObject({ mode: 'confirm', phase: 'ready' })
  })

  it('a new customer: directly while untouched, with the card once it has documents, sites or files', async () => {
    const { api, call } = setup()
    api.post.mockResolvedValueOnce(customer())
    await call('t1', 'create_customer', { name: 'Hans Maier' })
    const tries = [{ invoices: { count: 1 } }, { offers: { count: 1 } }, { sites: [site()] }, { fileCount: 1 }, { customer: customer({ updatedAt: 'later' }) }]
    for (const [i, fields] of tries.entries()) {
      api.get.mockImplementation(async (path: string) => (path.endsWith('/overview') ? overview(fields) : customer()))
      await call(`d${i}`, 'delete_customer', { customerId: 'c-new' })
      expect(pending.get(`d${i}`), JSON.stringify(fields)).toMatchObject({ mode: 'confirm', phase: 'ready' })
      pending.reject(`d${i}`)
    }
    expect(api.delete).not.toHaveBeenCalled()
    api.get.mockImplementation(async (path: string) => (path.endsWith('/overview') ? overview() : customer()))
    expect(await call('ok', 'delete_customer', { customerId: 'c-new' })).toMatchObject({ status: 'executed', deleted: true })
  })
})

describe('editor actions (one undo step, saved, highlighted)', () => {
  it('add_positions: two positions in one step, saved with the version, highlighted; Strg Z takes both back', async () => {
    const { editor, patch, deps, call } = setup()
    const out = await call('t1', 'add_positions', {
      documentId: 'doc-1',
      positions: [
        { title: 'Heizkörper tauschen', quantity: 2, unit: 'HOURS', unitPriceEuro: 65 },
        { title: 'Entsorgung', unit: 'FLAT_RATE', unitPriceEuro: 49.9 },
      ],
    })
    expect(out).toMatchObject({ status: 'executed', documentId: 'doc-1', saved: true, netTotal: expect.stringContaining('€') })
    expect((out!.lines as { pos: string; title: string }[]).map((l) => `${l.pos} ${l.title}`)).toEqual(['3 Heizkörper tauschen', '4 Entsorgung'])
    expect(editor.state.draft.items).toHaveLength(4)
    expect(editor.state.draft.items[2]).toMatchObject({ unitPriceCents: 6500, quantity: 2 })
    expect(editor.state.draft.items[3]).toMatchObject({ unitPriceCents: 4990, quantity: 1 })
    expect(patch).toHaveBeenCalledTimes(1)
    expect(patch.mock.calls[0]![1]).toMatchObject({ version: 1 })
    expect(deps.openTab).toHaveBeenCalledWith({ page: 'document', id: 'doc-1' })
    expect((deps.flash as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toEqual(expect.arrayContaining([expect.stringContaining('data-line-id')]))
    editor.undo()
    expect(editor.state.draft.items).toHaveLength(2)
  })

  it('update_item by position number („Position 2 auf 5 Stück“) and undo from the chat', async () => {
    const { editor, call } = setup()
    const out = await call('t1', 'update_item', { documentId: 'doc-1', ref: '2', changes: { quantity: 5 } })
    expect(out).toMatchObject({ status: 'executed' })
    expect(editor.state.draft.items[1]).toMatchObject({ id: 'p2', quantity: 5 })
    await pending.undo('t1')
    expect(editor.state.draft.items[1]).toMatchObject({ quantity: 1 })
    expect(pending.get('t1')?.undo?.state).toBe('done')
  })

  it('undo from the chat is refused after further edits (Strg Z in the editor instead)', async () => {
    const { editor, call } = setup()
    await call('t1', 'update_item', { documentId: 'doc-1', ref: 'p1', changes: { unitPriceEuro: 70 } })
    editor.edit((d) => ({ ...d, subject: 'Bad' }), { key: 'subject' })
    await pending.undo('t1')
    expect(pending.get('t1')?.undo).toMatchObject({ state: 'failed' })
    expect(editor.state.draft.subject).toBe('Bad')
  })

  it('undo from the chat is refused once the document was issued', async () => {
    const { editor, call } = setup()
    await call('t1', 'update_item', { documentId: 'doc-1', ref: '1', changes: { quantity: 4 } })
    editor.adopt(result({ ...editor.state.base, version: editor.state.base.version + 1, issuedAt: '2026-12-03T12:00:00.000Z', number: '2026-004' }))
    await pending.undo('t1')
    expect(pending.get('t1')?.undo).toMatchObject({ state: 'failed', message: expect.stringContaining('ausgestellt') })
    expect(editor.state.draft.items[0]).toMatchObject({ quantity: 4 })
  })

  it('purchase price + markup: the app computes the sales price', async () => {
    const { editor, call } = setup()
    await call('t1', 'update_item', { documentId: 'doc-1', ref: '1', changes: { purchasePriceEuro: 100, markupPercent: 45 } })
    expect(editor.state.draft.items[0]).toMatchObject({ unitPriceCents: 14500 })
  })

  it('unknown position → failed, nothing changed', async () => {
    const { editor, patch, call } = setup()
    const out = await call('t1', 'update_item', { documentId: 'doc-1', ref: '7.3', changes: { quantity: 5 } })
    expect(out).toMatchObject({ status: 'failed', error: 'Im Beleg gibt es kein Element „7.3“.' })
    expect(editor.state.past).toHaveLength(0)
    expect(patch).not.toHaveBeenCalled()
  })

  it('insert_article: catalog price with the default markup, price source kept', async () => {
    const { editor, api, call } = setup()
    api.get.mockResolvedValueOnce({
      supplierId: 's1',
      supplierName: 'Donau',
      articleNo: 'HK-22',
      shortText1: 'Heizkörper Typ 22 600×1000',
      shortText2: '',
      extraText: '',
      unit: 'PIECES',
      listPriceCents: 20000,
      purchasePriceCents: 10000,
      deleted: false,
    })
    await call('t1', 'insert_article', { documentId: 'doc-1', supplierId: 's1', articleNo: 'HK-22', quantity: 2 })
    expect(api.get).toHaveBeenCalledWith('/api/catalog/article', { supplierId: 's1', articleNo: 'HK-22' })
    expect(editor.state.draft.items.at(-1)).toMatchObject({ title: 'Heizkörper Typ 22 600×1000', quantity: 2, unitPriceCents: 14500, priceSource: { purchasePriceCents: 10000, articleNo: 'HK-22' } })
  })

  it('update_document: discount on the whole document', async () => {
    const { editor, call } = setup()
    const out = await call('t1', 'update_document', { documentId: 'doc-1', changes: { discountPercent: 10 } })
    expect(editor.state.draft.discountPercent).toBe(10)
    expect(String(out?.summary)).toContain('Rabatt auf den Beleg')
  })

  it('several direct actions on one document run one after the other', async () => {
    const { editor, call } = setup()
    pending.register('a', 'update_item', { documentId: 'doc-1', ref: '1', changes: { quantity: 4 } }, () => undefined)
    await call('b', 'update_item', { documentId: 'doc-1', ref: '2', changes: { quantity: 2 } })
    expect(editor.state.draft.items.map((i) => (i as { quantity: number }).quantity)).toEqual([4, 2])
    expect(editor.state.past).toHaveLength(2)
  })

  it('issued documents are not changed without unlocking', async () => {
    const issued = storedDocument({ id: 'doc-1', type: 'INVOICE', issuedAt: '2026-12-01T10:00:00.000Z' } as Partial<StoredDocument>, ITEMS)
    const { call } = setup(issued)
    const out = await call('t1', 'update_item', { documentId: 'doc-1', ref: '1', changes: { quantity: 4 } })
    expect(out).toMatchObject({ status: 'failed' })
    expect(String(out?.error)).toContain('ausgestellt')
  })
})

describe('questions', () => {
  it('ask_user waits; a click or text answers it; text with an open card is a change request', async () => {
    setup()
    const outputs: unknown[] = []
    pending.register('q1', 'ask_user', { question: 'Für welchen Kunden?', choices: ['Neuer Kunde'] }, (o) => outputs.push(o))
    expect(pendingStore.getState().entries.q1).toMatchObject({ kind: 'ask', phase: 'ready' })
    pending.answer('q1', 'Neuer Kunde', 'choice')
    expect(outputs).toEqual([{ answer: 'Neuer Kunde', via: 'choice' }])

    pending.register('q2', 'ask_user', { question: 'Name?' }, (o) => outputs.push(o))
    expect(pending.routeText('Hans Maier')).toBe(true)
    expect(outputs.at(-1)).toEqual({ answer: 'Hans Maier', via: 'text' })
    expect(pending.routeText('nichts offen')).toBe(false)
  })
})
