// Inline fields of the editor: numbers in German format (live commit while typing), dates `TT.MM.JJJJ`, service period.
import { MAX_DISCOUNT_PERCENT, MAX_QUANTITY, MAX_UNIT_PRICE_CENTS, formatDate, parseDate } from '@hte/shared'
import type { ServicePeriod } from '@hte/shared'
import { useState } from 'react'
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
  ref?: Ref<HTMLInputElement>
}

/** Text field for a parsed value: commits every valid keystroke (live totals), keeps the typed text while focused. */
export function ParsedField<T>({
  value,
  format,
  parse,
  onCommit,
  display,
  className,
  onFocus,
  onBlur,
  onKeyDown,
  ref,
  ...rest
}: ParsedFieldProps<T>) {
  const [text, setText] = useState<string | null>(null)
  const [initial, setInitial] = useState<T>(value)
  const editing = text !== null
  const invalid = editing && parse(text) === undefined
  return (
    <input
      ref={ref}
      {...rest}
      className={className}
      value={editing ? text : (display ?? format)(value)}
      aria-invalid={invalid || rest['aria-invalid'] || undefined}
      onFocus={(e) => {
        setText(format(value))
        setInitial(value)
        onFocus?.(e)
        const target = e.currentTarget
        requestAnimationFrame(() => {
          if (document.activeElement === target) target.select()
        })
      }}
      onChange={(e) => {
        setText(e.target.value)
        const parsed = parse(e.target.value)
        if (parsed !== undefined) onCommit(parsed)
      }}
      onBlur={(e) => {
        setText(null)
        onBlur?.(e)
      }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Escape' && editing) {
          onCommit(initial)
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

export const moneyField = {
  format: formatMoneyInput,
  parse: (text: string) => (text.trim() === '' ? 0 : inRange(parseMoneyCents(text), MAX_UNIT_PRICE_CENTS)),
}
export const quantityField = {
  format: formatQuantity,
  parse: (text: string) => inRange(parseRounded(text, 3), MAX_QUANTITY),
}
export const percentField = {
  format: formatPercent,
  parse: (text: string) => (text.trim() === '' ? 0 : inRange(parseRounded(text, 2), MAX_DISCOUNT_PERCENT)),
}
/** Optional money (purchase price): empty = unknown. */
export const optionalMoneyField = {
  format: (cents: number | null) => (cents === null ? '' : formatMoneyInput(cents)),
  parse: (text: string): number | null | undefined => (text.trim() === '' ? null : inRange(parseMoneyCents(text), MAX_UNIT_PRICE_CENTS)),
}
export const optionalPercentField = {
  format: (p: number | null) => (p === null ? '' : formatPercent(p)),
  parse: (text: string): number | null | undefined => (text.trim() === '' ? null : inRange(parseRounded(text, 2), 1000)),
}

/** Calendar date as `TT.MM.JJJJ`. */
export const dateField = {
  format: (iso: string) => formatDate(iso),
  parse: (text: string) => parseDate(text) ?? undefined,
}
export const optionalDateField = {
  format: (iso: string | null) => (iso ? formatDate(iso) : ''),
  parse: (text: string): string | null | undefined => (text.trim() === '' ? null : (parseDate(text) ?? undefined)),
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
