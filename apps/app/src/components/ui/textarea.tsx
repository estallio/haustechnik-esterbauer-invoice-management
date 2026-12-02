import * as React from 'react'
import { cn } from '@/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex min-h-16 w-full resize-none rounded-md border border-line-2 bg-white px-2.5 py-2 text-[13.5px] leading-normal text-ink outline-none placeholder:text-ink-3 focus-visible:border-brand focus-visible:ring-[3px] focus-visible:ring-brand/20 focus-visible:outline-none disabled:bg-side disabled:text-ink-3 aria-invalid:border-danger',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
