import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { fakeApi, json, renderInTab, serverError, testClient } from '@/testKit'
import { resetFormDrafts } from '@/workspace/formDrafts'
import { HOME_TAB_ID, workspaceStore } from '@/workspace/store'
import { SettingsPage } from './SettingsPage'

const company = {
  name: 'Esterbauer',
  address: 'Straße 1',
  place: '4020 Linz',
  tel: '',
  email: '',
  website: '',
  iban: 'AT00',
  bic: '',
  uid: '',
}
const ranges = {
  OFFER: { pattern: '{YYYY}-{SEQ:3}', assignOn: 'create' },
  INVOICE: { pattern: '{YYYY}-{SEQ:3}', assignOn: 'issue' },
  CUSTOMER: { pattern: 'K-{SEQ:4}' },
}

function admin() {
  const client = testClient()
  client.setQueryData(qk.me, { id: 'u1', email: 'dev@example.at', name: 'Dev', role: 'admin', authMethod: 'session' })
  return { client }
}
const dirty = () => workspaceStore.getState().tabs.find((t) => t.id === HOME_TAB_ID)!.dirty

beforeEach(() => {
  workspaceStore.getState().reset()
  workspaceStore.getState().navigate({ page: 'settings' })
  resetFormDrafts()
})
afterEach(() => vi.unstubAllGlobals())

describe('settings', () => {
  it('keeps typed text when section or tab are switched, marks the tab, saves and discards', async () => {
    let stored = company
    fakeApi(({ method, url, body }) => {
      if (url.pathname.endsWith('/number-ranges')) return json(ranges)
      if (method === 'PUT') stored = body as typeof company
      return json(stored)
    })
    const user = userEvent.setup()
    const options = admin()
    const view = renderInTab(<SettingsPage section="company" />, options)
    await user.type(await screen.findByLabelText('Telefon'), '0732')
    expect(dirty()).toBe(true)
    view.rerender(<SettingsPage section="numbers" />)
    const customers = await screen.findByLabelText('Kunden')
    await user.clear(customers)
    await user.type(customers, 'KD-')
    view.unmount()
    const again = renderInTab(<SettingsPage section="numbers" />, options)
    expect(await screen.findByLabelText('Kunden')).toHaveValue('KD-')
    await user.click(screen.getByRole('button', { name: 'Verwerfen' }))
    expect(screen.getByLabelText('Kunden')).toHaveValue('K-{SEQ:4}')
    expect(dirty()).toBe(true)
    again.rerender(<SettingsPage section="company" />)
    expect(screen.getByLabelText('Telefon')).toHaveValue('0732')
    await user.click(screen.getByRole('button', { name: 'Speichern' }))
    await waitFor(() => expect(dirty()).toBe(false))
    expect(stored).toEqual({ ...company, tel: '0732' })
    expect(screen.getByLabelText('Telefon')).toHaveValue('0732')
  })

  it('company data cannot be edited (and overwritten with blanks) before they are loaded', async () => {
    let answer!: (response: Response) => void
    fakeApi(() => new Promise((resolve) => (answer = resolve)))
    renderInTab(<SettingsPage section="company" />, admin())
    expect(screen.queryByRole('form', { name: 'Firmendaten' })).toBeNull()
    await waitFor(() => expect(answer).toBeDefined())
    await act(async () => answer(serverError()))
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Firmendaten konnten nicht geladen werden.')
    expect(screen.queryByRole('form', { name: 'Firmendaten' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    await act(async () => answer(json(company)))
    expect(await screen.findByLabelText('Firmenname')).toHaveValue('Esterbauer')
  })

  it('number ranges that failed to load do not stay at „Lädt …“', async () => {
    fakeApi(() => serverError())
    renderInTab(<SettingsPage section="numbers" />, admin())
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Nummernkreise konnten nicht geladen werden.')
  })

  it('a first setup without company data starts with an empty form', async () => {
    fakeApi(() => json({ error: 'company_not_configured', message: 'fehlt' }, 404))
    renderInTab(<SettingsPage section="company" />, admin())
    expect(await screen.findByLabelText('Firmenname')).toHaveValue('')
  })
})
