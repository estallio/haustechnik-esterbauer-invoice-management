// Pointer tracking for dragging lines in the positions editor (dnd-kit only starts the drag and shows the dragged
// copy). Rows are measured once at the start – nothing reflows while dragging – and the drop slot is computed from the
// pointer once per animation frame (with hysteresis, see dropSlots.ts). The drop line is an absolutely positioned
// overlay, so showing or moving it never changes the layout. Auto-scroll near the edges of the scroll pane is driven by
// the same frame loop (smooth, speed grows towards the edge).
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { allowedSlot, slotAt, slotBefore, slotLineY } from './dropSlots'
import type { SlotRow } from './dropSlots'

export type DragData = { type: 'position' } | { type: 'group'; groupId: string } | { type: 'alternative'; parentId: string }

export interface LineDrag {
  /** dnd-kit id of the dragged line (`grp:<id>` for groups). */
  id: string
  /** Id of the dragged item. */
  itemId: string
  data: DragData
}

/** The drop line, in px relative to the items table. */
export interface DropIndicator {
  y: number
  left: number
  right: number
}

/** Auto-scroll starts this close to the top/bottom edge of the scroll pane (px, at most 12 % of its height). */
const EDGE = 72
/** Fastest auto-scroll (px per ms) – right at or beyond the edge. */
const MAX_SPEED = 1.1

interface Session {
  drag: LineDrag
  rows: SlotRow[]
  /** Slot the line already sits in (dropping there changes nothing – no line). */
  origin: number
  slot: number | null
  left: number
  right: number
  pointerY: number
  scroller: HTMLElement
  carry: number
  last: number
  frame: number
  cleanup: () => void
}

function scrollParent(node: HTMLElement): HTMLElement {
  for (let el = node.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el)
    if (overflowY === 'auto' || overflowY === 'scroll') return el
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}

/** Rows the dragged line can be dropped between, in table coordinates; `origin` is the slot it comes from. */
export function measureRows(table: HTMLElement, drag: LineDrag): { rows: SlotRow[]; origin: number; left: number; right: number } {
  const base = table.getBoundingClientRect()
  const rows: SlotRow[] = []
  let origin = 0
  let left = 4
  let right = 4
  const row = (el: Element, id: string, kind: SlotRow['kind'], endEl: Element | null, midOfBlock = false) => {
    const r = el.getBoundingClientRect()
    const end = (endEl ?? el).getBoundingClientRect().bottom - base.top
    const top = r.top - base.top
    rows.push({ id, kind, top, end, mid: midOfBlock ? (top + end) / 2 : top + r.height / 2 })
  }
  const groupEnd = (id: string) => table.querySelector(`[data-group-end="${CSS.escape(id)}"]`)
  if (drag.data.type === 'alternative') {
    const alts = table.querySelectorAll(`[data-alt-of="${CSS.escape(drag.data.parentId)}"]`)
    alts.forEach((el) => {
      const id = el.getAttribute('data-drop-id')!
      if (id === drag.itemId) origin = rows.length
      else row(el, id, 'alternative', null, true)
    })
    const first = alts[0]?.getBoundingClientRect()
    if (first) {
      left = first.left - base.left
      right = base.right - first.right
    }
  } else if (drag.data.type === 'group') {
    table.querySelectorAll('[data-drop-row="group"]').forEach((el) => {
      const id = el.getAttribute('data-drop-id')!
      if (id === drag.itemId) origin = rows.length
      else row(el, id, 'group', groupEnd(id), true)
    })
  } else {
    table.querySelectorAll('[data-drop-row]').forEach((el) => {
      const id = el.getAttribute('data-drop-id')!
      if (id === drag.itemId) {
        origin = rows.length
        return
      }
      // a group header counts as its own row here (before it = end of the group above, after it = first in the group)
      if (el.getAttribute('data-drop-row') === 'group') row(el, id, 'group', null)
      else row(el, id, 'position', el.closest('[data-line-id]'))
    })
  }
  return { rows, origin, left, right }
}

/**
 * Drag state for the items table: `start` when dnd-kit starts a drag, `end` when it ends (`true`: drop) – `onDrop`
 * gets the id to insert before (`null`: at the end) only if the line actually moves.
 */
export function useLineDrag(table: RefObject<HTMLElement | null>, onDrop: (drag: LineDrag, beforeId: string | null) => void) {
  const [drag, setDrag] = useState<LineDrag | null>(null)
  const [indicator, setIndicator] = useState<DropIndicator | null>(null)
  const session = useRef<Session | null>(null)
  const dropRef = useRef(onDrop)
  useEffect(() => {
    dropRef.current = onDrop
  })

  const stop = useCallback(() => {
    const s = session.current
    if (!s) return null
    cancelAnimationFrame(s.frame)
    s.cleanup()
    session.current = null
    setDrag(null)
    setIndicator(null)
    return s
  }, [])

  const start = useCallback(
    (next: LineDrag, pointerY: number) => {
      stop()
      const node = table.current
      if (!node) return
      const { rows, origin, left, right } = measureRows(node, next)
      const scroller = scrollParent(node)
      const onMove = (e: PointerEvent) => {
        if (session.current) session.current.pointerY = e.clientY
      }
      window.addEventListener('pointermove', onMove, { passive: true })
      document.documentElement.classList.add('line-dragging')
      const s: Session = {
        drag: next,
        rows,
        origin,
        slot: null,
        left,
        right,
        pointerY,
        scroller,
        carry: 0,
        last: performance.now(),
        frame: 0,
        cleanup: () => {
          window.removeEventListener('pointermove', onMove)
          document.documentElement.classList.remove('line-dragging')
        },
      }
      session.current = s

      const tick = (now: number) => {
        if (session.current !== s) return
        const dt = Math.min(50, Math.max(0, now - s.last))
        s.last = now
        autoScroll(s, dt)
        const y = s.pointerY - node.getBoundingClientRect().top
        const kind = s.drag.data.type
        const slot = allowedSlot(s.rows, slotAt(s.rows, y, s.slot), kind)
        if (slot !== s.slot) {
          s.slot = slot
          setIndicator(slot === s.origin ? null : { y: slotLineY(s.rows, slot), left: s.left, right: s.right })
        }
        s.frame = requestAnimationFrame(tick)
      }
      setDrag(next)
      s.frame = requestAnimationFrame(tick)
    },
    [stop, table],
  )

  const end = useCallback(
    (drop: boolean) => {
      const s = stop()
      if (!s || !drop || s.slot === null || s.slot === s.origin) return false
      dropRef.current(s.drag, slotBefore(s.rows, s.slot))
      return true
    },
    [stop],
  )

  useEffect(() => () => void stop(), [stop])

  return { drag, indicator, start, end }
}

function autoScroll(s: Session, dt: number) {
  const el = s.scroller
  const root = el === document.scrollingElement || el === document.documentElement
  const rect = root ? { top: 0, bottom: window.innerHeight } : el.getBoundingClientRect()
  const edge = Math.min(EDGE, (rect.bottom - rect.top) * 0.12)
  if (edge <= 0) return
  let speed = 0
  if (s.pointerY < rect.top + edge) speed = -MAX_SPEED * Math.min(1, (rect.top + edge - s.pointerY) / edge) ** 2
  else if (s.pointerY > rect.bottom - edge) speed = MAX_SPEED * Math.min(1, (s.pointerY - (rect.bottom - edge)) / edge) ** 2
  if (speed === 0) {
    s.carry = 0
    return
  }
  s.carry += speed * dt
  const whole = Math.trunc(s.carry)
  if (whole !== 0) {
    el.scrollTop += whole
    s.carry -= whole
  }
}
