import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Customer } from '@/api/types'
import { closeTabSafely } from '@/features/editor/editorStore'
import { storedDocument } from '@/features/editor/fixtures'
import { fakeApi, json, page, renderInTab, serverError } from '@/testKit'
import { hasUnsavedForms, resetFormDrafts } from '@/workspace/formDrafts'
import { HOME_TAB_ID, workspaceStore } from '@/workspace/store'
import { CustomersPage } from './CustomersPage'
import { CustomerView } from './CustomerView'

const customer = (id: string, name: string, extra: Partial<Customer> = {}) =>
  ({
    id,
    name,
    address: '',
    isBusiness: false,
    uid: null,
    customerNumber: id,
    email: null,
    phone: null,
    notes: '',
    createdAt: '2025-12-31T23:30:00.000Z',
    updatedAt: '2026-01-01T08:00:00.000Z',
    ...extra,
  }) as Customer
const counts = { count: 0, openGrossCents: 0, invoicedGrossCents: 0, paidGrossCents: 0 }
const overview = {
  offers: counts,
  invoices: counts,
  sites: [],
  recentDocuments: [],
  openInvoices: [],
  lastActivityAt: '2026-01-01T08:00:00.000Z',
}

const ws = () => workspaceStore.getState()
const tab = (id: string) => ws().tabs.find((t) => t.id === id)

/** API with one customer; PATCH changes it. */
function customerApi(handler: Parameters<typeof fakeApi>[0] = () => undefined) {
  let stored = customer('k1', 'Huber')
  return fakeApi((request) => {
    const { method, url, body } = request
    const own = handler(request)
    if (own) return own
    if (url.pathname === '/api/customers/k1') {
      if (method === 'PATCH') stored = { ...stored, ...(body as Partial<Customer>) }
      return json(stored)
    }
    return url.pathname.endsWith('/overview') ? json(overview) : undefined
  })
}

beforeEach(() => {
  ws().reset()
  resetFormDrafts()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('master data form', () => {
  it('keeps typed text when the tab is switched, marks the tab and saves later', async () => {
    customerApi()
    const id = ws().openTab({ page: 'customer', id: 'k1' }, { title: 'Kunde · Huber' })
    const user = userEvent.setup()
    const first = renderInTab(<CustomerView id="k1" tab="overview" />, { tabId: id })
    await user.click(within(await screen.findByRole('region', { name: 'Stammdaten' })).getByRole('button', { name: 'Bearbeiten' }))
    expect(tab(id)!.dirty).toBe(false)
    await user.type(screen.getByLabelText('Telefon'), '0732 1234')
    expect(tab(id)!.dirty).toBe(true)
    // inner tab, then another workspace tab
    first.rerender(<CustomerView id="k1" tab="sites" />)
    expect(screen.queryByLabelText('Telefon')).toBeNull()
    first.unmount()
    renderInTab(<CustomerView id="k1" tab="overview" />, { tabId: id })
    expect(await screen.findByLabelText('Telefon')).toHaveValue('0732 1234')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    expect(await screen.findByText('0732 1234')).toBeInTheDocument()
    expect(screen.queryByLabelText('Telefon')).toBeNull()
    expect(tab(id)!.dirty).toBe(false)
  })

  it('closing the tab warns; „Verwerfen“ throws the input away', async () => {
    vi.spyOn(toast, 'error').mockReturnValue('')
    customerApi()
    const id = ws().openTab({ page: 'customer', id: 'k1' }, { title: 'Kunde · Huber' })
    const user = userEvent.setup()
    renderInTab(<CustomerView id="k1" tab="overview" />, { tabId: id })
    await user.click(within(await screen.findByRole('region', { name: 'Stammdaten' })).getByRole('button', { name: 'Bearbeiten' }))
    await user.type(screen.getByLabelText('Telefon'), '1')
    expect(await closeTabSafely(id)).toBe(false)
    expect(tab(id)).toBeDefined()
    const [message, options] = vi.mocked(toast.error).mock.lastCall! as unknown as [
      string,
      { cancel: { label: string; onClick: () => void } },
    ]
    expect(message).toBe('Nicht gespeichert – der Tab bleibt offen')
    expect(options.cancel.label).toBe('Verwerfen')
    act(() => options.cancel.onClick())
    expect(tab(id)).toBeUndefined()
    expect(hasUnsavedForms()).toBe(false)
  })

  it('a change saved elsewhere does not wipe the typed text, and typing does not revert that change', async () => {
    let phone: string | null = null
    const saved: unknown[] = []
    customerApi(({ method, url, body }) => {
      if (url.pathname !== '/api/customers/k1') return undefined
      if (method === 'PATCH') saved.push(body)
      return json(customer('k1', 'Huber', { phone }))
    })
    const id = ws().openTab({ page: 'customer', id: 'k1' })
    const user = userEvent.setup()
    const { client } = renderInTab(<CustomerView id="k1" tab="overview" />, { tabId: id })
    await user.click(within(await screen.findByRole('region', { name: 'Stammdaten' })).getByRole('button', { name: 'Bearbeiten' }))
    await user.type(screen.getByLabelText('E-Mail'), 'a@b.at')
    phone = '0664 99'
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.getByLabelText('Telefon')).toHaveValue('0664 99'))
    expect(screen.getByLabelText('E-Mail')).toHaveValue('a@b.at')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toMatchObject({ email: 'a@b.at', phone: '0664 99' })
  })

  it('in the customer list the input stays with its customer', async () => {
    customerApi(({ url }) => (url.pathname === '/api/customers' ? page([customer('k1', 'Huber'), customer('k2', 'Aigner')]) : undefined))
    ws().navigate({ page: 'customers', id: 'k1' })
    const user = userEvent.setup()
    const view = renderInTab(<CustomersPage target={{ page: 'customers', id: 'k1' }} />)
    await user.click(within(await screen.findByRole('region', { name: 'Stammdaten' })).getByRole('button', { name: 'Bearbeiten' }))
    await user.type(screen.getByLabelText('Telefon'), '1')
    expect(within(screen.getByRole('option', { name: /Huber/ })).getByLabelText('ungespeichert')).toBeInTheDocument()
    expect(tab(HOME_TAB_ID)!.dirty).toBe(true)
    view.rerender(<CustomersPage target={{ page: 'customers' }} />)
    expect(screen.queryByLabelText('Telefon')).toBeNull()
    act(() => void ws().navigate({ page: 'documents' }))
    expect(tab(HOME_TAB_ID)!.dirty).toBe(false)
    expect(hasUnsavedForms()).toBe(true)
    view.rerender(<CustomersPage target={{ page: 'customers', id: 'k1' }} />)
    expect(await screen.findByLabelText('Telefon')).toHaveValue('1')
  })
})

