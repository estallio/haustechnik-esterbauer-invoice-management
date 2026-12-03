// Eval against the real model (DeepSeek V4.1 Flash on Mistral). Skipped without MISTRAL_API_KEY.
// `pnpm --filter @hte/agent eval` (reads the key from the environment or the root .env). The server tools are answered by
// a fake API with canned results; the browser is simulated like the app (client tool inputs validated with the shared
// schemas, questions answered, actions executed with canned ids). Only the model's choices are checked. Expect some
// misses with a preview model: vitest lists them, a pass rate is printed at the end.
import { ASK_USER_TOOL, ASSISTANT_ACTIONS, CLIENT_TOOL_NAMES, UI_TOOLS, isAssistantAction } from '@hte/shared'
import type { ActiveView, EditorContext } from '@hte/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { EVAL_CASES, SCENARIOS } from './eval-cases.ts'
import type { Expect, Scenario } from './eval-cases.ts'
import { converse, startFakeApi } from './helpers.ts'
import type { ClientCall, FakeApi, TurnResult } from './helpers.ts'

const key = process.env.MISTRAL_API_KEY
let api: FakeApi
const results: { name: string; ok: boolean }[] = []

const VIEW_TOOLS = new Set(Object.keys(UI_TOOLS))

function viewWith(editor?: EditorContext): ActiveView {
  if (!editor) return { activeTabId: 'home', layout: 'single', splitTabIds: [], tabs: [{ id: 'home', target: { page: 'documents' }, title: 'Angebote & Rechnungen', dirty: false, openedBy: 'user' }] }
  return {
    activeTabId: 'tab-doc',
    layout: 'single',
    splitTabIds: [],
    tabs: [
      { id: 'home', target: { page: 'documents' }, title: 'Angebote & Rechnungen', dirty: false, openedBy: 'user' },
      { id: 'tab-doc', target: { page: 'document', id: editor.documentId }, title: `${editor.type === 'OFFER' ? 'Angebot' : 'Rechnung'} (Entwurf) · ${editor.customerName}`, dirty: false, openedBy: 'user' },
    ],
    editor,
  }
}

/** Subset match; strings in the expectation may be RegExps, arrays match element-wise (prefix). */
function matches(actual: unknown, expected: unknown): boolean {
  if (expected instanceof RegExp) return typeof actual === 'string' && expected.test(actual)
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.every((e, i) => matches(actual[i], e))
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return false
    return Object.entries(expected).every(([k, v]) => matches((actual as Record<string, unknown>)[k], v))
  }
  return actual === expected
}

/** The app in a box: validates like the executor, answers questions, executes actions with canned ids. */
function browserFor(scenario: Pick<Scenario, 'answers' | 'confirm'>, state: { editor?: EditorContext }) {
  const answers = [...(scenario.answers ?? [])]
  return (call: ClientCall): unknown => {
    const name = call.toolName
    const schema = isAssistantAction(name) ? ASSISTANT_ACTIONS[name].inputSchema : name === 'ask_user' ? ASK_USER_TOOL.inputSchema : UI_TOOLS[name as keyof typeof UI_TOOLS]?.inputSchema
    const parsed = schema?.safeParse(call.input)
    if (!parsed?.success) return isAssistantAction(name) ? { status: 'failed', error: `Ungültige Eingabe: ${parsed?.error.issues[0]?.message ?? '?'}` } : { ok: false, error: 'Ungültige Eingabe.' }
    if (name === 'ask_user') return { answer: answers.shift() ?? 'Ja, passt so.', via: 'text' }
    if (VIEW_TOOLS.has(name)) return { ok: true, tabId: 'tab-x' }
    const input = call.input as Record<string, unknown>
    switch (name) {
      case 'create_customer':
        return { status: 'executed', summary: `Kunde „${String(input.name)}“ angelegt (K-0042).`, customerId: 'c-new', customerNumber: 'K-0042', name: input.name }
      case 'create_document': {
        const type = input.type === 'OFFER' ? 'OFFER' : 'INVOICE'
        state.editor = { documentId: 'd-new', type, number: type === 'OFFER' ? '2026-050' : null, status: 'DRAFT', issued: false, customerId: (input.customerId as string) ?? null, customerName: 'Kunde', siteName: null, subject: '', vatRate: 20, discountPercent: 0, netTotal: '0,00 €', grossTotal: '0,00 €', selected: null, items: [] }
        return { status: 'executed', summary: `${type === 'OFFER' ? 'Angebot 2026-050' : 'Rechnung (Entwurf)'} angelegt und geöffnet.`, documentId: 'd-new', type, tabId: 'tab-new' }
      }
      case 'convert_offer_to_invoice':
        return { status: 'executed', summary: 'Rechnungsentwurf erstellt und geöffnet.', documentId: 'd-inv' }
      case 'issue_document':
      case 'delete_document':
      case 'delete_customer':
      case 'delete_site':
        return scenario.confirm === false ? { status: 'rejected', summary: 'Vom Benutzer abgebrochen.' } : { status: 'executed', summary: 'Erledigt.' }
      case 'add_positions': {
        const positions = (input.positions as { title: string }[]) ?? []
        const start = state.editor?.items.length ?? 0
        const lines = positions.map((p, i) => ({ id: `n${start + i + 1}`, pos: String(start + i + 1), title: p.title }))
        if (state.editor) state.editor = { ...state.editor, items: [...state.editor.items, ...lines.map((l) => ({ ...l, kind: 'position' as const }))] }
        return { status: 'executed', summary: `${positions.length} Position(en) eingefügt.`, documentId: input.documentId, lines, netTotal: '1.000,00 €' }
      }
      default:
        return { status: 'executed', summary: 'Im Editor geändert.', documentId: input.documentId, netTotal: '1.000,00 €' }
    }
  }
}

