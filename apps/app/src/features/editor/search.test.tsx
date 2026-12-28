// Enter in the searching fields of the editor (customer, title of a new line) never takes a row of an earlier result.
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DocumentItem } from '@hte/shared'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeApi, page, renderInTab } from '@/testKit'
import { EditorContext, EditorLiveContext, useEditor } from './context'
import { EditorController, useEditorState } from './editorStore'
import { result, storedDocument } from './fixtures'
import { HeaderFields } from './HeaderFields'
import { LineTitle } from './LineTitle'
import { useLiveView } from './live'
import { newPosition } from './model'

function renderEditor(ui: ReactNode, items: DocumentItem[] = []) {
  const doc = storedDocument({}, items)
  const editor = new EditorController(result(doc), { patch: vi.fn(), load: vi.fn(), autosaveMs: 600_000 })
  const Live = () => <EditorLiveContext.Provider value={useLiveView(editor)}>{ui}</EditorLiveContext.Provider>
  renderInTab(
    <EditorContext.Provider value={editor}>
      <Live />
    </EditorContext.Provider>,
  )
  return editor
}

/** Title field of the first line. */
function FirstTitle() {
  const line = useEditorState(useEditor(), (s) => s.draft.items[0]!)
  return line.type === 'POSITION' ? <LineTitle line={line} kind="position" readOnly={false} /> : null
}

/** Answers of the API that wait until `release()`. */
function gate() {
  let release!: () => void
  const opened = new Promise<void>((resolve) => (release = resolve))
  return { opened, release: () => act(async () => release()) }
}

afterEach(() => vi.unstubAllGlobals())

describe('customer search', () => {
  const customer = (id: string, name: string) => ({ id, name, address: '', uid: null, customerNumber: id, isBusiness: false })

  it('ignores Enter until the result belongs to the typed text', async () => {
    const huber = gate()
    fakeApi(async ({ url }) => {
      if (url.pathname !== '/api/customers') return undefined
      if (url.searchParams.get('q') !== 'Huber') return page([customer('K1', 'Aigner'), customer('K2', 'Huber GmbH')])
      await huber.opened
      return page([customer('K2', 'Huber GmbH')])
    })
    const editor = renderEditor(<HeaderFields readOnly={false} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^Kunde:/ }))
    await screen.findByText('Aigner')
    await user.type(screen.getByLabelText('Kunden suchen'), 'Huber{Enter}')
    // Also after the typing pause, while the old rows are still shown.
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)))
    await user.keyboard('{Enter}')
    expect(editor.state.draft.customerId).toBeNull()
    await huber.release()
    await waitFor(() => expect(screen.queryByText('Aigner')).toBeNull())
    await user.keyboard('{Enter}')
    expect(editor.state.draft.customerId).toBe('K2')
  })

  it('„Neuen Kunden anlegen“ can be chosen right away', async () => {
    fakeApi(({ url }) => (url.searchParams.get('q') ? new Promise(() => {}) : page([customer('K1', 'Aigner')])))
    renderEditor(<HeaderFields readOnly={false} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: /^Kunde:/ }))
    await screen.findByText('Aigner')
    await user.type(screen.getByLabelText('Kunden suchen'), 'Neu{ArrowDown}{Enter}')
    expect(await screen.findByLabelText('Name')).toHaveValue('Neu')
  })
})

describe('article search in a new line', () => {
  it('ignores Enter until the result belongs to the typed text', async () => {
    const hit = (title: string, cents: number) => ({
      itemId: title,
      documentId: 'other',
      documentNumber: '2026-001',
      customerName: 'Berger',
      title,
      unitPriceCents: cents,
      quantity: 1,
      unit: 'PIECES',
    })
    const source = (title: string) => ({ ...newPosition({ title, unitPriceCents: 100 }), id: title })
    const wcs = gate()
    fakeApi(async ({ url }) => {
      if (url.pathname === '/api/documents/other')
        return new Response(JSON.stringify(result(storedDocument({}, [source('Wand-WC'), source('Wandhalter')]))), {
          headers: { 'content-type': 'application/json' },
        })
      if (url.pathname !== '/api/items/search') return undefined
      if (url.searchParams.get('q') === 'Wand') return page([hit('Wandhalter', 100)])
      await wcs.opened
      return page([hit('Wand-WC', 100)])
    })
    const editor = renderEditor(<FirstTitle />, [newPosition({ title: '' })])
    const user = userEvent.setup()
    const title = () => (editor.state.draft.items[0] as { title: string }).title
    const price = () => (editor.state.draft.items[0] as { unitPriceCents: number }).unitPriceCents
    await user.type(screen.getByLabelText('Bezeichnung'), 'Wand')
    await screen.findByText('Wandhalter')
    await user.type(screen.getByLabelText('Bezeichnung'), '-WC{Enter}')
    await act(() => new Promise((resolve) => setTimeout(resolve, 350)))
    await user.keyboard('{Enter}')
    expect(title()).toBe('Wand-WC')
    expect(price()).toBe(0)
    await wcs.release()
    await waitFor(() => expect(screen.queryByText('Wandhalter')).toBeNull())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(price()).toBe(100))
    expect(title()).toBe('Wand-WC')
  })
})
