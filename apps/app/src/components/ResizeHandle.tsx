// Vertical divider that resizes the pane next to it (navigation, tab groups, context pane): drag with the mouse,
// arrow keys when focused, double click restores the default. The divider is a 1 px line with a wider grab area and
// the `col-resize` cursor (no pointer cursor).
import { useRef } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { cn } from '@/lib/utils'

export interface ResizeHandleProps {
  /** „Breite der Navigation ändern“ */
  label: string
  value: number
  min: number
  max: number
  /** Value change per pixel of mouse movement to the right (negative: the pane is on the right of the divider). */
  perPixel: number | (() => number)
  /** Value change per arrow key press. */
  step: number
  onChange(value: number): void
  /** Double click. */
  onReset?(): void
  /** Called when a drag starts. */
  onStart?(): void
  /** Called once when a drag ends (e.g. to collapse a pane dragged below its minimum). */
  onRelease?(value: number): void
  className?: string
}

export function ResizeHandle({
  label,
  value,
  min,
  max,
  perPixel,
  step,
  onChange,
  onReset,
  onStart,
  onRelease,
  className,
}: ResizeHandleProps) {
  const drag = useRef<{ x: number; value: number; factor: number; last: number } | null>(null)

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, value, factor: typeof perPixel === 'function' ? perPixel() : perPixel, last: value }
    // While resizing: the col-resize cursor everywhere, no text selection, iframes (PDF preview) don't swallow events.
    document.documentElement.classList.add('resizing')
    onStart?.()
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    d.last = d.value + (e.clientX - d.x) * d.factor
    onChange(d.last)
  }
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    document.documentElement.classList.remove('resizing')
    onRelease?.(d.last)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const direction = (typeof perPixel === 'function' ? perPixel() : perPixel) < 0 ? -1 : 1
    let next: number | null = null
    if (e.key === 'ArrowLeft') next = value - step * direction
    else if (e.key === 'ArrowRight') next = value + step * direction
    else if (e.key === 'Home') next = min
    else if (e.key === 'End') next = max
    if (next === null) return
    e.preventDefault()
    onChange(Math.min(max, Math.max(min, next)))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={Math.round(min * 100) / 100}
      aria-valuemax={Math.round(max * 100) / 100}
      aria-valuenow={Math.round(value * 100) / 100}
      tabIndex={0}
      title={`${label} (ziehen, Doppelklick: Standard)`}
      className={cn('resizer', className)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  )
}
