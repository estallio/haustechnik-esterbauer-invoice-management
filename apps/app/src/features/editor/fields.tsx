// Inline fields of the editor: numbers in German format (live commit while typing), dates `TT.MM.JJJJ`, service period.
import { MAX_DISCOUNT_PERCENT, MAX_QUANTITY, MAX_UNIT_PRICE_CENTS, formatDate, parseDate } from '@hte/shared'
import type { ServicePeriod } from '@hte/shared'
import { toast } from 'sonner'
import { useLayoutEffect, useRef, useState } from 'react'
import type { InputHTMLAttributes, KeyboardEvent, ReactNode, Ref } from 'react'
import { formatMoneyInput, formatPercent, formatQuantity, parseMoneyCents, parseRounded } from '@/lib/numbers'
import { cn } from '@/lib/utils'

type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'defaultValue'>

export interface ParsedFieldProps<T> extends InputProps {
  value: T
  format: (value: T) => string
  /** `undefined` = invalid input (not committed). */
  parse: (text: string) => T | undefined
  onCommit: (value: T) => void
  /** Shown instead of the formatted value while the field is not focused. */
  display?: (value: T) => string
  /** What a valid input looks like – shown when the input is invalid (tooltip while typing, toast when leaving). */
  hint?: string
  ref?: Ref<HTMLInputElement>
}

/**
 * Text field for a parsed value: commits every valid keystroke (live totals), keeps the typed text while focused. A
 * change of `value` from outside while focused (undo, redo) replaces the typed text. Leaving the field with an invalid
 * input restores the value from before and says so (nothing is silently cut off).
 */
export function ParsedField<T>({
  value,
  format,
  parse,
  onCommit,
  display,
  hint,
  className,
  onFocus,
  onBlur,
  onKeyDown,
  onMouseUp,
  ref,
  ...rest
}: ParsedFieldProps<T>) {
  const [text, setText] = useState<string | null>(null)
  const [initial, setInitial] = useState<T>(value)
  /** The value the typed text stands for (last commit); anything else in `value` came from outside. */
  const [shown, setShown] = useState<T>(value)
  const selectOnFocus = useRef<HTMLInputElement | null>(null)
  const keepSelection = useRef(false)
  const editing = text !== null
  if (editing && format(value) !== format(shown)) {
    setShown(value)
    setText(format(value))
  }
  const invalid = editing && parse(text) === undefined

  // Select everything right after focusing, before the next key arrives (a key typed right after Tab must not be
  // selected and replaced). Runs after the focused text is rendered, so React's value update can't undo it.
  useLayoutEffect(() => {
    const input = selectOnFocus.current
    selectOnFocus.current = null
    if (input && document.activeElement === input) input.select()
  }, [text])

  return (
    <input
      ref={ref}
      {...rest}
      className={className}
      value={editing ? text : (display ?? format)(value)}
      aria-invalid={invalid || rest['aria-invalid'] || undefined}
      title={invalid && hint ? hint : rest.title}
      onFocus={(e) => {
        const focusedText = format(value)
        setText(focusedText)
        setShown(value)
        setInitial(value)
        selectOnFocus.current = e.currentTarget
        keepSelection.current = true
        // Same text as shown: React won't touch the value, so selecting now is safe.
        if (e.currentTarget.value === focusedText) e.currentTarget.select()
        onFocus?.(e)
      }}
      onMouseUp={(e) => {
        // The click that focused the field would otherwise put the caret where it was clicked.
        if (keepSelection.current) e.preventDefault()
        keepSelection.current = false
        onMouseUp?.(e)
      }}
      onChange={(e) => {
        keepSelection.current = false
        setText(e.target.value)
        const parsed = parse(e.target.value)
        if (parsed !== undefined) {
          setShown(parsed)
          onCommit(parsed)
        }
      }}
      onBlur={(e) => {
        if (text !== null && parse(text) === undefined) {
          onCommit(initial)
          const label = rest['aria-label'] ?? 'Eingabe'
          toast.error(`${label}: „${text}“ wurde nicht übernommen.`, { id: 'field-invalid', description: hint })
        }
        setText(null)
        keepSelection.current = false
        onBlur?.(e)
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        keepSelection.current = false
        if (e.key === 'Escape' && editing) {
          onCommit(initial)
          setShown(initial)
          setText(format(initial))
        } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.currentTarget.blur()
        }
        onKeyDown?.(e)
      }}
    />
  )
}

