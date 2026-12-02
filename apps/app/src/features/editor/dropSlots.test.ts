import { describe, expect, it } from 'vitest'
import { SLOT_HYSTERESIS, allowedSlot, slotAt, slotBefore, slotLineY } from './dropSlots'
import type { SlotRow } from './dropSlots'

/** Rows of `height` px one after another (a position's `end` may include its alternatives below). */
function rows(spec: { id: string; kind?: SlotRow['kind']; height?: number; extra?: number }[]): SlotRow[] {
  let y = 0
  return spec.map(({ id, kind = 'position', height = 36, extra = 0 }) => {
    const row = { id, kind, top: y, mid: y + height / 2, end: y + height + extra }
    y += height + extra
    return row
  })
}

/** Moves the pointer from `from` to `to` in 1 px steps and counts how often the slot changes. */
function sweep(list: SlotRow[], path: number[]): { slots: number[]; changes: number } {
  let slot: number | null = null
  const slots: number[] = []
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!]
    const step = a < b ? 1 : -1
    for (let y = a; step > 0 ? y <= b : y >= b; y += step) {
      const next = slotAt(list, y, slot)
      if (next !== slot) slots.push(next)
      slot = next
    }
  }
  return { slots, changes: slots.length - 1 }
}

describe('drop slots', () => {
  const list = rows([{ id: 'a' }, { id: 'b', extra: 140 }, { id: 'c' }, { id: 'd' }])

  it('picks the gap by the rows’ midpoints: above a row’s middle = before it', () => {
    expect(slotAt(list, 0)).toBe(0)
    expect(slotAt(list, 17)).toBe(0)
    expect(slotAt(list, 19)).toBe(1)
    expect(slotAt(list, 60)).toBe(2)
    // inside the alternatives of b (not a drop target themselves): after b
    expect(slotAt(list, 150)).toBe(2)
    expect(slotAt(list, 10_000)).toBe(4)
    expect(slotBefore(list, 1)).toBe('b')
    expect(slotBefore(list, 4)).toBeNull()
  })

  it('moving slowly across one row changes the slot exactly once', () => {
    // from the lower half of a to the lower half of b
    expect(sweep(list, [27, 63])).toEqual({ slots: [1, 2], changes: 1 })
  })

  it('a resting hand around a midpoint does not flicker (hysteresis)', () => {
    const mid = list[2]!.mid
    const tremor = [mid + 8, mid - 3, mid + 3, mid - 3, mid + 3, mid - 2, mid + 2]
    expect(sweep(list, tremor).changes).toBe(0)
    // clearly past the midpoint it changes – once
    expect(sweep(list, [mid + 8, mid - SLOT_HYSTERESIS - 1, mid - SLOT_HYSTERESIS - 4]).changes).toBe(1)
  })

  it('a slow drag over the whole list changes the slot once per row, never back and forth', () => {
    const down = sweep(list, [0, 400])
    expect(down.slots).toEqual([0, 1, 2, 3, 4])
    const up = sweep(list, [400, 0])
    expect(up.slots).toEqual([4, 3, 2, 1, 0])
  })

  it('positions never go above the first group header', () => {
    const grouped = rows([{ id: 'g1', kind: 'group' }, { id: 'a' }, { id: 'g2', kind: 'group' }, { id: 'b' }])
    expect(allowedSlot(grouped, slotAt(grouped, 0), 'position')).toBe(1)
    expect(allowedSlot(grouped, 0, 'group')).toBe(0)
    expect(allowedSlot(list, 0, 'position')).toBe(0)
  })

  it('draws the line in the gap; before a group header it sits under the group above (end of that group)', () => {
    const grouped: SlotRow[] = [
      { id: 'g1', kind: 'group', top: 0, mid: 20, end: 40 },
      { id: 'a', kind: 'position', top: 40, mid: 58, end: 150 },
      { id: 'g2', kind: 'group', top: 190, mid: 210, end: 230 },
      { id: 'b', kind: 'position', top: 230, mid: 248, end: 266 },
    ]
    expect(slotLineY(grouped, 1)).toBe(40)
    // end of group 1: under a (and its alternatives), above the group sum (150 … 190)
    expect(slotLineY(grouped, 2)).toBe(150)
    expect(slotLineY(grouped, 3)).toBe(230)
    expect(slotLineY(grouped, 4)).toBe(266)
    expect(slotLineY(list, 0)).toBe(0)
  })
})