describe('loading', () => {
  it('failed documents and sums are not „Noch keine Belege“', async () => {
    customerApi(({ url }) => (url.pathname.endsWith('/overview') || url.pathname === '/api/documents' ? serverError() : undefined))
    const id = ws().openTab({ page: 'customer', id: 'k1' })
    const view = renderInTab(<CustomerView id="k1" tab="overview" />, { tabId: id })
    expect(await screen.findByRole('alert')).toHaveTextContent('Umsatz und Belege konnten nicht geladen werden.')
    expect(screen.queryByText(/Noch keine Belege/)).toBeNull()
    view.rerender(<CustomerView id="k1" tab="documents" />)
    expect(await screen.findByText('Die Belege konnten nicht geladen werden.')).toBeInTheDocument()
    expect(screen.queryByText(/Noch keine Belege/)).toBeNull()
  })

  it('a failed customer list can be loaded again', async () => {
    let fail = true
    fakeApi(() => (fail ? serverError() : page([customer('k1', 'Huber')])))
    renderInTab(<CustomersPage target={{ page: 'customers' }} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Kunden konnten nicht geladen werden.')
    expect(screen.queryByText('Noch keine Kunden.')).toBeNull()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(await screen.findByRole('option', { name: /Huber/ })).toBeInTheDocument()
  })

  it('„Weitere laden“ shows customers and documents beyond the first 200', async () => {
    const many = <T,>(make: (n: number) => T, url: URL) => {
      const offset = Number(url.searchParams.get('offset') ?? 0)
      return page(
        Array.from({ length: offset ? 1 : 200 }, (_, i) => make(offset + i)),
        201,
        offset,
      )
    }
    customerApi(({ url }) => {
      if (url.pathname === '/api/customers') return many((n) => customer(`c${n}`, `Kunde ${n}`), url)
      if (url.pathname === '/api/documents') return many((n) => storedDocument({ id: `d${n}`, subject: `Beleg ${n}` }), url)
      return undefined
    })
    const user = userEvent.setup()
    const list = renderInTab(<CustomersPage target={{ page: 'customers' }} />)
    await user.click(await screen.findByRole('button', { name: 'Weitere laden (200 von 201)' }))
    expect(await screen.findByText('Kunde 200')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Weitere laden/ })).toBeNull()
    list.unmount()
    const id = ws().openTab({ page: 'customer', id: 'k1' })
    renderInTab(<CustomerView id="k1" tab="documents" />, { tabId: id })
    await user.click(await screen.findByRole('button', { name: 'Weitere laden (200 von 201)' }))
    expect(await screen.findByText('Beleg 200')).toBeInTheDocument()
  })
})

it('a deleted customer is not requested again', async () => {
  let deleted = false
  const { requests } = customerApi(({ method }) => {
    if (method !== 'DELETE') return undefined
    deleted = true
    return json(customer('k1', 'Huber'))
  })
  const id = ws().openTab({ page: 'customer', id: 'k1' })
  const user = userEvent.setup()
  renderInTab(<CustomerView id="k1" tab="overview" />, { tabId: id })
  expect(await screen.findByText(/seit 2026/)).toBeInTheDocument() // created on 1 January in Vienna
  await user.click(screen.getByRole('button', { name: 'Löschen' }))
  await user.click(await screen.findByRole('button', { name: 'Endgültig löschen' }))
  await waitFor(() => expect(tab(id)).toBeUndefined())
  expect(deleted).toBe(true)
  const after = requests.slice(requests.indexOf('DELETE /api/customers/k1') + 1)
  expect(after.filter((r) => r.includes('/api/customers/k1'))).toEqual([])
})