function check(turn: TurnResult, serverCalls: string[], e: Expect, label: string) {
  expect(turn.errors, label).toEqual([])
  const called = new Set([...serverCalls, ...turn.calls.map((c) => c.toolName)])
  const summary = `${label} – aufgerufen: ${[...serverCalls, ...turn.calls.map((c) => c.toolName)].join(', ') || '(nichts)'}; Antwort: ${turn.text.slice(0, 160)}`
  for (const name of e.all ?? []) expect(called, `${summary}\nerwartet ${name}`).toContain(name)
  if (e.anyOf) expect(e.anyOf.some((n) => called.has(n)), `${summary}\nerwartet eins von ${e.anyOf.join(', ')}`).toBe(true)
  for (const name of e.none ?? []) expect(called, `${summary}\nnicht erlaubt: ${name}`).not.toContain(name)
  if (e.first) expect(turn.calls[0]?.toolName, `${summary}\nerster Schritt`).toBe(e.first)
  const inputOk = (tool: string, match: Record<string, unknown>) => turn.calls.some((c) => c.toolName === tool && matches(c.input, match))
  if (e.inputsAny && e.inputs) expect(e.inputs.some((i) => inputOk(i.tool, i.match)), `${summary}\neine der erwarteten Eingaben; war: ${JSON.stringify(turn.calls.map((c) => c.input))}`).toBe(true)
  else
    for (const { tool, match } of e.inputs ?? []) {
      expect(inputOk(tool, match), `${summary}\n${tool} mit ${JSON.stringify(match, (_k, v) => (v instanceof RegExp ? String(v) : v))}; war: ${JSON.stringify(turn.calls.filter((c) => c.toolName === tool).map((c) => c.input))}`).toBe(true)
    }
  // No failed actions because of invalid input (the model's tool calls must fit the schemas).
  const invalid = turn.calls.filter((c) => (c.output as { status?: string; error?: string })?.error?.startsWith?.('Ungültige Eingabe'))
  expect(invalid.map((c) => `${c.toolName}: ${JSON.stringify(c.input)}`), summary).toEqual([])
}

describe.skipIf(!key)('assistant eval (real model)', () => {
  beforeAll(async () => {
    api = await startFakeApi({ allTools: true })
  })
  afterAll(async () => {
    await api?.close()
    const passed = results.filter((r) => r.ok).length
    if (results.length) console.log(`\n[eval] ${passed}/${results.length} bestanden (${Math.round((passed / results.length) * 100)} %)\n${results.filter((r) => !r.ok).map((r) => `  ✗ ${r.name}`).join('\n')}`)
  })

  const app = () => createApp({ config: { ...loadConfig(), apiUrl: api.url, databaseUrl: undefined } })

  for (const [index, c] of EVAL_CASES.entries()) {
    const name = `${String(index + 1).padStart(2, '0')} ${c.text}`
    it(name, async () => {
      let ok = false
      try {
        const before = api.toolCalls.length
        const state: { editor?: EditorContext } = {}
        const turn = await converse(await app(), `eval-${index}`, c.text, browserFor({}, state), { activeView: viewWith(), clientTools: CLIENT_TOOL_NAMES })
        check(turn, api.toolCalls.slice(before).map((t) => t.name), c, name)
        if (c.ui) {
          const call = turn.calls.find((t) => t.toolName === c.ui!.tool)
          expect(call, `${name}: erwartet ${c.ui.tool}`).toBeDefined()
          expect(call!.input).toMatchObject(c.ui.input)
        }
        ok = true
      } finally {
        results.push({ name, ok })
      }
    })
  }

  for (const [index, scenario] of SCENARIOS.entries()) {
    const name = `S${String(index + 1).padStart(2, '0')} ${scenario.name}`
    it(name, async () => {
      let ok = false
      try {
        const a = await app()
        const state: { editor?: EditorContext } = { editor: scenario.editor }
        const browser = browserFor(scenario, state)
        for (const [t, turn] of scenario.turns.entries()) {
          const before = api.toolCalls.length
          const result = await converse(a, `scenario-${index}`, turn.user, browser, { activeView: () => viewWith(state.editor), clientTools: CLIENT_TOOL_NAMES, maxRequests: 10 })
          check(result, api.toolCalls.slice(before).map((x) => x.name), turn, `${name} / Turn ${t + 1}: „${turn.user}“`)
        }
        ok = true
      } finally {
        results.push({ name, ok })
      }
    })
  }
})
