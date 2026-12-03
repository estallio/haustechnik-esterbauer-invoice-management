import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CLIENT_TOOL_NAMES, UI_CAPABILITIES } from '@hte/shared'
import { SERVER_TOOL_ALLOWLIST, filterTools } from '../src/allowlist.ts'
import { scriptedModel } from '../src/scripted-model.ts'
import { chatRequest, createTestApp, readUiStream, startFakeApi, userMessage } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

let api: FakeApi
beforeAll(async () => {
  api = await startFakeApi()
})
afterAll(async () => {
  await api.close()
})

describe('allowlist', () => {
  it('has no mutating tools', () => {
    for (const name of SERVER_TOOL_ALLOWLIST) expect(name).not.toMatch(/^(create|update|delete|issue|duplicate|convert|copy|attach|set|preview|get_issued|get_file)/)
  })

  it('filterTools drops everything else, and server tools never shadow UI tools', () => {
    const { tools, dropped } = filterTools({ search_documents: 1, issue_document: 2, delete_document: 3, navigate: 4, find_number_gaps: 5 })
    expect(Object.keys(tools).sort()).toEqual(['find_number_gaps', 'search_documents'])
    expect(dropped.sort()).toEqual(['delete_document', 'issue_document', 'navigate'])
  })

  it('the model only sees allowlisted server tools plus the client tools (view tools, ask_user, actions)', async () => {
    const model = scriptedModel(() => ({ text: 'ok' }))
    const app = await createTestApp(api.url, model)
    await readUiStream(await app.fetch(chatRequest({ threadId: 'al', messages: [userMessage('Hallo')] })))
    const tools = model.doStreamCalls[0]!.tools ?? []
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual(['find_number_gaps', 'search_customers', 'search_documents', ...CLIENT_TOOL_NAMES].sort())
    // Same names as the API's MCP tools, but the client versions (no server execute, schema from @hte/shared).
    const create = tools.find((t) => t.name === 'create_document') as unknown as { description: string; inputSchema: { properties: Record<string, unknown> } }
    expect(create.description).toContain('Läuft sofort in der App')
    expect(Object.keys(create.inputSchema.properties)).toContain('servicePeriod')
    const issue = tools.find((t) => t.name === 'issue_document') as unknown as { description: string }
    expect(issue.description).toContain('bestätigt zuerst auf einer Karte')
  })

  it('every tool named in the parity map exists (server allowlist or client tool)', () => {
    const known = new Set<string>([...SERVER_TOOL_ALLOWLIST, ...CLIENT_TOOL_NAMES])
    for (const [id, capability] of Object.entries(UI_CAPABILITIES)) for (const tool of capability.tools ?? []) expect(known.has(tool), `${id}: ${tool}`).toBe(true)
  })

  it('a mutating call never reaches the API (MCP acts as an agent); it ends as a client tool call for the browser', async () => {
    const model = scriptedModel((ctx) => (ctx.calledTools.length === 0 ? { toolCalls: [{ toolName: 'issue_document', input: { id: 'x' } }] } : { text: 'nicht möglich' }))
    const app = await createTestApp(api.url, model)
    const before = api.toolCalls.length
    await readUiStream(await app.fetch(chatRequest({ threadId: 'al2', messages: [userMessage('Stell die Rechnung aus')] })))
    const out = await readUiStream(await app.fetch(chatRequest({ threadId: 'al3', messages: [userMessage('Stell die Rechnung aus')] })))
    expect(api.toolCalls.slice(before).filter((c) => c.name === 'issue_document')).toEqual([])
    expect(out.toolCalls.map((c) => c.toolName)).toContain('issue_document')
  })
})

describe('eval fake API', () => {
  it('serves every allowlisted tool (used by the eval)', async () => {
    const full = await startFakeApi({ allTools: true })
    try {
      const model = scriptedModel((ctx) => (ctx.calledTools.length === 0 ? { toolCalls: [{ toolName: 'search_articles', input: { q: 'Heizkörper' } }] } : { text: 'ok' }))
      const app = await createTestApp(full.url, model)
      await readUiStream(await app.fetch(chatRequest({ threadId: 'ev', messages: [userMessage('Material')] })))
      const names = (model.doStreamCalls[0]!.tools ?? []).map((t) => t.name)
      for (const name of SERVER_TOOL_ALLOWLIST) expect(names).toContain(name)
      expect(full.toolCalls.map((c) => c.name)).toContain('search_articles')
      // issue_document exists only once: as the client tool (the API's MCP version is dropped).
      expect(names.filter((n) => n === 'issue_document')).toHaveLength(1)
    } finally {
      await full.close()
    }
  })
})
