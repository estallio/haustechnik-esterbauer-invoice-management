import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { moneyField, ParsedField, percentField } from './fields'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

let setFromOutside: (cents: number) => void = () => {}
const commits: number[] = []

function Money({ initial = 10_000 }: { initial?: number }) {
  const [value, setValue] = useState(initial)
  setFromOutside = setValue
  return (
    <>
      <input aria-label="davor" />
      <ParsedField
        aria-label="Einzelpreis"
        value={value}
        {...moneyField}
        onCommit={(v) => {
          commits.push(v)
          setValue(v)
        }}
      />
    </>
  )
}

function Discount() {
  const [value, setValue] = useState(0)
  return (
    <>
      <ParsedField aria-label="Rabatt in Prozent" value={value} {...percentField} onCommit={setValue} />
      <output>{value}</output>
    </>
  )
}

afterEach(() => {
  commits.length = 0
  vi.mocked(toast.error).mockClear()
})

describe('ParsedField', () => {
  it('shows the new value when it changes from outside while focused (undo with the focus in the field)', async () => {
    const user = userEvent.setup()
    render(<Money />)
    const field = screen.getByLabelText('Einzelpreis')
    await user.click(field)
    await user.keyboard('777')
    expect(field).toHaveValue('777')
    expect(commits.at(-1)).toBe(77_700)
    act(() => setFromOutside(10_000)) // Strg Z
    expect(field).toHaveValue('100,00')
    expect(field).toHaveFocus()
    // Typing goes on from the restored value, not from the stale text.
    await user.keyboard('{End}9')
    expect(field).toHaveValue('100,009')
    expect(commits.at(-1)).toBe(10_001)
  })

  it('keeps the typed text while typing (commits don’t reformat it)', async () => {
    const user = userEvent.setup()
    render(<Money />)
    const field = screen.getByLabelText('Einzelpreis')
    await user.click(field)
    await user.keyboard('12,5')
    expect(field).toHaveValue('12,5')
    expect(commits.at(-1)).toBe(1250)
  })

  it('selects everything on Tab synchronously – the first digit typed right away is not lost', async () => {
    const user = userEvent.setup()
    render(<Money />)
    await user.click(screen.getByLabelText('davor'))
    await user.tab()
    const field = screen.getByLabelText('Einzelpreis')
    expect(field).toHaveFocus()
    expect([(field as HTMLInputElement).selectionStart, (field as HTMLInputElement).selectionEnd]).toEqual([0, '100,00'.length])
    await user.keyboard('4711')
    expect(field).toHaveValue('4711')
    expect(commits.at(-1)).toBe(471_100)
  })

  it('leaving the field with an invalid input restores the old value and says so (no silent truncation)', async () => {
    const user = userEvent.setup()
    render(<Money />)
    const field = screen.getByLabelText('Einzelpreis')
    await user.click(field)
    await user.keyboard('1e3')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveAttribute('title', moneyField.hint)
    await user.tab()
    expect(field).toHaveValue('100,00')
    expect(commits.at(-1)).toBe(10_000)
    expect(toast.error).toHaveBeenCalledWith(
      'Einzelpreis: „1e3“ wurde nicht übernommen.',
      expect.objectContaining({ description: moneyField.hint }),
    )
  })

  it('rejects negative discounts with a hint', async () => {
    const user = userEvent.setup()
    render(<Discount />)
    const field = screen.getByLabelText('Rabatt in Prozent')
    await user.click(field)
    await user.keyboard('-5')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field.getAttribute('title')).toContain('0 bis')
    await user.tab()
    expect(screen.getByRole('status')).toHaveTextContent('0')
    expect(toast.error).toHaveBeenCalled()
    expect(percentField.parse('-5')).toBeUndefined()
    expect(percentField.parse('5')).toBe(5)
  })
})
