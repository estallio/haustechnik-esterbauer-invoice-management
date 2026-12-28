import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImportSection } from './ImportSection'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const report = (dryRun: boolean) => ({
  format: 'EXPORT_V2',
  dryRun,
  total: 3,
  imported: [
    { legacyId: 'a', id: 'a', type: 'OFFER', number: '2024-001', grossCents: 12000, warnings: [] },
    { legacyId: 'b', id: 'b', type: 'INVOICE', number: '2024-002', grossCents: 24000, warnings: ['Preis auf 1,23 € gerundet.'] },
  ],
  numberConflicts: [],
  skipped: [{ index: 2, legacyId: 'c', number: '2024-003', reason: 'Beleg c ist bereits vorhanden.' }],
})

type Call = { url: string; method: string; body: unknown }

function setup(routes: (call: Call) => Response) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined
      const call = { url: String(input), method: init?.method ?? 'GET', body }
      calls.push(call)
      return routes(call)
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ImportSection readOnly={false} />
    </QueryClientProvider>,
  )
  return { calls, user: userEvent.setup() }
}

describe('settings → import', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('old documents: a trial run first, saved only with „übernehmen“', async () => {
    const { calls, user } = setup((call) => {
      if (call.url === '/api/import/legacy') return json(200, report((call.body as { dryRun: boolean }).dryRun))
      return json(200, { items: [] })
    })
    const file = new File([JSON.stringify({ format: 'hte-export', version: 2, documents: [] })], 'export.json', {
      type: 'application/json',
    })
    await user.upload(screen.getByLabelText('Export-Datei wählen'), file)

    expect(await screen.findByText(/Probelauf – noch nichts gespeichert/)).toBeInTheDocument()
    expect(screen.getByLabelText('Probelauf')).toHaveTextContent('3 Belege in der Datei; übernommen würden 2 (1 Angebote, 1 Rechnungen')
    expect(screen.getByText('1 übersprungen')).toBeInTheDocument()
    expect(calls.filter((c) => c.url === '/api/import/legacy').map((c) => (c.body as { dryRun: boolean }).dryRun)).toEqual([true])

    await user.click(screen.getByRole('button', { name: '2 Belege übernehmen' }))
    expect(await screen.findByText('Übernommen.')).toBeInTheDocument()
    const legacy = calls.filter((c) => c.url === '/api/import/legacy')
    expect(legacy.map((c) => (c.body as { dryRun: boolean }).dryRun)).toEqual([true, false])
    expect((legacy[1]!.body as { dump: unknown }).dump).toEqual({ format: 'hte-export', version: 2, documents: [] })
  })

  it('a file that is no JSON is not sent', async () => {
    const { calls, user } = setup(() => json(200, { items: [] }))
    await user.upload(screen.getByLabelText('Export-Datei wählen'), new File(['kein json'], 'x.json', { type: 'application/json' }))
    expect(await screen.findByText('Das ist keine gültige Export-Datei (JSON).')).toBeInTheDocument()
    expect(calls.some((c) => c.url === '/api/import/legacy')).toBe(false)
  })

  it('Datanorm: a new supplier is created, then the file goes up as multipart', async () => {
    const { calls, user } = setup((call) => {
      if (call.url === '/api/suppliers' && call.method === 'POST') return json(201, { id: 'sup-1', name: 'Holter' })
      if (call.url === '/api/suppliers/sup-1/catalog-imports')
        return json(202, {
          id: 'imp-1',
          supplierId: 'sup-1',
          fileName: 'holter.zip',
          mode: null,
          status: 'running',
          catalogDate: null,
          info: '',
          stats: null,
          errors: [],
          startedAt: '2026-12-11T10:00:00Z',
          finishedAt: null,
        })
      return json(200, { items: [] })
    })
    await user.type(await screen.findByLabelText('Name des Lieferanten'), 'Holter')
    await user.upload(screen.getByLabelText('Datei wählen'), new File(['V 04EUR'], 'holter.zip', { type: 'application/zip' }))
    await user.click(screen.getByRole('button', { name: 'Import starten' }))

    await waitFor(() => expect(calls.some((c) => c.url === '/api/suppliers/sup-1/catalog-imports')).toBe(true))
    expect(calls.find((c) => c.url === '/api/suppliers' && c.method === 'POST')!.body).toEqual({ name: 'Holter' })
    const form = calls.find((c) => c.url === '/api/suppliers/sup-1/catalog-imports')!.body as FormData
    expect((form.get('file') as File).name).toBe('holter.zip')
    expect(form.get('mode')).toBe('auto')
  })

  it('the log says how many net prices a new list removed', async () => {
    setup((call) => {
      if (!call.url.startsWith('/api/catalog/imports')) return json(200, { items: [] })
      const stats = { articles: 0, deleted: 0, texts: 0, promos: 0, groups: 0, discountGroups: 0, listPrices: 0, errors: 0 }
      return json(200, {
        items: [
          {
            id: 'imp-1',
            supplierId: 'sup-1',
            fileName: 'Datpreis.001',
            mode: 'full',
            status: 'done',
            catalogDate: null,
            info: '',
            stats: { ...stats, netPrices: 1200, netPricesRemoved: 300, discountGroupsRemoved: 0 },
            errors: [],
            startedAt: '2026-12-11T10:00:00Z',
            finishedAt: '2026-12-11T10:01:00Z',
          },
        ],
      })
    })
    expect(await screen.findByText(/Nettopreise, 300 Nettopreise entfernt/)).toBeInTheDocument()
  })
})
