// Scrolling area of a page: the page header (title, actions, fields) scrolls away with the content, so the content gets
// the height; the child marked `data-sticky` (command bar, tabs) stays on top. Its height is published as `--sticky-top`
// so table headers (`.list th`, `.pg.h`) stick right below it and scrolled-to rows do not end up under it.
import { useCallback, useRef } from 'react'
import type { HTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export const PAGE_SCROLL_CLASS = 'page-scroll min-h-0 flex-1 overflow-auto'

/** Ref for a page's scrolling element (class `PAGE_SCROLL_CLASS`): keeps `--sticky-top` in step with the sticky bar. */
export function usePageScroll<T extends HTMLElement = HTMLDivElement>() {
  const observer = useRef<ResizeObserver | null>(null)
  return useCallback((el: T | null) => {
    observer.current?.disconnect()
    observer.current = null
    const bar = el?.querySelector<HTMLElement>(':scope > [data-sticky]')
    if (!el || !bar) return
    const set = () => el.style.setProperty('--sticky-top', `${bar.offsetHeight}px`)
    set()
    if (typeof ResizeObserver === 'undefined') return
    observer.current = new ResizeObserver(set)
    observer.current.observe(bar)
  }, [])
}

export function PageScroll({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = usePageScroll()
  return (
    <div ref={ref} className={cn(PAGE_SCROLL_CLASS, className)} {...rest}>
      {children}
    </div>
  )
}
