import * as React from 'react'
import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-[34px] w-full min-w-0 rounded-md border border-line-2 bg-white px-2.5 text-[13.5px] text-ink transition-[color,box-shadow] outline-none selection:bg-brand-soft file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-ink-3 disabled:bg-side disabled:text-ink-3',
        'focus-visible:border-brand focus-visible:ring-[3px] focus-visible:ring-brand/20 focus-visible:outline-none',
        'aria-invalid:border-danger aria-invalid:ring-[3px] aria-invalid:ring-danger/12',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
