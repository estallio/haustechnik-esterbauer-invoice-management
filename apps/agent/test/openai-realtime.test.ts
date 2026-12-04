// OpenAI Realtime setup: hidden without a key, the client secret carries the voice instructions, the allowlisted server
// tools and the client tools (no ask_user, no mutating MCP tools), errors of OpenAI are not forwarded; the tool relay
// runs only allowlisted tools, as the user.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app.ts'
import { transcriptionPrompt } from '../src/openai-realtime.ts'
import { scriptedModel } from '../src/scripted-model.ts'
import { auth, startFakeApi, testConfig } from './helpers.ts'
import type { FakeApi } from './helpers.ts'

let api: FakeApi
beforeAll(async () => {
  api = await startFakeApi()
})
afterAll(async () => {
  await api.close()
})

const model = () => scriptedModel(() => ({ text: 'x' }))
const post = (path: string, body: unknown, headers: Record<string, string> = auth) =>
  new Request(`http://agent${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

describe('OpenAI Realtime setup', () => {
  it('is hidden without a key', async () => {
    const app = await createApp({ config: testConfig(api.url), model: model() })
    const info = await (await app.fetch(new Request('http://agent/agent/info', { headers: auth }))).json()
    expect(info.voice).toEqual({ openai: false })
    expect((await app.fetch(post('/agent/realtime/openai/session', {}))).status).toBe(404)
  })

  it('mints a client secret with voice instructions and the right tools', async () => {
    const openaiFetch = vi.fn(async () => Response.json({ value: 'ek_test', expires_at: 123 }))
    const app = await createApp({ config: { ...testConfig(api.url), openaiApiKey: 'sk-test' }, model: model(), openaiFetch: openaiFetch as never })
    expect((await app.fetch(post('/agent/realtime/openai/session', {}, {}))).status).toBe(401)
    const response = await app.fetch(post('/agent/realtime/openai/session', { variant: 'mini' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ clientSecret: 'ek_test', expiresAt: 123, model: 'gpt-realtime-mini-test', callsUrl: 'http://openai.invalid/v1/realtime/calls',
      transcription: { model: 'gpt-4o-transcribe-test', prompt: expect.stringContaining('Geberit') },
    })
    const [url, init] = openaiFetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://openai.invalid/v1/realtime/client_secrets')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test')
    const { session } = JSON.parse(String(init.body))
    expect(session.instructions).toContain('# Sprachmodus')
    const names = session.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(expect.arrayContaining(['search_customers', 'find_number_gaps', 'open_tabs', 'create_customer', 'issue_document']))
    expect(names).not.toContain('ask_user')
    // The MCP tools with these names (mutating, as agent) are not offered; the client actions of the same name are.
    expect(names.filter((n: string) => n === 'create_document')).toHaveLength(1)
    expect(session.tools.find((t: { name: string }) => t.name === 'open_tabs').parameters.type).toBe('object')
    // compact schemas, as in the text chat (tool-schema.ts)
    expect(JSON.stringify(session.tools)).not.toMatch(/"(maxLength|maxItems|additionalProperties|\$schema)"/)
    expect(session.audio.input.turn_detection).toMatchObject({ type: 'semantic_vad', create_response: false })
    // The visible transcript knows the trade, the brands and the company's customers.
    expect(session.audio.input.transcription.model).toBe('gpt-4o-transcribe-test')
    expect(session.audio.input.transcription.prompt).toContain('Geberit')

  })

  it('builds a short transcription hint with the customers', () => {
    const prompt = transcriptionPrompt(['Maria Brenner', 'Gemeinde Altenberg bei Linz', ...Array.from({ length: 200 }, (_, i) => `Kunde Nummer ${i}`)])
    expect(prompt).toContain('Viega')
    expect(prompt).toContain('Kunden: Maria Brenner, Gemeinde Altenberg bei Linz')
    expect(prompt.length).toBeLessThanOrEqual(900)
  })

  it('does not forward OpenAI errors', async () => {
    const openaiFetch = vi.fn(async () => Response.json({ error: { message: 'Incorrect API key sk-xyz', code: 'invalid_api_key' } }, { status: 401 }))
    const app = await createApp({ config: { ...testConfig(api.url), openaiApiKey: 'sk-test' }, model: model(), openaiFetch: openaiFetch as never })
    const response = await app.fetch(post('/agent/realtime/openai/session', {}))
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('sk-xyz')
  })

  it('runs allowlisted server tools as the user, nothing else', async () => {
    const app = await createApp({ config: { ...testConfig(api.url), openaiApiKey: 'sk-test' }, model: model() })
    const response = await app.fetch(post('/agent/realtime/tool', { name: 'search_customers', arguments: { q: 'Huber' } }))
    expect(await response.json()).toEqual({ output: '1 Kunden gefunden:\n- Huber GmbH [id: c-huber]' })
    expect(api.mcpHeaders.at(-1)?.cookie).toBe(auth.cookie)
    expect((await app.fetch(post('/agent/realtime/tool', { name: 'issue_document', arguments: { id: 'd-1' } }))).status).toBe(422)
    expect((await app.fetch(post('/agent/realtime/tool', { name: 'search_customers' }, {}))).status).toBe(401)
  })
})
