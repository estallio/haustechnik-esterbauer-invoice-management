import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Slot } from 'radix-ui'

// Buttons of the design (modern.css: .btn, .btn-p, .btn-g, .btn-s, .ib, .btn-d, .btn-dp). No pointer cursor.
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border whitespace-nowrap outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-brand/20 focus-visible:border-brand disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'border-line-2 bg-white text-ink hover:bg-hover',
        outline: 'border-line-2 bg-white text-ink hover:bg-hover',
        primary: 'border-brand-strong bg-brand-strong font-semibold text-white hover:bg-brand-deep hover:border-brand-deep',
        ghost: 'border-transparent bg-transparent text-ink-2 hover:bg-hover',
        secondary: 'border-transparent bg-muted-bg text-ink hover:bg-hover',
        destructive: 'border-danger bg-danger font-semibold text-white hover:bg-danger/90',
        'destructive-ghost': 'border-transparent bg-transparent text-danger hover:bg-danger-soft',
        link: 'border-transparent bg-transparent p-0 text-brand-strong hover:text-brand-deep',
      },
      size: {
        default: 'h-8 px-3',
        sm: 'h-7 px-2.5 text-sm',
        lg: 'h-10 px-4',
        icon: 'size-8 p-0',
        'icon-sm': 'size-7 p-0',
        'icon-xs': "size-5 rounded-sm p-0 [&_svg:not([class*='size-'])]:size-3.5",
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
