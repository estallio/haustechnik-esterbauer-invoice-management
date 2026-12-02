import { AppTargetSchema, UI_TOOL_NAMES } from '@hte/shared'
import { describe, expect, it } from 'vitest'
import { SERVER_TOOL_ALLOWLIST } from '../src/allowlist.ts'
import { EVAL_CASES } from './eval-cases.ts'

describe('eval cases', () => {
  it('has about 25 sentences, each with an expectation', () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(24)
    for (const c of EVAL_CASES) expect(c.all || c.anyOf || c.none || c.ui, c.text).toBeTruthy()
  })

  it('only expects allowlisted server tools and valid UI tools/targets', () => {
    const allowed = new Set<string>([...SERVER_TOOL_ALLOWLIST])
    for (const c of EVAL_CASES) {
      for (const name of [...(c.all ?? []), ...(c.anyOf ?? [])]) expect(allowed.has(name), `${c.text}: ${name}`).toBe(true)
      if (c.ui) {
        expect(UI_TOOL_NAMES).toContain(c.ui.tool)
        const target = (c.ui.input as { target?: unknown }).target
        // Expected targets are a subset of a valid target: the page must exist.
        if (target) expect(AppTargetSchema.options.map((o) => o.shape.page.value)).toContain((target as { page: string }).page)
      }
    }
  })
})
