// Stored assistant chats: REST (own chats only, validation, body limit, no agents) and the JSON Lines export.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { user as userTable } from '../src/db/schema/index.ts'
import { exportAssistantChats, saveAssistantChat } from '../src/services/index.ts'
import type { AssistantChatExportRecord } from '../src/services/index.ts'
import { TEST_ORIGIN, api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

const message = (id: string, role: 'user' | 'assistant', text: string) => ({ id, role, parts: [{ type: 'text', text }], metadata: { at: 1 } })
const chat = (title: string, count = 2) => ({
  title,
  messages: Array.from({ length: count }, (_, i) => message(`m${i}`, i % 2 === 0 ? 'user' : 'assistant', `Nachricht ${i}`)),
})

async function collect(iterable: AsyncIterable<AssistantChatExportRecord>) {
  const out: AssistantChatExportRecord[] = []
  for await (const record of iterable) out.push(record)
  return out
}

describe('assistant chats (REST)', () => {
  let t: T
  let anna: ReturnType<typeof api>
  let bert: ReturnType<typeof api>
  beforeAll(async () => {
    t = await createTestApp()
    anna = api(t.app, await signIn(t, 'anna@example.com'))
    bert = api(t.app, await signIn(t, 'bert@example.com'))
  })
  afterAll(() => t.close())

  it('saves, lists, loads, replaces and deletes own chats', async () => {
    expect(await (await anna('GET', '/api/assistant/chats')).json()).toEqual({ items: [], total: 0 })

    const created = await anna('PUT', '/api/assistant/chats/chat-1', chat('  Rechnung Huber  '))
    expect(created.status).toBe(200)
    const summary = (await created.json()) as Record<string, unknown>
    expect(summary).toEqual({ id: 'chat-1', title: 'Rechnung Huber', messageCount: 2, createdAt: expect.any(String), updatedAt: expect.any(String) })
    expect(Object.keys(summary).sort()).toEqual(['createdAt', 'id', 'messageCount', 'title', 'updatedAt'])

    // Messages are stored as-is (unknown fields kept).
    const loaded = await (await anna('GET', '/api/assistant/chats/chat-1')).json()
    expect(loaded).toEqual({ ...summary, messages: chat('x').messages })

    await new Promise((resolve) => setTimeout(resolve, 5))
    expect((await anna('PUT', '/api/assistant/chats/chat-2', chat('Zweiter', 1))).status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const replaced = (await (await anna('PUT', '/api/assistant/chats/chat-1', chat('Rechnung Huber, fertig', 4))).json()) as { updatedAt: string }
    expect(replaced).toMatchObject({ id: 'chat-1', title: 'Rechnung Huber, fertig', messageCount: 4, createdAt: summary.createdAt })
    expect(replaced.updatedAt > (summary.updatedAt as string)).toBe(true)

    // Newest change first, paging.
    const list = (await (await anna('GET', '/api/assistant/chats')).json()) as { items: { id: string }[]; total: number }
    expect(list.total).toBe(2)
    expect(list.items.map((c) => c.id)).toEqual(['chat-1', 'chat-2'])
    expect(list.items[0]).not.toHaveProperty('messages')
    const page = (await (await anna('GET', '/api/assistant/chats?limit=1&offset=1')).json()) as { items: { id: string }[]; total: number }
    expect(page).toMatchObject({ total: 2, items: [{ id: 'chat-2' }] })

    const deleted = await anna('DELETE', '/api/assistant/chats/chat-2')
    expect(deleted.status).toBe(204)
    expect(await deleted.text()).toBe('')
    expect((await anna('GET', '/api/assistant/chats/chat-2')).status).toBe(404)
    expect((await anna('DELETE', '/api/assistant/chats/chat-2')).status).toBe(404)
    expect(((await (await anna('GET', '/api/assistant/chats')).json()) as { total: number }).total).toBe(1)
  })

  it('isolates users: someone else’s chat is 404 for every method and stays unchanged', async () => {
    expect((await anna('PUT', '/api/assistant/chats/annas-chat', chat('Annas Chat'))).status).toBe(200)
    for (const [method, body] of [['GET'], ['PUT', chat('übernommen')], ['DELETE']] as const) {
      const res = await bert(method, '/api/assistant/chats/annas-chat', body)
      expect(res.status, method).toBe(404)
      expect(await res.json()).toEqual({ error: 'not_found', message: 'Chat annas-chat nicht gefunden.' })
    }
    expect(await (await bert('GET', '/api/assistant/chats')).json()).toEqual({ items: [], total: 0 })
    expect(await (await anna('GET', '/api/assistant/chats/annas-chat')).json()).toMatchObject({ title: 'Annas Chat', messageCount: 2 })
    // Unknown ids look the same as foreign ones.
    expect(await (await bert('GET', '/api/assistant/chats/gibt-es-nicht')).json()).toEqual({ error: 'not_found', message: 'Chat gibt-es-nicht nicht gefunden.' })
  })

  it('validates id, title and messages (422 in the app’s error format)', async () => {
    const cases: [string, unknown][] = [
      ['/api/assistant/chats/bad.id', chat('x')],
      [`/api/assistant/chats/${'a'.repeat(65)}`, chat('x')],
      ['/api/assistant/chats/ok', chat('   ')],
      ['/api/assistant/chats/ok', { title: 'x'.repeat(201), messages: chat('x').messages }],
      ['/api/assistant/chats/ok', { title: 'x', messages: [] }],
      ['/api/assistant/chats/ok', chat('x', 1001)],
      ['/api/assistant/chats/ok', { title: 'x', messages: [{ id: 'm1', role: 'tool', parts: [] }] }],
      ['/api/assistant/chats/ok', { title: 'x', messages: [{ id: 'm1', role: 'user' }] }],
      ['/api/assistant/chats/ok', { title: 'x', messages: ['hallo'] }],
    ]
    for (const [path, body] of cases) {
      const res = await anna('PUT', path, body)
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(422)
      expect(await res.json()).toMatchObject({ error: 'validation_error', message: expect.stringContaining('Ungültige Anfrage') })
    }
    expect((await anna('GET', '/api/assistant/chats/bad.id')).status).toBe(422)
    expect((await anna('GET', '/api/assistant/chats?limit=0')).status).toBe(422)
    expect((await anna('GET', '/api/assistant/chats/ok')).status).toBe(404)
    // 1000 messages are fine.
    expect(await (await anna('PUT', '/api/assistant/chats/long', chat('Lang', 1000))).json()).toMatchObject({ messageCount: 1000 })
  })

  it('accepts chats up to 8 MB (above the default 1 MB limit) and answers 413 above', async () => {
    const big = (bytes: number) => ({ title: 'Groß', messages: [message('m0', 'user', 'x'.repeat(bytes))] })
    const ok = await anna('PUT', '/api/assistant/chats/big', big(3 * 1024 * 1024))
    expect(ok.status).toBe(200)
    const tooBig = await anna('PUT', '/api/assistant/chats/big', big(9 * 1024 * 1024))
    expect(tooBig.status).toBe(413)
    expect(await tooBig.json()).toEqual({ error: 'payload_too_large', message: 'Die Anfrage ist zu groß (höchstens 8 MB).' })
    // Only this route gets the larger limit.
    expect((await anna('POST', '/api/documents', { type: 'OFFER', subject: 'x'.repeat(2 * 1024 * 1024) })).status).toBe(413)
  })

  it('requires a session and gives API keys (agents) no access', async () => {
    const anonymous = await t.app.request('/api/assistant/chats')
    expect(anonymous.status).toBe(401)
    const cookie = await signIn(t, 'anna@example.com')
    const created = await t.app.request('/api/auth/api-key/create', {
      method: 'POST',
      headers: { cookie, origin: TEST_ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Claude' }),
    })
    const { key } = (await created.json()) as { key: string }
    for (const [method, path, body] of [
      ['GET', '/api/assistant/chats'],
      ['GET', '/api/assistant/chats/annas-chat'],
      ['PUT', '/api/assistant/chats/annas-chat', chat('Agent')],
      ['DELETE', '/api/assistant/chats/annas-chat'],
    ] as const) {
      const res = await t.app.request(path, {
        method,
        headers: { 'x-api-key': key, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      expect(res.status, `${method} ${path}`).toBe(403)
      expect(await res.json()).toMatchObject({ error: 'forbidden' })
    }
    expect(await (await anna('GET', '/api/assistant/chats/annas-chat')).json()).toMatchObject({ title: 'Annas Chat' })
  })

  it('is documented in /openapi.json', async () => {
    const doc = (await (await t.app.request('/openapi.json')).json()) as { paths: Record<string, Record<string, unknown>> }
    expect(Object.keys(doc.paths['/api/assistant/chats'] ?? {})).toEqual(['get'])
    expect(Object.keys(doc.paths['/api/assistant/chats/{id}'] ?? {}).sort()).toEqual(['delete', 'get', 'put'])
  })
})

describe('assistant chats export', () => {
  let t: T
  let annaId: string
  let bertId: string
  beforeAll(async () => {
    t = await createTestApp()
    await signIn(t, 'anna@example.com')
    await signIn(t, 'bert@example.com')
    const ids = await t.db.select({ id: userTable.id, email: userTable.email }).from(userTable)
    annaId = ids.find((u) => u.email === 'anna@example.com')!.id
    bertId = ids.find((u) => u.email === 'bert@example.com')!.id
    const save = (userId: string, id: string, at: string, title: string) =>
      saveAssistantChat({ ...t.ctx, userId, actor: { kind: 'user', role: 'user' }, now: () => new Date(at) }, id, chat(title))
    await save(annaId, 'a-1', '2027-01-10T08:00:00.000Z', 'Anna alt')
    await save(bertId, 'b-1', '2027-02-01T08:00:00.000Z', 'Bert')
    await save(annaId, 'a-2', '2027-03-01T08:00:00.000Z', 'Anna neu')
  })
  afterAll(() => t.close())

  it('exports all chats oldest first with user email and messages', async () => {
    const records = await collect(exportAssistantChats(t.db, {}, { batchSize: 2 }))
    expect(records.map((r) => r.chatId)).toEqual(['a-1', 'b-1', 'a-2'])
    expect(records[0]).toEqual({
      chatId: 'a-1',
      userEmail: 'anna@example.com',
      title: 'Anna alt',
      createdAt: '2027-01-10T08:00:00.000Z',
      updatedAt: '2027-01-10T08:00:00.000Z',
      messageCount: 2,
      messages: chat('x').messages,
    })
    // One JSON object per line.
    const lines = records.map((r) => JSON.stringify(r))
    expect(lines.every((line) => !line.includes('\n'))).toBe(true)
  })

  it('filters by user and by day of the last change', async () => {
    expect((await collect(exportAssistantChats(t.db, { userEmail: 'Anna@Example.com' }))).map((r) => r.chatId)).toEqual(['a-1', 'a-2'])
    expect((await collect(exportAssistantChats(t.db, { since: '2027-02-01' }))).map((r) => r.chatId)).toEqual(['b-1', 'a-2'])
    expect((await collect(exportAssistantChats(t.db, { userEmail: 'bert@example.com', since: '2027-02-02' })))).toEqual([])
    await expect(collect(exportAssistantChats(t.db, { userEmail: 'niemand@example.com' }))).rejects.toThrow('Benutzer niemand@example.com nicht gefunden.')
    await expect(collect(exportAssistantChats(t.db, { since: '1.2.2027' }))).rejects.toMatchObject({ code: 'validation_error' })
  })

  it('deletes chats together with their user', async () => {
    await t.db.delete(userTable).where(eq(userTable.id, bertId))
    expect((await collect(exportAssistantChats(t.db))).map((r) => r.chatId)).toEqual(['a-1', 'a-2'])
  })
})
