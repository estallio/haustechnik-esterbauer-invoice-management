// @vitest-environment node
// The browser's chat session against the real agent server (apps/agent `createApp`, scripted model, fake API): what the
// browser leaves out of a request must not be missing in the prompt, and what failed must not be lost or repeated.
import type { UIMessage } from 'ai'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionDeps } from './actions'
import { createAssistantChat } from './chat'
import { pending, setActionDeps } from './pending'

interface PromptMessage {
  role: string
  content: { type: string; text?: string; toolName?: string; output?: unknown }[]
}
interface Model {
  doStream: (options: { prompt: PromptMessage[] }) => PromiseLike<unknown>
}
type App = { fetch(request: Request): Promise<Response> }
/** Loaded at run time: the agent is not part of the app's TypeScript project. */
let agent: {
  createTestApp(apiUrl: string, model: unknown): Promise<App>
  scriptedModel(script: (ctx: { userText: string; calledTools: string[] }) => unknown): Model
  auth: { cookie: string }
}
let api: { url: string; close(): Promise<void> }
const load = (path: string) => import(/* @vite-ignore */ new URL(`../../../../agent/${path}`, import.meta.url).href)

beforeAll(async () => {
  const helpers = await load('test/helpers.ts')
  const { scriptedModel } = await load('src/scripted-model.ts')
  agent = { createTestApp: helpers.createTestApp, auth: helpers.auth, scriptedModel }
  api = await helpers.startFakeApi()
})
afterAll(() => api?.close())

const post = vi.fn()
beforeEach(() => {
  pending.clear()
  post.mockReset().mockResolvedValue({ id: 'c-new', customerNumber: 'K-1', name: 'Hans Maier', address: '', updatedAt: 'x' })
  setActionDeps({
    api: { post } as unknown as ActionDeps['api'],
    getEditor: () => undefined,
    openTab: () => 't',
    invalidate: () => {},
    flash: () => {},
  } as unknown as ActionDeps)
})
afterEach(() => {
  vi.unstubAllGlobals()
  setActionDeps(undefined)
})

/** Server tool → client action → server tool → view tool → answer. */
const script = (ctx: { userText: string; calledTools: string[] }) => {
  if (ctx.userText === 'Danke') return { text: 'Gern.' }
  if (ctx.userText === 'Endlos') return { toolCalls: [{ toolName: 'find_number_gaps', input: { year: 2000 + ctx.calledTools.length } }] }
  if (ctx.userText === 'Zwei') {
    const next = [
      { toolName: 'create_customer', input: { name: 'Hans Maier' } },
      { toolName: 'navigate', input: { target: { page: 'documents' } } },
    ][ctx.calledTools.length]
    return next ? { toolCalls: [next] } : { text: 'Fertig.' }
  }
  const next = [
    { toolName: 'find_number_gaps', input: {} },
    { toolName: 'create_customer', input: { name: 'Hans Maier' } },
    { toolName: 'find_number_gaps', input: { year: 2025 } },
    { toolName: 'navigate', input: { target: { page: 'documents' } } },
  ][ctx.calledTools.length]
  return next ? { toolCalls: [next] } : { text: 'Fertig.' }
}

/** `failAt`: the model call with this number fails; `breakAt`: it breaks off after its tool call. `rewrite`: changes the request body before it is sent. */
async function connect({
  failAt = 0,
  breakAt = 0,
  rewrite,
}: { failAt?: number; breakAt?: number; rewrite?: (body: { messages: UIMessage[] }) => void } = {}) {
  const model = agent.scriptedModel(script)
  const original = model.doStream.bind(model)
  const prompts: PromptMessage[][] = []
  model.doStream = async (options) => {
    prompts.push(options.prompt.filter((m) => m.role !== 'system'))
    if (prompts.length === failAt) throw new Error('model down')
    const out = (await original(options)) as { stream: ReadableStream<{ type: string }> }
    if (prompts.length !== breakAt) return out
    // The call still comes, then the stream breaks off.
    const fail = new TransformStream<{ type: string }, { type: string; error?: unknown }>({
      transform: (part, c) => c.enqueue(part.type === 'finish' ? { type: 'error', error: new Error('broken off') } : part),
    })
    return { ...out, stream: out.stream.pipeThrough(fail) }
  }
  const app = await agent.createTestApp(api.url, model)
  const realFetch = globalThis.fetch
  const sizes: number[] = []
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (input !== '/agent/chat') return realFetch(input, init)
    const body = JSON.parse(String(init!.body)) as { messages: UIMessage[] }
    rewrite?.(body)
    sizes.push(JSON.stringify(body.messages).length)
    return app.fetch(
      new Request('http://agent/agent/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...agent.auth },
        body: JSON.stringify(body),
      }),
    )
  })
  return { session: createAssistantChat(), prompts, sizes }
}

