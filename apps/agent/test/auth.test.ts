import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

const model = () => scriptedModel((ctx) => (ctx.calledTools.length === 0 ? { toolCalls: [{ toolName: 'search_customers', input: { q: 'Berger' } }] } : { text: 'fertig' }))

describe('auth forwarding', () => {
  it('rejects requests without credentials (401) and never reaches the model', async () => {
    const m = model()
    const app = await createTestApp(api.url, m)
    const res = await app.fetch(chatRequest({ threadId: 'a', messages: [userMessage('Hi')] }, {}))
    expect(res.status).toBe(401)
    expect(m.doStreamCalls).toHaveLength(0)
  })

  it('rejects credentials the API does not accept', async () => {
    const m = model()
    const app = await createTestApp(api.url, m)
    const res = await app.fetch(chatRequest({ threadId: 'a', messages: [userMessage('Hi')] }, { cookie: 'hte.session=forged' }))
    expect(res.status).toBe(401)
    expect(m.doStreamCalls).toHaveLength(0)
  })

  it('forwards the session cookie to /api/me and /mcp, and nothing else', async () => {
    const app = await createTestApp(api.url, model())
    const before = api.mcpHeaders.length
    const res = await app.fetch(chatRequest({ threadId: 'a', messages: [userMessage('Hi')] }, { cookie: 'hte.session=abc', 'x-other': 'secret' }))
    expect((await readUiStream(res)).errors).toEqual([])
    const mcp = api.mcpHeaders.slice(before)
    expect(mcp.length).toBeGreaterThan(0)
    for (const h of mcp) expect(h.cookie).toBe('hte.session=abc')
    expect(api.meHeaders.at(-1)?.cookie).toBe('hte.session=abc')
  })

  it('forwards a bearer token', async () => {
    const app = await createTestApp(api.url, model())
    const res = await app.fetch(chatRequest({ threadId: 'b', messages: [userMessage('Hi')] }, { authorization: 'Bearer good-token' }))
    expect(res.status).toBe(200)
    expect((await readUiStream(res)).errors).toEqual([])
    expect(api.mcpHeaders.at(-1)?.authorization).toBe('Bearer good-token')
  })
})
