// The chat session without the panel: what goes to the server when, how a failed or endless run goes on.
import { APICallError } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workspaceStore } from '@/workspace/store'
import { buildActiveView } from './activeView'
import type { ActionDeps } from './actions'
import { MAX_CONTINUATIONS, chatErrorText, createAssistantChat } from './chat'
import { pending, setActionDeps } from './pending'

interface Body {
  threadId: string
  history?: string
  messages: { id: string; role: string; parts: { type: string; toolCallId?: string; state?: string }[] }[]
  activeView: { notes?: string[] }
}
type Reply = Chunk[] | Response | (() => Chunk[] | Response)
type Chunk = Record<string, unknown>

const sse = (...chunks: Chunk[]) => chunks
const response = (chunks: Chunk[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  })
/** `server` fills in the message id. */
const start = { type: 'start' }
const step = { type: 'start-step' }
const finish = [{ type: 'finish-step' }, { type: 'finish' }]
const call = (toolCallId: string, toolName: string, input: unknown = {}) => ({ type: 'tool-input-available', toolCallId, toolName, input })
const serverTool = (id: string) => [
  step,
  call(id, 'search_documents', { q: id }),
  { type: 'tool-output-available', toolCallId: id, output: 'x'.repeat(1000) },
  { type: 'finish-step' },
]
const text = (t: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: t },
  { type: 'text-end', id: 't' },
]
const navigate = (id: string) => sse(start, step, call(id, 'navigate', { target: { page: 'documents' } }), ...finish)
const error = { type: 'error', errorText: 'Der Assistent konnte nicht antworten.' }
const answer = (t: string) => sse(start, step, ...text(t), ...finish)

let bodies: Body[] = []
function server(...replies: Reply[]) {
  bodies = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Body
      bodies.push(body)
      const reply = replies.length > 1 ? replies.shift()! : replies[0]!
      const out = typeof reply === 'function' ? reply() : reply
      if (out instanceof Response) return out
      // Like the agent: a continuation goes on in the same message, an answer to the user is a new one.
      const last = body.messages.at(-1)!
      const messageId = last.role === 'assistant' ? last.id : `a${bodies.length}`
      return response(out.map((c) => (c.type === 'start' ? { ...c, messageId } : c)))
    }),
  )
}
/** Lets results of client tools arrive and continuations run. */
const settle = () => new Promise((r) => setTimeout(r, 50))

let post: ReturnType<typeof vi.fn>
beforeEach(() => {
  workspaceStore.getState().reset()
  pending.clear()
  post = vi.fn(async () => ({ id: 'c-new', customerNumber: 'K-1', name: 'Hans Maier', address: '', updatedAt: 'x' }))
  setActionDeps({
    api: { get: vi.fn(), post, patch: vi.fn(), delete: vi.fn() } as unknown as ActionDeps['api'],
    getEditor: () => undefined,
    openTab: () => 'tab-1',
    invalidate: vi.fn(),
    flash: vi.fn(),
  } as unknown as ActionDeps)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setActionDeps(undefined)
})

const createCustomer = () => sse(start, ...serverTool('s1'), step, call('c1', 'create_customer', { name: 'Hans Maier' }), ...finish)

