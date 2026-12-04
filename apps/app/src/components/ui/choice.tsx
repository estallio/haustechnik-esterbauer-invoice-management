// Selection in the app's look (instead of the browser's native <select>): a trigger styled by the caller (`inp` for form
// fields, `ed` in the position grid, Tailwind for small ones) and a list in the style of the app's menus. Keyboard as
// usual (Space/Enter/arrows open, type to jump). The empty value '' is allowed (Radix forbids it, so it is mapped).
import { Check, ChevronDown } from 'lucide-react'
import { Select as SelectPrimitive } from 'radix-ui'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

const EMPTY = '__empty__'
const toRadix = (value: string) => (value === '' ? EMPTY : value)
const fromRadix = (value: string) => (value === EMPTY ? '' : value)

export type ChoiceOption<T extends string = string> = { value: T; label: ReactNode }

export function Choice<T extends string = string>({
  value,
  onChange,
  options,
  className,
  id,
  disabled,
  title,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  contentClassName,
}: {
  value: T
  onChange: (value: T) => void
  options: readonly ChoiceOption<T>[]
  className?: string
  id?: string
  disabled?: boolean
  title?: string
  'aria-label'?: string
  'aria-invalid'?: boolean
  contentClassName?: string
}) {
  return (
    <SelectPrimitive.Root value={toRadix(value)} onValueChange={(v) => onChange(fromRadix(v) as T)} disabled={disabled}>
      <SelectPrimitive.Trigger
        id={id}
        title={title}
        aria-label={ariaLabel}
        aria-invalid={ariaInvalid}
        className={cn(
          'choice inline-flex min-w-0 cursor-default items-center justify-between gap-1.5 text-left outline-none disabled:opacity-60',
          className,
        )}
      >
        <span className="min-w-0 truncate">
          <SelectPrimitive.Value />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="size-3.5 flex-none text-ink-3" aria-hidden="true" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          align="start"
          className={cn(
            'z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-lg border border-line-2 bg-white text-[13px] text-ink shadow-[0_8px_24px_rgba(0,0,0,0.12)]',
            contentClassName,
          )}
        >
          <SelectPrimitive.Viewport className="p-1">
            {options.map((option) => (
              <SelectPrimitive.Item
                key={option.value}
                value={toRadix(option.value)}
                className="relative flex cursor-default items-center rounded-md py-1.5 pr-7 pl-2 outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted-bg data-[state=checked]:font-semibold"
              >
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="absolute right-2 inline-flex">
                  <Check className="size-3.5 text-brand" aria-hidden="true" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}
