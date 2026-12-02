// Where a dragged line lands (positions, groups, alternatives): pure geometry, no DOM – unit-tested.
//
// The rows that can be dropped between (main rows only: a position's alternatives don't count, the dragged row itself
// is left out) are measured once when the drag starts – nothing reflows while dragging. A *slot* is a gap between two
// of these rows (0 = before the first, n = after the last). The pointer picks the slot by the rows' midpoints: above
// the midpoint of a row = before it. Around each midpoint is a dead zone (hysteresis): the slot only changes once the
// pointer is clearly past the midpoint, so a resting hand or a slow move across a row boundary changes it exactly once
// instead of flickering between two neighbouring slots.

/** A row that can be dropped before or after, in scroll-content coordinates (px). */
export interface SlotRow {
  id: string
  kind: 'group' | 'position' | 'alternative'
  /** Top of the row. */
  top: number
  /** Where the pointer switches from „before“ to „after“ this row. */
  mid: number
  /** Bottom of the whole line (a position with its alternatives, a group with its positions and sum). */
  end: number
}

/** Dead zone around a row's midpoint (px): the slot changes only beyond it. */
export const SLOT_HYSTERESIS = 6

/**
 * The slot for pointer position `y`. With a current slot the pointer has to leave it by more than `hysteresis` px
 * past the neighbouring row's midpoint before another slot is chosen.
 */
export function slotAt(rows: readonly SlotRow[], y: number, current: number | null = null, hysteresis = SLOT_HYSTERESIS): number {
  if (current !== null && current >= 0 && current <= rows.length) {
    const lower = current > 0 ? rows[current - 1]!.mid - hysteresis : -Infinity
    const upper = current < rows.length ? rows[current]!.mid + hysteresis : Infinity
    if (y >= lower && y <= upper) return current
  }
  let slot = 0
  while (slot < rows.length && rows[slot]!.mid < y) slot++
  return slot
}

/** Slots a dragged line can't go to are moved to the nearest one it can (positions: not above the first group). */
export function allowedSlot(rows: readonly SlotRow[], slot: number, kind: SlotRow['kind']): number {
  if (kind === 'position' && slot === 0 && rows[0]?.kind === 'group') return 1
  return slot
}

/** The id the dragged line is inserted before (`null`: at the end). */
export const slotBefore = (rows: readonly SlotRow[], slot: number): string | null => rows[slot]?.id ?? null

/**
 * Vertical position of the drop line for a slot: in the gap between the rows. A position dropped before a group header
 * lands at the end of the group above – the line is drawn under that group's last line (above its sum).
 */
export function slotLineY(rows: readonly SlotRow[], slot: number): number {
  const prev = rows[slot - 1]
  const next = rows[slot]
  const endOfGroup = next?.kind === 'group' && prev?.kind === 'position'
  if (prev && next && !endOfGroup) return (prev.end + next.top) / 2
  if (next && !endOfGroup) return next.top
  return prev ? prev.end : 0
}
