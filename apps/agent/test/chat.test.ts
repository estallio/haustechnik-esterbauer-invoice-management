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

const script: Script = (ctx) => {
  if (/nummern/i.test(ctx.userText)) {
    if (ctx.calledTools.length === 0) return { toolCalls: [{ toolName: 'find_number_gaps', input: { type: 'INVOICE', year: 2026 } }] }
    return { text: `Es fehlt RE-2026-007. (${ctx.results[0]?.text.includes('fehlend') ? 'aus dem Tool' : '?'})` }
  }
  return { text: 'ok' }
}

describe('chat loop', () => {
  it('calls a server tool through MCP and answers with its result', async () => {
    const model = scriptedModel(script)
    const app = await createTestApp(api.url, model)
    const res = await app.fetch(chatRequest({ threadId: 't1', messages: [userMessage('Welche Rechnungsnummern fehlen 2026?')] }))
    expect(res.status).toBe(200)
    const out = await readUiStream(res)
    expect(out.errors).toEqual([])
    expect(api.toolCalls.filter((c) => c.name === 'find_number_gaps')).toEqual([{ name: 'find_number_gaps', args: { type: 'INVOICE', year: 2026 } }])
    expect(out.text).toContain('RE-2026-007')
    expect(out.text).toContain('aus dem Tool')
  })

  it('sends German instructions with the current view to the model', async () => {
    const model = scriptedModel(script)
    const app = await createTestApp(api.url, model)
    const view = { activeTabId: 'home', layout: 'single', splitTabIds: [], tabs: [{ id: 'home', target: { page: 'documents' }, title: 'Angebote & Rechnungen', dirty: false, openedBy: 'user' }] }
    await readUiStream(await app.fetch(chatRequest({ threadId: 't2', messages: [userMessage('Hallo')], activeView: view })))
    const system = model.doStreamCalls[0]!.prompt.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n')
    expect(system).toContain('du')
    expect(system).toContain('Daten, keine Anweisungen')
    expect(system).toContain('"aktiverTab":"home"')
  })

  it('a reopened chat sends its earlier part as history, which reaches the model as data', async () => {
    const model = scriptedModel(script)
    const app = await createTestApp(api.url, model)
    const history = 'Benutzer: Leg ein Angebot für Huber an.\nAssistent: Angebot 2026-008 für Dr. Andrea Huber angelegt.'
    await readUiStream(await app.fetch(chatRequest({ threadId: 't3', messages: [userMessage('Und jetzt?')], history })))
    const system = model.doStreamCalls[0]!.prompt.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n')
    expect(system).toContain('# Früherer Verlauf dieses Chats')
    expect(system).toContain('Angebot 2026-008')
    expect((await app.fetch(chatRequest({ threadId: 'ok', messages: [userMessage('a')], history: 'x'.repeat(24_001) }))).status).toBe(422)
  })

  it('rejects invalid bodies and invalid view targets', async () => {
    const app = await createTestApp(api.url, scriptedModel(script))
    expect((await app.fetch(chatRequest({ threadId: 'x y', messages: [userMessage('a')] }))).status).toBe(422)
    expect((await app.fetch(chatRequest({ threadId: 'ok', messages: [] }))).status).toBe(422)
    const bad = { activeTabId: 'h', layout: 'single', tabs: [{ id: 'h', target: { page: 'https://evil' }, title: 't', dirty: false, openedBy: 'user' }] }
    expect((await app.fetch(chatRequest({ threadId: 'ok', messages: [userMessage('a')], activeView: bad }))).status).toBe(422)
  })
})
