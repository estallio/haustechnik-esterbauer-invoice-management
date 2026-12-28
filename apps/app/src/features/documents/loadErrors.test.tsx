// Panels of the context pane and the customer tab: a failed request must not look like „nothing there“.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CustomerSummary } from '@/features/customers/CustomerSummary'
import { SitesPanel } from '@/features/customers/SitesPanel'
import { fakeApi, json, page, renderInTab, serverError } from '@/testKit'
import { workspaceStore } from '@/workspace/store'
import { DocumentDetails } from './DocumentDetails'
import { DocumentFiles } from './DocumentFiles'

beforeEach(() => workspaceStore.getState().reset())
afterEach(() => vi.unstubAllGlobals())

const panels: [string, ReactNode, RegExp][] = [
  ['document files', <DocumentFiles documentId="d1" />, /Keine Dateien/],
  ['sites', <SitesPanel customerId="k1" />, /Noch keine Standorte/],
  ['document details', <DocumentDetails id="d1" showOpen />, /nicht gefunden/],
  ['customer summary', <CustomerSummary id="k1" />, /nicht gefunden/],
]

describe('load errors', () => {
  it.each(panels)('%s: says that loading failed and tries again', async (_name, panel, empty) => {
    const { requests } = fakeApi(() => serverError())
    renderInTab(panel)
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('konnte')
    expect(screen.queryByText(empty)).toBeNull()
    const before = requests.length
    await userEvent.click(screen.getAllByRole('button', { name: 'Erneut versuchen' })[0]!)
    await waitFor(() => expect(requests.length).toBeGreaterThan(before))
  })

  it.each(panels)('%s: really empty or deleted', async (name, panel, empty) => {
    fakeApi(() => (name.includes('files') || name === 'sites' ? page([]) : json({ error: 'not_found', message: 'weg' }, 404)))
    renderInTab(panel)
    expect(await screen.findByText(empty)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
