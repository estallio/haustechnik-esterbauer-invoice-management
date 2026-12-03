import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { devScript } from '../src/dev-script.ts'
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

// The dev model (no MISTRAL_API_KEY) serves the stories of the MVP.
describe('dev mock model', () => {
  it('„Welche Rechnungsnummern fehlen 2026?“ → find_number_gaps → answer', async () => {
    const app = await createTestApp(api.url, scriptedModel(devScript))
    const out = await readUiStream(await app.fetch(chatRequest({ threadId: 'd1', messages: [userMessage('Welche Rechnungsnummern fehlen 2026?')] })))
    expect(api.toolCalls.at(-1)).toEqual({ name: 'find_number_gaps', args: { type: 'INVOICE', year: 2026 } })
    expect(out.text).toContain('RE-2026-007')
  })

  it('„Öffne Berger und Huber nebeneinander“ → two searches → open_tabs with split', async () => {
    const app = await createTestApp(api.url, scriptedModel(devScript))
    const out = await readUiStream(await app.fetch(chatRequest({ threadId: 'd2', messages: [userMessage('Öffne Berger und Huber nebeneinander')] })))
    expect(out.toolCalls.find((c) => c.toolName === 'open_tabs')?.input).toEqual({
      targets: [{ page: 'customer', id: 'c-berger' }, { page: 'customer', id: 'c-huber' }],
      layout: 'split',
    })
  })

  it('„Zeig mir die offenen Rechnungen von Huber“ → navigate with filter', async () => {
    const app = await createTestApp(api.url, scriptedModel(devScript))
    const out = await readUiStream(await app.fetch(chatRequest({ threadId: 'd3', messages: [userMessage('Zeig mir die offenen Rechnungen von Huber.')] })))
    expect(out.toolCalls.find((c) => c.toolName === 'navigate')?.input).toEqual({
      target: { page: 'documents', filter: { type: 'INVOICE', view: 'open-invoices', customerId: 'c-huber' } },
    })
  })

  it('„Leg einen neuen Kunden Max Muster an“ → create_customer (client action), then the answer from its result', async () => {
    const app = await createTestApp(api.url, scriptedModel(devScript))
    const first = await readUiStream(await app.fetch(chatRequest({ threadId: 'd4', messages: [userMessage('Leg einen neuen Kunden Max Muster an')] })))
    const call = first.toolCalls.find((c) => c.toolName === 'create_customer')
    expect(call?.input).toEqual({ name: 'Max Muster' })
    const continuation = {
      id: first.messageId ?? 'a1',
      role: 'assistant',
      parts: [{ type: 'tool-create_customer', toolCallId: call!.toolCallId, state: 'output-available', input: call!.input, output: { status: 'executed', summary: 'ok', customerId: 'c1' } }],
    }
    const second = await readUiStream(await app.fetch(chatRequest({ threadId: 'd4', messages: [continuation] })))
    expect(second.text).toBe('Kunde Max Muster ist angelegt.')
  })
})
