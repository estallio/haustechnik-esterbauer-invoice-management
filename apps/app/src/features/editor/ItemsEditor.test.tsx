import { calculateDocumentTotals, formatMoney } from '@hte/shared'
import type { DocumentItem } from '@hte/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { qk } from '@/api/queries'
import { TooltipProvider } from '@/components/ui/tooltip'
import { EditorContext, EditorLiveContext, useEditor } from './context'
import { EditorController } from './editorStore'
import { result, storedDocument } from './fixtures'
import { ItemsEditor } from './ItemsEditor'
import { TotalsBar } from './Discounts'
import { useLiveView } from './live'

const items: DocumentItem[] = [
  { id: 'g1', type: 'GROUP', title: 'Bad' },
  {
    id: 'p1',
    type: 'POSITION',
    title: 'Wand-WC',
    text: 'spülrandlos',
    quantity: 2,
    unit: 'PIECES',
    unitPriceCents: 42_000,
    discountPercent: 10,
    alternatives: [{ id: 'a1', title: 'Dusch-WC', text: '', quantity: 2, unit: 'PIECES', unitPriceCents: 129_000, discountPercent: 0 }],
  },
  {
    id: 'p2',
    type: 'POSITION',
    title: 'Montage',
    text: '',
    quantity: 6,
    unit: 'HOURS',
    unitPriceCents: 7_800,
    discountPercent: 0,
    alternatives: [],
  },
]

/** Text as rendered (the money format uses a non-breaking space before €). */
const money = (cents: number, options?: { sign?: boolean }) => formatMoney(cents, options).replace(/\u00a0/g, ' ')

function Live() {
  const editor = useEditor()
  return (
    <EditorLiveContext.Provider value={useLiveView(editor)}>
      <ItemsEditor />
      <TotalsBar readOnly={false} />
    </EditorLiveContext.Provider>
  )
}

function View({ editor }: { editor: EditorController }) {
  return (
    <EditorContext.Provider value={editor}>
      <Live />
    </EditorContext.Provider>
  )
}

function setup(docItems: DocumentItem[] = items) {
  const doc = storedDocument({ discountPercent: 5 }, docItems)
  const patch = vi.fn(async () => result(doc))
  const editor = new EditorController(result(doc), { patch, load: async () => result(doc), autosaveMs: 60_000 })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(qk.settings.company, null)
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <View editor={editor} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  return { editor }
}

afterEach(() => vi.useRealTimers())

describe('ItemsEditor', () => {
  it('shows positions, alternatives, group sums and the live totals from the shared calculation', () => {
    setup()
    const totals = calculateDocumentTotals({ items, vatRate: 20, discountPercent: 5 })
    const table = screen.getByRole('table', { name: 'Positionen' })
    expect(
      within(table)
        .getAllByLabelText('Bezeichnung')
        .map((i) => (i as HTMLInputElement).value),
    ).toEqual(['Wand-WC', 'Montage'])
    expect(table).toHaveTextContent('Alternative A zu Position 1.1')
    expect(table).toHaveTextContent(`statt ${money(84_000)}`)
    // alternative: its own total first, the difference to the position below it (no „Zeile“ label)
    const alternative = totals.positions[0]!.alternatives[0]!
    expect(table).toHaveTextContent(`${money(alternative.lineTotalCents)}${money(alternative.differenceCents, { sign: true })}`)
    expect(table).not.toHaveTextContent(/Zeile \d/)
    expect(table).toHaveTextContent(`Summe Bad ${money(totals.groups[0]!.subtotalCents)}`)
    expect(screen.getByTestId('gross-total')).toHaveTextContent(money(totals.grossCents))
    expect(screen.getByRole('button', { name: 'Rabatt auf den Beleg' })).toHaveTextContent(money(-totals.documentDiscountCents))
  })

  it('recalculates while typing and undoes the change', async () => {
    const { editor } = setup()
    const quantity = screen.getAllByLabelText('Menge').at(-1)!
    fireEvent.focus(quantity)
    fireEvent.change(quantity, { target: { value: '10' } })
    const expected = calculateDocumentTotals({ ...editor.state.draft })
    expect(expected.positions[1]!.lineTotalCents).toBe(78_000)
    expect(screen.getByTestId('gross-total')).toHaveTextContent(money(expected.grossCents))
    expect(editor.state.dirty).toBe(true)
    act(() => editor.undo())
    expect(editor.state.dirty).toBe(false)
  })

  it('adds positions and groups with the buttons', async () => {
    const user = userEvent.setup()
    const { editor } = setup()
    await user.click(screen.getByRole('button', { name: 'Position' }))
    expect(screen.getAllByLabelText('Bezeichnung')).toHaveLength(3)
    expect(editor.state.draft.items.at(-1)).toMatchObject({ type: 'POSITION', title: '' })
    await user.click(screen.getByRole('button', { name: 'Gruppe' }))
    expect(editor.state.draft.items.filter((i) => i.type === 'GROUP')).toHaveLength(2)
    expect(screen.getByLabelText('Gruppe 2')).toBeInTheDocument()
  })

  it('offers a „+“ above the first row of a document without groups (in groups the group line comes first)', async () => {
    const user = userEvent.setup()
    const loose = items.filter((i) => i.type === 'POSITION')
    const { editor } = setup(loose)
    const plus = screen.getAllByRole('button', { name: 'Position hier einfügen' })
    expect(plus).toHaveLength(3)
    await user.click(plus[0]!)
    expect(editor.state.draft.items.map((i) => i.id).slice(1)).toEqual(['p1', 'p2'])
    expect(editor.state.draft.items[0]).toMatchObject({ type: 'POSITION', title: '' })
  })

  it('has no „+“ above the first group – the first one is below the group line', () => {
    setup()
    // after the group line and after each of the two positions
    expect(screen.getAllByRole('button', { name: 'Position hier einfügen' })).toHaveLength(3)
  })

  it('collapses a group to one line with its subtotal', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(screen.getByRole('button', { name: 'Gruppe zuklappen' }))
    expect(screen.queryAllByLabelText('Bezeichnung')).toHaveLength(0)
    expect(screen.getByRole('table', { name: 'Positionen' })).toHaveTextContent('2 Positionen · 1 Rabatt · 1 Alternative')
  })

  it('warns at a row without title once it is no longer being edited', async () => {
    const user = userEvent.setup()
    const { editor } = setup()
    await user.click(screen.getByRole('button', { name: 'Position' }))
    const table = screen.getByRole('table', { name: 'Positionen' })
    // the new, empty line is selected (typing): no warning yet
    expect(table).not.toHaveTextContent('Position 1.3 ist leer')
    act(() => editor.select('p2'))
    await vi.waitFor(() => expect(table).toHaveTextContent('Position 1.3 ist leer (keine Bezeichnung'))
  })

  it('pressing a drag handle does not select (and expand) the row – rows stay where they are while dragging', async () => {
    const user = userEvent.setup()
    const { editor } = setup()
    act(() => editor.select('p1'))
    const grip = screen.getByRole('button', { name: 'Position 1.2 verschieben (ziehen)' })
    fireEvent.mouseDown(grip)
    expect(editor.state.selectedId).toBe('p1')
    expect(screen.getAllByLabelText('Zusatztext')).toHaveLength(1)
    // a click without dragging still selects
    await user.click(grip)
    expect(editor.state.selectedId).toBe('p2')
  })
})