describe('after a failure', () => {
  it('retry goes on after the executed action instead of repeating it; only the broken-off text goes', async () => {
    server(
      createCustomer(),
      sse(start, step, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Der Kun' }, error),
      answer('Angelegt.'),
    )
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Neuer Kunde' })
    await vi.waitFor(() => expect(session.chat.status).toBe('error'))
    await session.retry()
    expect(post).toHaveBeenCalledTimes(1)
    expect(bodies).toHaveLength(3)
    expect(bodies[2]!.messages).toEqual(bodies[1]!.messages)
    expect(bodies[2]!.messages[0]).toMatchObject({ role: 'assistant', parts: [{ toolCallId: 'c1', state: 'output-available' }] })
    // The action line is still there, the text once.
    const parts = session.chat.messages.at(-1)!.parts
    expect(parts.filter((p) => p.type === 'tool-create_customer')).toHaveLength(1)
    expect(parts.flatMap((p) => (p.type === 'text' ? [p.text] : []))).toEqual(['Angelegt.'])
    expect(pending.get('c1')?.undo?.state).toBe('available')
  })

  it('retry without executed actions asks the question again', async () => {
    server(sse(start, ...serverTool('s1'), step, error), answer('Da.'))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Frage' })
    await session.retry()
    expect(bodies[1]!.messages.map((m) => m.role)).toEqual(['user'])
    expect(session.chat.messages).toHaveLength(2)
  })

  it('a new message takes the results along that did not reach the server – once', async () => {
    server(createCustomer(), () => new Response('{}', { status: 502 }), answer('Ok.'), answer('Gut.'))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Neuer Kunde' })
    await vi.waitFor(() => expect(session.chat.status).toBe('error'))
    await session.chat.sendMessage({ text: 'Weiter' })
    expect(bodies[2]!.messages.map((m) => m.role)).toEqual(['assistant', 'user'])
    expect(bodies[2]!.messages[0]!.parts.map((p) => p.toolCallId)).toEqual(['c1'])
    await session.chat.sendMessage({ text: 'Danke' })
    expect(bodies[3]!.messages.map((m) => m.role)).toEqual(['user'])
  })

  it('calls that broke off do not stay „running“', async () => {
    server(
      sse(start, step, call('s1', 'search_documents'), { type: 'tool-input-start', toolCallId: 'c1', toolName: 'create_customer' }, error),
    )
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Frage' })
    expect(session.chat.messages.at(-1)!.parts.flatMap((p) => ('state' in p ? [p.state] : []))).toEqual(['output-error', 'output-error'])
  })

  it('what the user undid is told again until a request succeeded', async () => {
    server(sse(start, step, error), answer('Ok.'), answer('Gut.'))
    const session = createAssistantChat()
    const get = async (path: string) =>
      path.endsWith('/overview') ? { offers: { count: 0 }, invoices: { count: 0 } } : { name: 'X', updatedAt: 'x' }
    setActionDeps({
      api: { get, post, delete: vi.fn() },
      openTab: () => 't',
      closeTabsOf: vi.fn(),
      invalidate: vi.fn(),
      flash: vi.fn(),
    } as unknown as ActionDeps)
    pending.register('n1', 'create_customer', { name: 'X' }, () => undefined)
    await vi.waitFor(() => expect(pending.get('n1')?.undo).toBeDefined())
    await pending.undo('n1')
    expect(buildActiveView().notes).toHaveLength(1)

    await session.chat.sendMessage({ text: 'a' })
    await session.chat.sendMessage({ text: 'b' })
    await session.chat.sendMessage({ text: 'c' })
    expect(bodies.map((b) => b.activeView.notes?.length ?? 0)).toEqual([1, 1, 0])
  })
})

describe('automatic continuation', () => {
  it('sends only the results of client tools, not the outputs of server tools', async () => {
    server(createCustomer(), answer('Angelegt.'))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Neuer Kunde' })
    await vi.waitFor(() => expect(bodies).toHaveLength(2))
    const [message] = bodies[1]!.messages
    expect(message).toMatchObject({ id: 'a1', role: 'assistant' })
    expect(message!.parts.map((p) => p.type)).toEqual(['tool-create_customer'])
    expect(JSON.stringify(bodies[1])).not.toContain('xxxx')
  })

  it('stops when the server ended after one of its own tools, and says so', async () => {
    server(navigate('n1'), () => sse(start, ...serverTool('s1'), { type: 'finish' }))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Frage' })
    await vi.waitFor(() => expect(bodies).toHaveLength(2))
    await settle()
    expect(bodies).toHaveLength(2)
    expect(session.notice.getState().notice).toBe('empty')
  })

  it('an empty answer after a client tool is not asked for again by itself', async () => {
    server(navigate('n1'), () => sse(start, { type: 'finish' }))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Frage' })
    await settle()
    expect(bodies).toHaveLength(2)
    expect(session.notice.getState().notice).toBe('empty')
  })

  it('an answer or an open question gives no notice', async () => {
    server(answer('Hallo.'), sse(start, step, call('q1', 'ask_user', { question: 'Wer?' }), ...finish))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Hallo' })
    expect(session.notice.getState().notice).toBeNull()
    await session.chat.sendMessage({ text: 'Neuer Kunde' })
    expect(session.notice.getState().notice).toBeNull()
  })

  it('is limited per turn of the user; „Weitermachen“ goes on from there', async () => {
    let n = 0
    server(() => navigate(`n${++n}`))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Endlos' })
    await vi.waitFor(() => expect(session.notice.getState().notice).toBe('limit'))
    expect(bodies).toHaveLength(1 + MAX_CONTINUATIONS)
    void session.retry()
    await vi.waitFor(() => expect(bodies.length).toBeGreaterThan(1 + MAX_CONTINUATIONS))
    await vi.waitFor(() => expect(session.notice.getState().notice).toBe('limit'))
    expect(bodies).toHaveLength(2 + 2 * MAX_CONTINUATIONS)
  })

  it('answers of the user start the count again', async () => {
    let n = 0
    server(() =>
      ++n % 10 === 0
        ? sse(start, step, call(`q${n}`, 'ask_user', { question: 'Weiter?' }), ...finish)
        : n > 25
          ? answer('Fertig.')
          : navigate(`n${n}`),
    )
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Los' })
    for (const id of ['q10', 'q20']) {
      await vi.waitFor(() => expect(pending.get(id)?.phase).toBe('ready'))
      await settle()
      pending.answer(id, 'Ja')
    }
    await vi.waitFor(() => expect(bodies).toHaveLength(26))
    await settle()
    expect(session.notice.getState().notice).toBeNull()
  })
})

describe('after a conversation with OpenAI', () => {
  it('the next message goes to a new thread with everything said so far as text', async () => {
    server(answer('Hallo.'), answer('Um das Bad.'), answer('Ja.'))
    const session = createAssistantChat()
    await session.chat.sendMessage({ text: 'Servus' })
    session.addedByVoice()
    session.chat.messages = [
      ...session.chat.messages,
      { id: 'item_1', role: 'user', parts: [{ type: 'text', text: 'Öffne das Angebot von Huber' }] },
      {
        id: 'resp_1',
        role: 'assistant',
        parts: [
          { type: 'tool-navigate', toolCallId: 'v1', state: 'output-available', input: {}, output: { ok: true } },
          { type: 'text', text: 'Ist offen.' },
        ],
      },
    ]
    await session.chat.sendMessage({ text: 'Worum geht es darin?' })
    expect(bodies[1]!.threadId).not.toBe(bodies[0]!.threadId)
    expect(bodies[1]!.messages.map((m) => m.role)).toEqual(['user'])
    expect(bodies[1]!.history).toBe('Benutzer: Servus\nAssistent: Hallo.\nBenutzer: Öffne das Angebot von Huber\nAssistent: Ist offen.')
    // It stays in that thread.
    await session.chat.sendMessage({ text: 'Sicher?' })
    expect(bodies[2]!.threadId).toBe(bodies[1]!.threadId)
    expect(bodies[2]!.messages.map((m) => m.role)).toEqual(['user'])
  })
})

describe('chatErrorText', () => {
  const refused = (body: string) =>
    new APICallError({ message: body, url: '/agent/chat', requestBodyValues: undefined, statusCode: 413, responseBody: body })
  it('shows the German message, never JSON, HTML or library errors', () => {
    expect(chatErrorText(refused('{"error":"payload_too_large","message":"Anfrage zu groß."}'))).toBe('Anfrage zu groß.')
    expect(chatErrorText(new Error('Der Assistent konnte nicht antworten.'))).toBe('Der Assistent konnte nicht antworten.')
    const fallback = 'Der Assistent ist gerade nicht erreichbar.'
    for (const e of [refused('<html>Bad gateway</html>'), refused('{"error":"x"}'), new TypeError('Failed to fetch'), new Error('{"a":1}')])
      expect(chatErrorText(e)).toBe(fallback)
  })
})
