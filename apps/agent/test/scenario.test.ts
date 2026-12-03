// Multi-turn dialog with the mock model: new invoice → „für welchen Kunden?“ → new customer → invoice → two positions →
// change a quantity → catalog article → discount → issue (cancelled on the card). The browser is simulated: it validates
// every client tool input with the shared schemas and answers like the app does. Checks that the step-by-step flow,
// the tool results and the memory across turns work – and that nothing mutating ever goes through MCP.
import { ASK_USER_TOOL, ASSISTANT_ACTIONS, CLIENT_TOOL_NAMES, UI_TOOLS, isAssistantAction } from '@hte/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { scriptedModel } from '../src/scripted-model.ts'
import type { Script } from '../src/scripted-model.ts'
import { converse, createTestApp, startFakeApi } from './helpers.ts'
import type { ClientCall, FakeApi } from './helpers.ts'

let api: FakeApi
beforeAll(async () => {
  api = await startFakeApi({ allTools: true })
})
afterAll(async () => {
  await api.close()
})

const field = (text: string, key: string) => new RegExp(`"${key}":"([^"]+)"`).exec(text)?.[1]

/** What a reasonable model does in this dialog (the real model is checked by the eval). */
const script: Script = (ctx) => {
  const t = ctx.userText.toLowerCase()
  const last = ctx.results.at(-1)
  const called = (name: string) => ctx.calledTools.includes(name)
  const all = ctx.results.map((r) => r.text).join('\n')

  if (t.includes('neue rechnung')) {
    if (!called('ask_user')) return { toolCalls: [{ toolName: 'ask_user', input: { question: 'Für welchen Kunden?', choices: ['Bestehender Kunde', 'Neuer Kunde'] } }] }
    if (!called('create_customer')) {
      const answer = field(all, 'answer') ?? ''
      const [name, street, city] = answer.replace(/^.*?:\s*/, '').split(',').map((s) => s.trim())
      return { toolCalls: [{ toolName: 'create_customer', input: { name, address: `${street}\n${city}` } }] }
    }
    if (!called('create_document')) return { toolCalls: [{ toolName: 'create_document', input: { type: 'INVOICE', customerId: field(all, 'customerId') } }] }
    return { text: `Die Rechnung für ${field(all, 'name') ?? 'den Kunden'} ist offen. Welche Positionen sollen hinein?` }
  }
  const documentId = 'd-new'
  if (t.includes('zwei positionen')) {
    if (!called('add_positions'))
      return {
        toolCalls: [
          {
            toolName: 'add_positions',
            input: {
              documentId,
              positions: [
                { title: 'Montage', quantity: 3, unit: 'HOURS', unitPriceEuro: 65 },
                { title: 'Kleinmaterial', quantity: 1, unit: 'FLAT_RATE', unitPriceEuro: 25 },
              ],
            },
          },
        ],
      }
    return { text: 'Beide Positionen sind drin.' }
  }
  if (t.includes('position 1 auf 5')) {
    if (!called('update_item')) return { toolCalls: [{ toolName: 'update_item', input: { documentId, ref: '1', changes: { quantity: 5 } } }] }
    return { text: 'Position 1 hat jetzt 5 Stunden.' }
  }
  if (t.includes('heizkörper')) {
    if (!called('search_articles')) return { toolCalls: [{ toolName: 'search_articles', input: { q: 'Heizkörper 600 1000' } }] }
    if (!called('insert_article')) {
      const supplierId = /supplierId: ([\w-]+)/.exec(all)?.[1]
      const articleNo = /articleNo: ([\w-]+)/.exec(all)?.[1]
      return { toolCalls: [{ toolName: 'insert_article', input: { documentId, supplierId, articleNo, quantity: 2 } }] }
    }
    return { text: 'Der Heizkörper ist zweimal eingefügt.' }
  }
  if (t.includes('rabatt')) {
    if (!called('update_document')) return { toolCalls: [{ toolName: 'update_document', input: { documentId, changes: { discountPercent: 10 } } }] }
    return { text: `10 % Rabatt gesetzt, netto jetzt ${field(last?.text ?? '', 'netTotal') ?? '?'}.` }
  }
  if (t.includes('stell')) {
    if (!called('issue_document')) return { toolCalls: [{ toolName: 'issue_document', input: { documentId } }] }
    return { text: field(last?.text ?? '', 'status') === 'rejected' ? 'Gut, ich stelle sie nicht aus.' : 'Ausgestellt.' }
  }
  return { text: 'Wie kann ich helfen?' }
}