const outline = (prompt: PromptMessage[]) =>
  prompt.map((m) => `${m.role}: ${m.content.map((c) => c.text ?? `${c.type} ${c.toolName}`).join(', ')}`)
const WHOLE_TURN = [
  'user: Neuer Kunde',
  'assistant: tool-call find_number_gaps',
  'tool: tool-result find_number_gaps',
  'assistant: tool-call create_customer',
  'tool: tool-result create_customer',
  'assistant: tool-call find_number_gaps',
  'tool: tool-result find_number_gaps',
  'assistant: tool-call navigate',
  'tool: tool-result navigate',
]

describe('chat session with the agent server', () => {
  it('the prompt is the same as with the complete assistant message', async () => {
    const run = async (full: boolean) => {
      // eslint-disable-next-line prefer-const -- the callback below needs it before it is assigned
      let session: ReturnType<typeof createAssistantChat> | undefined
      const connected = await connect({
        rewrite: (body) => {
          if (full && body.messages[0]!.role === 'assistant') body.messages = [session!.chat.messages.at(-1)!]
        },
      })
      session = connected.session
      await session.chat.sendMessage({ text: 'Neuer Kunde' })
      await vi.waitFor(() => expect(connected.prompts).toHaveLength(5))
      await vi.waitFor(() => expect(session!.chat.status).toBe('ready'))
      await session.chat.sendMessage({ text: 'Danke' })
      const plain = JSON.stringify(connected.prompts, (key, value: unknown) =>
        key === 'toolCallId' || key === 'providerOptions' ? undefined : value,
      )
      return { ...connected, plain }
    }
    const full = await run(true)
    const reduced = await run(false)
    expect(outline(reduced.prompts[4]!)).toEqual(WHOLE_TURN)
    expect(reduced.plain).toBe(full.plain)
    expect(reduced.sizes[2]!).toBeLessThan(full.sizes[2]!)
  })

  // The failing model call: before the action, right after it, after the next server tool, before the answer.
  it.each([2, 3, 4, 5])('retry after model call %i failed: every result is in the prompt once, the action ran once', async (failAt) => {
    const { session, prompts } = await connect({ failAt })
    await session.chat.sendMessage({ text: 'Neuer Kunde' })
    await vi.waitFor(() => expect(session.chat.status).toBe('error'))
    await session.retry()
    await vi.waitFor(() => expect(outline(prompts.at(-1)!)).toEqual(WHOLE_TURN))
    await vi.waitFor(() => expect(session.chat.status).toBe('ready'))
    expect(prompts).toHaveLength(6)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('a new message after a failure: the result is in the prompt, before the message', async () => {
    const { session, prompts } = await connect({ failAt: 3 })
    await session.chat.sendMessage({ text: 'Neuer Kunde' })
    await vi.waitFor(() => expect(session.chat.status).toBe('error'))
    await session.chat.sendMessage({ text: 'Danke' })
    expect(outline(prompts.at(-1)!)).toEqual([...WHOLE_TURN.slice(0, 5), 'user: Danke'])
    expect(JSON.stringify(prompts.at(-1))).toContain('c-new')
  })

  it.each(['retry', 'new message'])('stream breaks off right after the next call (%s): both results are in the prompt', async (how) => {
    const { session, prompts } = await connect({ breakAt: 2 })
    await session.chat.sendMessage({ text: 'Zwei' })
    await vi.waitFor(() => expect(session.chat.status).toBe('error'))
    await (how === 'retry' ? session.retry() : session.chat.sendMessage({ text: 'Danke' }))
    const turn = [
      'user: Zwei',
      'assistant: tool-call create_customer',
      'tool: tool-result create_customer',
      'assistant: tool-call navigate',
      'tool: tool-result navigate',
    ]
    expect(outline(prompts.at(-1)!)).toEqual(how === 'retry' ? turn : [...turn, 'user: Danke'])
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('the step limit of the server ends the run, the browser does not start another one', async () => {
    const { session, prompts, sizes } = await connect()
    await session.chat.sendMessage({ text: 'Endlos' })
    const calls = prompts.length
    await new Promise((r) => setTimeout(r, 200))
    expect(prompts).toHaveLength(calls)
    expect(sizes).toHaveLength(1)
    expect(session.notice.getState().notice).toBe('empty')
  })
})
