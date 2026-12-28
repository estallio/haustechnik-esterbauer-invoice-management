import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import type { DocumentSummary, StoredDocument } from '@/api/types'
import { storedDocument } from '@/features/editor/fixtures'
import { formatMoney } from '@/lib/format'
import { ContextPane } from '@/shell/ContextPane'
import { fakeApi, page, renderInTab, serverError } from '@/testKit'
import { workspaceStore } from '@/workspace/store'
import { uiStore } from '@/workspace/ui'
import { DocumentsPage } from './DocumentsPage'

vi.mock('@/features/assistant/AssistantPanel', () => ({ AssistantPanel: () => null }))

const summary = (id: string, netCents = 1000, extra: Partial<StoredDocument> = {}) =>
  ({
    ...storedDocument({
      id,
      number: `N-${id}`,
      totals: { positionsSumCents: netCents, discountCents: 0, netCents, vatCents: 0, grossCents: netCents },
    }),
    changedAfterIssue: false,
    ...extra,
  }) as unknown as DocumentSummary

/** The main list; the „Zu erledigen“ lists (with a status) are empty. */
const isMainList = (url: URL) => url.pathname === '/api/documents' && !url.searchParams.has('status')
const box = (id: string) => screen.findByRole('checkbox', { name: `N-${id} auswählen` })
const currentRow = () => document.querySelector('tr.cur')?.getAttribute('data-doc-id')

beforeEach(() => {
  workspaceStore.getState().reset()
  uiStore.setState({ selection: {}, contextTab: 'details' })
})
afterEach(() => vi.unstubAllGlobals())

describe('keyboard in the list', () => {
  it('Space on a checkbox ticks its own row only; the list keys still work on the list', async () => {
    fakeApi(({ url }) => (isMainList(url) ? page(['a', 'b', 'c'].map((id) => summary(id))) : undefined))
    renderInTab(<DocumentsPage filter={{}} />)
    const user = userEvent.setup()
    await user.click((await box('a')).closest('tr')!)
    ;(await box('c')).focus()
    await user.keyboard(' ')
    expect(await box('a')).not.toBeChecked()
    expect(await box('c')).toBeChecked()
    screen.getByRole('table', { name: 'Angebote und Rechnungen' }).focus()
    await user.keyboard('{ArrowUp} ')
    expect(currentRow()).toBe('b')
    expect(await box('b')).toBeChecked()
  })

  it('keys in the context menu do not move the current row', async () => {
    fakeApi(({ url }) => (isMainList(url) ? page(['a', 'b', 'c'].map((id) => summary(id))) : undefined))
    renderInTab(<DocumentsPage filter={{}} />)
    const user = userEvent.setup()
    await user.pointer({ keys: '[MouseRight]', target: (await box('a')).closest('tr')! })
    await screen.findByRole('menu')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(currentRow()).toBe('a')
  })
})

describe('loading', () => {
  it('a failed list is not „Noch keine Belege“ and can be loaded again', async () => {
    let fail = true
    fakeApi(({ url }) => (isMainList(url) ? (fail ? serverError() : page([summary('a')])) : undefined))
    renderInTab(<DocumentsPage filter={{}} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Die Belege konnten nicht geladen werden.')
    expect(screen.queryByText(/Noch keine Belege|0 Belege/)).toBeNull()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(await box('a')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('the same for „Zu erledigen“, which is made of several lists', async () => {
    let fail = true
    fakeApi(({ url }) => {
      if (url.searchParams.get('status') !== 'ACCEPTED') return undefined
      return fail ? serverError() : page([summary('t', 1000, { status: 'ACCEPTED' })])
    })
    renderInTab(<DocumentsPage filter={{ view: 'todo' }} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen' }))
    expect(await box('t')).toBeInTheDocument()
  })

  it('certain documents (ids) are found on later pages as well', async () => {
    const { requests } = fakeApi(({ url }) => {
      if (!isMainList(url)) return undefined
      const offset = Number(url.searchParams.get('offset'))
      return page(
        offset === 0 ? Array.from({ length: 200 }, (_, i) => summary(`x${i}`)) : [summary(offset === 200 ? 'old' : 'older')],
        600,
        offset,
      )
    })
    renderInTab(<DocumentsPage filter={{ ids: ['x1', 'old'] }} />)
    expect(await box('old')).toBeInTheDocument()
    expect(screen.getAllByRole('checkbox', { name: /^N-/ })).toHaveLength(2)
    expect(screen.getByText('2 Belege')).toBeInTheDocument()
    // both found: no further page
    expect(requests.filter((r) => /offset=\d/.test(r) && !r.includes('status'))).toHaveLength(2)
  })
})

it('the selection summary follows changed sums', async () => {
  let net = 1000
  fakeApi(({ url }) => (isMainList(url) ? page([summary('a', net), summary('b', 500)]) : undefined))
  const { client } = renderInTab(
    <>
      <DocumentsPage filter={{}} />
      <ContextPane />
    </>,
  )
  const user = userEvent.setup()
  await user.click(await box('a'))
  await user.click(await box('b'))
  const pane = screen.getByRole('complementary', { name: 'Kontextbereich' })
  const money = (cents: number) => formatMoney(cents).replace(/\u00a0/g, ' ')
  expect(pane).toHaveTextContent(money(1500))
  net = 9000
  await client.invalidateQueries({ queryKey: qk.documents.all })
  await waitFor(() => expect(pane).toHaveTextContent(money(9500)))
})
