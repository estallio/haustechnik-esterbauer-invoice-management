import { AppTargetSchema, CLIENT_TOOL_NAMES, EditorContextSchema, UI_TOOL_NAMES } from '@hte/shared'
import { describe, expect, it } from 'vitest'
import { SERVER_TOOL_ALLOWLIST } from '../src/allowlist.ts'
import { EVAL_CASES, MUTATING_SERVER, SCENARIOS } from './eval-cases.ts'

const known = new Set<string>([...SERVER_TOOL_ALLOWLIST, ...CLIENT_TOOL_NAMES])

describe('eval cases', () => {
  it('has the 25 single sentences and ~15+ dialog scenarios, each with an expectation', () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(24)
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(15)
    for (const c of EVAL_CASES) expect(c.all || c.anyOf || c.none || c.ui, c.text).toBeTruthy()
    for (const s of SCENARIOS) for (const t of s.turns) expect(t.all || t.anyOf || t.none || t.inputs, `${s.name}: ${t.user}`).toBeTruthy()
  })

  it('only expects known tools (allowlisted server tools or client tools) and valid targets', () => {
    const expectations = [...EVAL_CASES, ...SCENARIOS.flatMap((s) => s.turns)]
    for (const e of expectations) {
      for (const name of [...(e.all ?? []), ...(e.anyOf ?? []), ...(e.inputs ?? []).map((i) => i.tool), ...(e.first ? [e.first] : [])]) expect(known.has(name), name).toBe(true)
    }
    for (const c of EVAL_CASES) {
      if (!c.ui) continue
      expect(UI_TOOL_NAMES).toContain(c.ui.tool)
      const target = (c.ui.input as { target?: unknown }).target
      if (target) expect(AppTargetSchema.options.map((o) => o.shape.page.value)).toContain((target as { page: string }).page)
    }
    // Mutating server tools are never in the allowlist (the `none` checks are a second line of defence).
    for (const name of MUTATING_SERVER) expect(SERVER_TOOL_ALLOWLIST as readonly string[]).not.toContain(name)
  })

  it('the open documents of the scenarios are valid editor contexts', () => {
    for (const s of SCENARIOS) if (s.editor) expect(EditorContextSchema.safeParse(s.editor).success, s.name).toBe(true)
  })
})