/** The browser: validates inputs with the shared schemas and answers like the app. */
function browser(call: ClientCall): unknown {
  const name = call.toolName
  const schema = isAssistantAction(name) ? ASSISTANT_ACTIONS[name].inputSchema : name === 'ask_user' ? ASK_USER_TOOL.inputSchema : UI_TOOLS[name as keyof typeof UI_TOOLS].inputSchema
  const parsed = schema.safeParse(call.input)
  if (!parsed.success) return { status: 'failed', error: `Ungültige Eingabe: ${parsed.error.issues[0]?.message}` }
  switch (name) {
    case 'ask_user':
      return { answer: 'Für einen neuen Kunden: Hans Maier, Hauptstraße 1, 4020 Linz', via: 'text' }
    case 'create_customer':
      return { status: 'executed', summary: 'Kunde „Hans Maier“ angelegt (K-0042).', customerId: 'c-new', customerNumber: 'K-0042', name: 'Hans Maier' }
    case 'create_document':
      return { status: 'executed', summary: 'Rechnung (Entwurf) für Hans Maier angelegt und geöffnet.', documentId: 'd-new', tabId: 't1' }
    case 'issue_document':
      return { status: 'rejected', summary: 'Vom Benutzer abgebrochen.' }
    default:
      return { status: 'executed', summary: 'Im Editor geändert.', documentId: 'd-new', netTotal: '1.234,00 €' }
  }
}

describe('multi-turn dialog (mock model)', () => {
  it('new customer → new invoice → positions → quantity → catalog → discount → issue cancelled', async () => {
    const model = scriptedModel(script)
    const app = await createTestApp(api.url, model)
    const before = api.toolCalls.length
    const turn = (text: string) => converse(app, 'flow', text, browser, { clientTools: CLIENT_TOOL_NAMES })

    const t1 = await turn('Leg mir eine neue Rechnung an')
    expect(t1.errors).toEqual([])
    expect(t1.calls.map((c) => c.toolName)).toEqual(['ask_user', 'create_customer', 'create_document'])
    expect(t1.calls[1]!.input).toEqual({ name: 'Hans Maier', address: 'Hauptstraße 1\n4020 Linz' })
    expect(t1.calls[2]!.input).toEqual({ type: 'INVOICE', customerId: 'c-new' })
    expect(t1.text).toContain('Hans Maier')
    expect(t1.requests).toBe(4)

    const t2 = await turn('Zwei Positionen: 3 Stunden Montage zu 65 Euro und eine Pauschale Kleinmaterial um 25 Euro')
    expect(t2.calls.map((c) => c.toolName)).toEqual(['add_positions'])
    expect(t2.calls[0]!.output).toMatchObject({ status: 'executed' })

    const t3 = await turn('Ändere Position 1 auf 5 Stunden')
    expect(t3.calls[0]).toMatchObject({ toolName: 'update_item', input: { ref: '1', changes: { quantity: 5 } } })

    const t4 = await turn('Such einen Heizkörper 600 mal 1000 im Katalog und füg ihn zweimal ein')
    expect(t4.calls.map((c) => c.toolName)).toEqual(['insert_article'])
    expect(t4.calls[0]!.input).toMatchObject({ supplierId: 's-1', articleNo: '4711', quantity: 2 })

    const t5 = await turn('Gib 10 Prozent Rabatt auf alles')
    expect(t5.calls[0]).toMatchObject({ toolName: 'update_document', input: { changes: { discountPercent: 10 } } })
    expect(t5.text).toContain('1.234,00 €')

    const t6 = await turn('Stell die Rechnung aus')
    expect(t6.calls[0]).toMatchObject({ toolName: 'issue_document', output: { status: 'rejected' } })
    expect(t6.text).toBe('Gut, ich stelle sie nicht aus.')

    // Every client input was valid, nothing came back as failed.
    for (const t of [t1, t2, t3, t4, t5, t6]) for (const c of t.calls) expect(c.output, c.toolName).not.toMatchObject({ status: 'failed' })
    // Reads went through MCP, changes never did.
    const server = api.toolCalls.slice(before).map((c) => c.name)
    expect(server).toEqual(['search_articles'])
    // Memory: the last request still has the whole dialog.
    const prompt = JSON.stringify(model.doStreamCalls.at(-1)!.prompt)
    expect(prompt).toContain('Leg mir eine neue Rechnung an')
    expect(prompt).toContain('c-new')
  })
})
