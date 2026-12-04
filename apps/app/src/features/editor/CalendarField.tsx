// Date fields with a calendar next to the typed input: typing stays the main way (`TT.MM.JJJJ`, live commit), the
// calendar button (or Alt+↓ in the field) opens a month view to pick instead. A pick commits like a typed date.
import type { ServicePeriod } from '@hte/shared'
import { CalendarDays } from 'lucide-react'
import { useRef, useState } from 'react'
import { DayPicker } from 'react-day-picker'
import type { DateRange } from 'react-day-picker'
import { de } from 'react-day-picker/locale'
import 'react-day-picker/style.css'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { ParsedField } from './fields'
import type { ParsedFieldProps } from './fields'

/** `YYYY-MM-DD` ↔ local `Date` (no time zone shifts). */
export function isoToDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y!, m! - 1, d!)
}
export function dateToIso(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** How a field's value maps to the calendar. */
export type CalendarSpec<T> =
  | { mode: 'single'; selected: (value: T) => string | null; pick: (iso: string) => T; clear?: T }
  | { mode: 'range'; selected: (value: T) => { from: string; to: string } | null; pick: (from: string, to: string) => T; clear?: T }

export const dateCalendar: CalendarSpec<string> = { mode: 'single', selected: (iso) => iso, pick: (iso) => iso }
export const optionalDateCalendar: CalendarSpec<string | null> = {
  mode: 'single',
  selected: (iso) => iso,
  pick: (iso) => iso,
  clear: null,
}
/** One click = a single day, a second click = the range (in either order); free text is kept until a pick. */
export const servicePeriodCalendar: CalendarSpec<ServicePeriod | null> = {
  mode: 'range',
  selected: (period) => (period?.kind === 'DATE' ? { from: period.date, to: period.date } : period?.kind === 'RANGE' ? period : null),
  pick: (from, to) => (from === to ? { kind: 'DATE', date: from } : { kind: 'RANGE', from, to }),
  clear: null,
}

export function CalendarField<T>({ calendar, ...field }: ParsedFieldProps<T> & { calendar: CalendarSpec<T> }) {
  const [open, setOpen] = useState(false)
  /** Range mode: the first day clicked, waiting for the second. */
  const [start, setStart] = useState<string | null>(null)
  /** Range mode: the day under the mouse (or keyboard focus) while waiting for the second click – shown as the range. */
  const [hover, setHover] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  /** Closed by a click elsewhere: focus stays where that click went. */
  const clickedOutside = useRef(false)
  const { value, onCommit, disabled } = field

  const openCalendar = (next: boolean) => {
    if (next) clickedOutside.current = false
    setStart(null)
    setHover(null)
    setOpen(next)
  }
  const commit = (next: T, close: boolean) => {
    onCommit(next)
    if (close) openCalendar(false)
  }

  const current = calendar.mode === 'single' ? calendar.selected(value) : calendar.selected(value)?.from
  const defaultMonth = isoToDate(start ?? current ?? dateToIso(new Date()))
  const common = {
    locale: de,
    weekStartsOn: 1 as const,
    showOutsideDays: true,
    fixedWeeks: true,
    defaultMonth,
    autoFocus: true,
    className: 'cal',
  }

  return (
    <Popover open={open} onOpenChange={openCalendar}>
      <PopoverAnchor asChild>
        <div className="relative min-w-0">
          <ParsedField
            {...field}
            ref={input}
            className={cn(field.className, 'pr-8')}
            onKeyDown={(e) => {
              if (e.altKey && e.key === 'ArrowDown' && !disabled) {
                e.preventDefault()
                openCalendar(true)
              }
              field.onKeyDown?.(e)
            }}
          />
          <PopoverTrigger asChild>
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              aria-label="Kalender öffnen"
              title="Kalender (Alt+↓)"
              aria-expanded={open}
              className="absolute top-1/2 right-1 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 hover:bg-muted-bg hover:text-ink disabled:opacity-40"
            >
              <CalendarDays className="size-4" aria-hidden="true" />
            </button>
          </PopoverTrigger>
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="end"
        className="w-auto rounded-lg border-line-2 bg-white p-2 shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
        // the calendar focuses its selected day itself; closing goes back to the typed field
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={() => {
          clickedOutside.current = true
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          if (!clickedOutside.current) input.current?.focus()
        }}
      >
        {calendar.mode === 'single' ? (
          <DayPicker
            {...common}
            mode="single"
            required
            selected={current ? isoToDate(current) : undefined}
            onSelect={(_, day) => commit(calendar.pick(dateToIso(day)), true)}
          />
        ) : (
          <DayPicker
            {...common}
            mode="range"
            selected={rangeShown(start, hover, calendar.selected(value))}
            onDayMouseEnter={(day) => setHover(dateToIso(day))}
            onDayMouseLeave={() => setHover(null)}
            onDayFocus={(day) => setHover(dateToIso(day))}
            onSelect={(_, day) => {
              const iso = dateToIso(day)
              if (start === null) {
                setStart(iso)
                commit(calendar.pick(iso, iso), false)
              } else {
                const [from, to] = start <= iso ? [start, iso] : [iso, start]
                commit(calendar.pick(from, to), true)
              }
            }}
          />
        )}
        {/* as wide as the calendar, never wider: a changing hint must not move the days under the mouse */}
        <div className="flex w-0 min-w-full items-center justify-between gap-2 border-t border-line px-1 pt-2 text-[12.5px] leading-tight">
          <span className="min-w-0 text-ink-3">{calendar.mode === 'range' && start ? 'Bis wann?' : ''}</span>
          <span className="flex flex-none gap-1">
            {calendar.clear !== undefined && (
              <button
                type="button"
                className="rounded-md px-2 py-1 text-ink-2 hover:bg-muted-bg"
                onClick={() => commit(calendar.clear as T, true)}
              >
                Leeren
              </button>
            )}
            <button
              type="button"
              className="rounded-md px-2 py-1 font-semibold text-brand-strong hover:bg-brand-soft"
              onClick={() => {
                const today = dateToIso(new Date())
                commit(calendar.mode === 'single' ? calendar.pick(today) : calendar.pick(today, today), true)
              }}
            >
              Heute
            </button>
          </span>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function rangeShown(start: string | null, hover: string | null, range: { from: string; to: string } | null): DateRange | undefined {
  if (start && hover) {
    const [from, to] = start <= hover ? [start, hover] : [hover, start]
    return { from: isoToDate(from), to: isoToDate(to) }
  }
  if (start) return { from: isoToDate(start), to: undefined }
  return range ? { from: isoToDate(range.from), to: isoToDate(range.to) } : undefined
}