const inRange = (value: number | null, max: number) => (value === null || Math.abs(value) > max ? undefined : value)
/** Discounts: 0 … max, never negative (a surcharge is a higher price, not a negative discount). */
const discountRange = (value: number | null, max: number) => (value === null || value < 0 || value > max ? undefined : value)

export const moneyField = {
  format: formatMoneyInput,
  parse: (text: string) => (text.trim() === '' ? 0 : inRange(parseMoneyCents(text), MAX_UNIT_PRICE_CENTS)),
  hint: 'Betrag wie 1.234,56 eingeben.',
}
export const quantityField = {
  format: formatQuantity,
  parse: (text: string) => inRange(parseRounded(text, 3), MAX_QUANTITY),
  hint: 'Menge wie 2,5 eingeben (höchstens 3 Nachkommastellen).',
}
export const percentField = {
  format: formatPercent,
  parse: (text: string) => (text.trim() === '' ? 0 : discountRange(parseRounded(text, 2), MAX_DISCOUNT_PERCENT)),
  hint: 'Rabatt von 0 bis 100 % eingeben – keine negativen Werte (einen Aufschlag bitte über den Einzelpreis).',
}
/** Optional money (purchase price): empty = unknown. */
export const optionalMoneyField = {
  format: (cents: number | null) => (cents === null ? '' : formatMoneyInput(cents)),
  parse: (text: string): number | null | undefined => (text.trim() === '' ? null : inRange(parseMoneyCents(text), MAX_UNIT_PRICE_CENTS)),
  hint: 'Betrag wie 1.234,56 eingeben oder leer lassen.',
}
export const optionalPercentField = {
  format: (p: number | null) => (p === null ? '' : formatPercent(p)),
  parse: (text: string): number | null | undefined => (text.trim() === '' ? null : inRange(parseRounded(text, 2), 1000)),
  hint: 'Prozentwert wie 45 eingeben oder leer lassen.',
}

/** Calendar date as `TT.MM.JJJJ`. */
export const dateField = {
  format: (iso: string) => formatDate(iso),
  parse: (text: string) => parseDate(text) ?? undefined,
  hint: 'Datum als TT.MM.JJJJ eingeben.',
}
export const optionalDateField = {
  format: (iso: string | null) => (iso ? formatDate(iso) : ''),
  parse: (text: string): string | null | undefined => (text.trim() === '' ? null : (parseDate(text) ?? undefined)),
  hint: 'Datum als TT.MM.JJJJ eingeben oder leer lassen.',
}

/** Service period: „12.03.2027“, „12.03.2027 – 30.04.2027“ or free text („KW 16–18/2027“). */
export function formatServicePeriod(period: ServicePeriod | null): string {
  if (!period) return ''
  switch (period.kind) {
    case 'DATE':
      return formatDate(period.date)
    case 'RANGE':
      return `${formatDate(period.from)} – ${formatDate(period.to)}`
    case 'TEXT':
      return period.text
  }
}

export function parseServicePeriod(text: string): ServicePeriod | null {
  const t = text.trim()
  if (!t) return null
  const single = parseDate(t)
  if (single) return { kind: 'DATE', date: single }
  const parts = t.split(/\s*[–—-]\s*|\s+bis\s+/)
  if (parts.length === 2) {
    const from = parseDate(parts[0]!)
    const to = parseDate(parts[1]!)
    if (from && to && from <= to) return { kind: 'RANGE', from, to }
  }
  return { kind: 'TEXT', text: t }
}

export const servicePeriodField = { format: formatServicePeriod, parse: parseServicePeriod }

/** Label + control (header fields). */
export function Field({
  label,
  htmlFor,
  children,
  className,
}: {
  label: string
  htmlFor?: string
  children: ReactNode
  className?: string
}) {
  return (
    <div className={cn('fld', className)}>
      {htmlFor ? (
        <label className="lbl" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="lbl">{label}</span>
      )}
      {children}
    </div>
  )
}
