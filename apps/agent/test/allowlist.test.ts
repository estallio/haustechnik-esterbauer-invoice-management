import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

  it('the model only sees allowlisted server tools plus the UI tools', async () => {
    const model = scriptedModel(() => ({ text: 'ok' }))
    const app = await createTestApp(api.url, model)
    await readUiStream(await app.fetch(chatRequest({ threadId: 'al', messages: [userMessage('Hallo')] })))
    const names = (model.doStreamCalls[0]!.tools ?? []).map((t) => t.name).sort()
    expect(names).toEqual(['find_number_gaps', 'focus_tab', 'highlight', 'navigate', 'open_tabs', 'search_customers', 'search_documents'])
    for (const forbidden of ['issue_document', 'delete_document', 'create_document']) expect(names).not.toContain(forbidden)
  })

  it('a hallucinated forbidden tool call never reaches the API', async () => {
    const model = scriptedModel((ctx) => (ctx.calledTools.length === 0 ? { toolCalls: [{ toolName: 'issue_document', input: { id: 'x' } }] } : { text: 'nicht möglich' }))
    const app = await createTestApp(api.url, model)
    const before = api.toolCalls.length
    await readUiStream(await app.fetch(chatRequest({ threadId: 'al2', messages: [userMessage('Stell die Rechnung aus')] })))
    expect(api.toolCalls.slice(before).filter((c) => c.name === 'issue_document')).toEqual([])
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
      expect(names).not.toContain('issue_document')
    } finally {
      await full.close()
    }
  })
})
