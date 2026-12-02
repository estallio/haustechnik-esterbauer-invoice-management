// Live checks of the draft (`runChecks` of @hte/shared) and where they point to (field or line, via `path`).
import { NUMBER_WARNING_CODES, runChecks } from '@hte/shared'
import type { Check, CheckSeverity, Company, DocumentItem, DocumentTotals } from '@hte/shared'
import type { StoredDocument } from '@/api/types'
import { draftDocument } from './model'
import type { Draft } from './model'

/** Checks only the server can compute (they need the other documents' numbers). */
const SERVER_ONLY: ReadonlySet<string> = new Set([...NUMBER_WARNING_CODES, 'NUMBER_FREED', 'NUMBER_RETIRED', 'DATE_SET_TO_ISSUE_DATE'])

/**
 * Checks of the current draft: computed locally on every change; number checks come from the last save.
 * `company`: `undefined` while loading (not checked), `null` = not configured.
 */
export function liveChecks(
  base: StoredDocument,
  draft: Draft,
  company: Company | null | undefined,
  serverChecks: readonly Check[],
  totals?: DocumentTotals,
): Check[] {
  const local = runChecks(draftDocument(base, draft), { ...(company !== undefined ? { company } : {}), ...(totals ? { totals } : {}) })
  return [...local, ...serverChecks.filter((c) => SERVER_ONLY.has(c.code))]
}

export interface CheckTarget {
  /** Group, position or alternative. */
  lineId?: string
  /** Header field (`customer`, `servicePeriod`, `date`, …) or field of the line (`unitPriceCents`, `discountPercent`). */
  field?: string
}

export function checkTarget(check: Pick<Check, 'path'>, items: readonly DocumentItem[]): CheckTarget {
  const path = check.path ?? []
  if (path[0] !== 'items') return path.length > 0 ? { field: String(path[0]) } : {}
  if (typeof path[1] !== 'number') return { field: 'items' }
  const item = items[path[1]]
  if (!item) return { field: 'items' }
  if (path[2] === 'alternatives' && item.type === 'POSITION' && typeof path[3] === 'number') {
    const alternative = item.alternatives[path[3]]
    if (alternative) return { lineId: alternative.id, ...(path[4] !== undefined ? { field: String(path[4]) } : {}) }
    return { lineId: item.id }
  }
  return { lineId: item.id, ...(typeof path[2] === 'string' && path[2] !== 'alternatives' ? { field: path[2] } : {}) }
}

export interface CheckIndex {
  /** By line id. */
  lines: Map<string, Check[]>
  /** By header field (`customer`) and by `<lineId>:<field>`. */
  fields: Map<string, Check[]>
}

export function indexChecks(checks: readonly Check[], items: readonly DocumentItem[]): CheckIndex {
  const lines = new Map<string, Check[]>()
  const fields = new Map<string, Check[]>()
  const add = (map: Map<string, Check[]>, key: string, check: Check) => map.set(key, [...(map.get(key) ?? []), check])
  for (const check of checks) {
    const target = checkTarget(check, items)
    if (target.lineId) {
      add(lines, target.lineId, check)
      if (target.field) add(fields, `${target.lineId}:${target.field}`, check)
    } else if (target.field) add(fields, target.field, check)
  }
  return { lines, fields }
}

const RANK: Record<CheckSeverity, number> = { info: 0, warning: 1, error: 2 }

/** Highest severity of some checks (`null` if none above info). */
export function worst(checks: readonly Check[] | undefined): 'error' | 'warning' | null {
  let best: CheckSeverity = 'info'
  for (const c of checks ?? []) if (RANK[c.severity] > RANK[best]) best = c.severity
  return best === 'info' ? null : best
}
