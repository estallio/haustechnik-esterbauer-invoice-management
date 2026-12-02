import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { scriptedModel } from '../src/scripted-model.ts'
import type { Script } from '../src/scripted-model.ts'
import { chatRequest, createTestApp, readUiStream, startFakeApi, userMessage } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

let api: FakeApi
beforeAll(async () => {
  api = await startFakeApi()
})
afterAll(async () => {
  await api.close()
})

// „Öffne Berger und Huber nebeneinander“: two searches, then open_tabs with layout split (a UI tool, run in the browser).
const script: Script = (ctx) => {
  if (ctx.results.length < 2 && ctx.calledTools.length === 0) {
    return { toolCalls: [{ toolName: 'search_customers', input: { q: 'Berger' } }, { toolName: 'search_customers', input: { q: 'Huber' } }] }
  }
  if (!ctx.calledTools.includes('open_tabs')) {
    const ids = ctx.results.map((r) => /\[id: ([\w-]+)\]/.exec(r.text)?.[1]).filter(Boolean)
    return { toolCalls: [{ toolName: 'open_tabs', input: { targets: ids.map((id) => ({ page: 'customer', id })), layout: 'split' } }] }
  }
  return { text: 'Ich habe Berger und Huber nebeneinander geöffnet.' }
}

describe('UI tools (client tools)', () => {
  it('stops at open_tabs with the input for the browser, then continues with the browser result', async () => {
    const model = scriptedModel(script)
    const app = await createTestApp(api.url, model)
    const first = await readUiStream(await app.fetch(chatRequest({ threadId: 'ui1', messages: [userMessage('Öffne Berger und Huber nebeneinander')] })))
    expect(first.errors).toEqual([])
    const open = first.toolCalls.find((c) => c.toolName === 'open_tabs')
    expect(open?.input).toEqual({ targets: [{ page: 'customer', id: 'c-berger' }, { page: 'customer', id: 'c-huber' }], layout: 'split' })
    expect(first.text).toBe('')

    // What useChat sends after addToolOutput + sendAutomaticallyWhen: the assistant message with the tool output.
    const continuation = {
      id: 'a1',
      role: 'assistant',
      parts: [{ type: 'tool-open_tabs', toolCallId: open!.toolCallId, state: 'output-available', input: open!.input, output: { ok: true, tabIds: ['t1', 't2'] } }],
    }
    const second = await readUiStream(await app.fetch(chatRequest({ threadId: 'ui1', messages: [continuation] })))
    expect(second.errors).toEqual([])
    expect(second.text).toContain('nebeneinander geöffnet')
  })

  it('exposes the UI tool schemas with the shared target schema (no free URLs)', async () => {
    const model = scriptedModel(() => ({ text: 'ok' }))
    const app = await createTestApp(api.url, model)
    await readUiStream(await app.fetch(chatRequest({ threadId: 'ui2', messages: [userMessage('Hi')] })))
    const tools = model.doStreamCalls[0]!.tools ?? []
    const nav = tools.find((t) => t.name === 'navigate') as unknown as { inputSchema: { properties: { target: { oneOf?: unknown[]; anyOf?: unknown[] } } } }
    expect(nav).toBeDefined()
    const variants = nav.inputSchema.properties.target.oneOf ?? nav.inputSchema.properties.target.anyOf
    expect(variants).toHaveLength(6)
    expect(JSON.stringify(nav.inputSchema)).not.toContain('"url"')
  })
})
