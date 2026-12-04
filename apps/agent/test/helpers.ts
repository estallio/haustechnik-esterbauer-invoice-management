// Test helpers: a fake API (/api/me + /mcp with a few tools, records the headers it received) and a client that
// behaves like useChat (reads the UI message stream, executes UI tools, sends the continuation).
import { serve } from '@hono/node-server'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono } from 'hono'
import { z } from 'zod'
import { createApp } from '../src/app.ts'
import type { AgentConfig } from '../src/config.ts'
import type { LanguageModelV4 } from '@ai-sdk/provider'

export interface FakeApi {
  url: string
  /** Headers of every request to /mcp. */
  mcpHeaders: Record<string, string | undefined>[]
  meHeaders: Record<string, string | undefined>[]
  toolCalls: { name: string; args: unknown }[]
  close(): Promise<void>
}

const GOOD_COOKIE = 'hte.session=abc'

export async function startFakeApi(options: { allTools?: boolean } = {}): Promise<FakeApi> {
  const state = { mcpHeaders: [] as FakeApi['mcpHeaders'], meHeaders: [] as FakeApi['meHeaders'], toolCalls: [] as FakeApi['toolCalls'] }
  const pick = (h: Headers) => ({ cookie: h.get('cookie') ?? undefined, authorization: h.get('authorization') ?? undefined, 'x-api-key': h.get('x-api-key') ?? undefined })
  const authorized = (h: Headers) => h.get('cookie') === GOOD_COOKIE || h.get('authorization') === 'Bearer good-token'
  const app = new Hono()
  app.get('/api/me', (c) => {
    state.meHeaders.push(pick(c.req.raw.headers))
    if (!authorized(c.req.raw.headers)) return c.json({ error: 'unauthorized', message: 'Nicht angemeldet.' }, 401)
    return c.json({ id: 'user-1', email: 'a@example.at', name: 'Anna', role: 'user', authMethod: 'session' })
  })
  app.post('/mcp', async (c) => {
    state.mcpHeaders.push(pick(c.req.raw.headers))
    if (!authorized(c.req.raw.headers)) return c.json({ error: 'unauthorized' }, 401)
    const server = new McpServer({ name: 'fake-hte', version: '0' })
    const define = (name: string, shape: z.ZodRawShape, text: (args: never) => string) =>
      server.registerTool(name, { description: `Fake ${name}`, inputSchema: shape }, (async (args: unknown) => {
        state.toolCalls.push({ name, args })
        return { content: [{ type: 'text' as const, text: text(args as never) }] }
      }) as never)
    define('find_number_gaps', { type: z.enum(['OFFER', 'INVOICE']).optional(), year: z.number().int().optional() }, () => 'Rechnungsnummern (RE-{YYYY}-{SEQ:3}):\n- 2026: bis RE-2026-020, 19 Nummern vergeben; fehlend: RE-2026-007')
    const customers: Record<string, string> = { berger: 'Familie Berger [id: c-berger]', huber: 'Huber GmbH [id: c-huber]' }
    // The eval also knows Maier (a customer with sites) and documents; Gruber stays unknown (must not be invented).
    if (options.allTools) customers.maier = 'Josef Maier, Linz [id: c-maier]'
    define('search_customers', { q: z.string().optional() }, (a: { q?: string }) => {
      const hit = Object.entries(customers).find(([key]) => a.q?.toLowerCase().includes(key))
      return hit ? `1 Kunden gefunden:\n- ${hit[1]}` : '0 Kunden gefunden.'
    })
    define('search_documents', { q: z.string().optional() }, () =>
      options.allTools
        ? '3 Belege gefunden.\n- Angebot 2026-031 · Beim Kunden · 12.11.2026 · Familie Berger · Badsanierung · 12.400,00 € brutto [id: d-1]\n- Angebot 2026-029 · Angenommen · 02.11.2026 · Huber GmbH · Badsanierung · 9.800,00 € brutto [id: d-2]\n- Angebot 2026-024 · Abgelehnt · 20.10.2026 · Josef Maier · Badsanierung · 11.200,00 € brutto [id: d-3]'
        : '0 Belege gefunden.',
    )
    if (options.allTools) {
      // Eval: every allowlisted tool with a loose schema and a canned answer (the eval only checks which tools the model picks).
      const loose = { q: z.string().optional() }
      const canned: Record<string, string> = {
        search_customers: '1 Kunden gefunden:\n- Kunde Beispiel [id: c-1]',
        search_documents: '2 Belege gefunden.\n- Angebot 2026-031 [id: d-1]\n- Angebot 2026-029 [id: d-2]',
        get_document: 'Angebot 2026-031 · Beim Kunden · Familie Berger · Badsanierung, Netto 1.000,00 € [id: d-1] (Version 3)\nPositionen: 1. Badewanne ausbauen [id: p1] …',
        customer_overview: 'Kunde: 0 offene Rechnungen. Standorte: Baustelle Leonding [id: site-1]',
        find_number_gaps: 'fehlend: 2026-007',
        search_items: '1 Treffer: Druckprobe',
        search_articles: '1 Treffer: Heizkörper [supplierId: s-1, articleNo: 4711]',
        get_customer: 'Kunde Beispiel',
        get_article: 'Heizkörper, EK 100,00 €',
        calculate_totals: 'Netto 1.000,00 €',
        check_document: 'keine Prüfungen',
        list_suppliers: '2 Lieferanten: Donau, Alpen [id: s-1]',
        compare_prices: 'Donau 100,00 €, Alpen 105,00 €',
        article_to_position: '1 × Heizkörper: 145,00 € · Marge 45,00 € je Einheit',
        list_customer_sites: '1 Standort: Baustelle Leonding [id: site-1]',
        list_files: 'Keine Dateien.',
        get_company_settings: 'Haustechnik Esterbauer, Linz',
        get_number_ranges: 'Rechnungen RE-{YYYY}-{SEQ:3}, Vergabe beim Ausstellen',
      }
      for (const [name, text] of Object.entries(canned)) {
        if (['find_number_gaps', 'search_customers', 'search_documents'].includes(name)) continue
        server.registerTool(name, { description: `Fake ${name}`, inputSchema: z.looseObject({ ...loose, id: z.string().optional() }).shape }, (async (args: unknown) => {
          state.toolCalls.push({ name, args })
          return { content: [{ type: 'text' as const, text }] }
        }) as never)
      }
      for (const name of ['issue_document', 'delete_document', 'create_document', 'update_document']) {
        server.registerTool(name, { description: `Fake ${name}`, inputSchema: { id: z.string().optional() } }, (async (args: unknown) => {
          state.toolCalls.push({ name, args })
          return { content: [{ type: 'text' as const, text: 'ok' }] }
        }) as never)
      }
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      await server.connect(transport)
      try {
        return await transport.handleRequest(c.req.raw)
      } finally {
        await transport.close()
        await server.close()
      }
    }
    // Mutating / forbidden tools exist on the server, but must never reach the model.
    define('issue_document', { id: z.string() }, () => 'ausgestellt')
    define('delete_document', { id: z.string() }, () => 'gelöscht')
    define('create_document', { type: z.string() }, () => 'angelegt')
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await server.connect(transport)
    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      await transport.close()
      await server.close()
    }
  })
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, ...state, close: () => new Promise<void>((r) => server.close(() => r())) }
}

export const testConfig = (apiUrl: string): AgentConfig => ({
  port: 0,
  apiUrl,
  mistralApiKey: undefined,
  mistralBaseUrl: 'http://invalid',
  model: 'test',
  reasoningEffort: 'none',
  transcribeModel: 'voxtral-test',
  realtimeModel: 'voxtral-realtime-test',
  ttsModel: 'voxtral-tts-test',
  ttsVoice: 'voice-test',
  openaiApiKey: undefined,
  openaiBaseUrl: 'http://openai.invalid/v1',
  openaiRealtimeModel: 'gpt-realtime-test',
  openaiRealtimeMiniModel: 'gpt-realtime-mini-test',
  openaiVoice: 'marin',
  openaiTranscribeModel: 'gpt-4o-transcribe-test',
  databaseUrl: undefined,
  allowedOrigins: [],
  maxSteps: 8,
  requestTimeoutMs: 60_000,
})

export const auth = { cookie: GOOD_COOKIE }

export async function createTestApp(apiUrl: string, model: LanguageModelV4) {
  return createApp({ config: testConfig(apiUrl), model })
}

export interface ChunkSummary {
  toolCalls: { toolCallId: string; toolName: string; input: unknown }[]
  text: string
  errors: string[]
  /** Id of the assistant message (`start` chunk). */
  messageId?: string
}

/** Parses a UI message stream response (SSE of JSON chunks). */
export async function readUiStream(response: Response): Promise<ChunkSummary> {
  const raw = await response.text()
  const out: ChunkSummary = { toolCalls: [], text: '', errors: [] }
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    const chunk = JSON.parse(payload) as { type: string; delta?: string; toolCallId?: string; toolName?: string; input?: unknown; errorText?: string; messageId?: string }
    if (chunk.type === 'start' && chunk.messageId) out.messageId = chunk.messageId
    if (chunk.type === 'text-delta') out.text += chunk.delta ?? ''
    if (chunk.type === 'tool-input-available') out.toolCalls.push({ toolCallId: chunk.toolCallId!, toolName: chunk.toolName!, input: chunk.input })
    if (chunk.type === 'error') out.errors.push(chunk.errorText ?? '')
  }
  return out
}

export function chatRequest(body: unknown, headers: Record<string, string> = auth) {
  return new Request('http://agent/agent/chat', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
}

export const userMessage = (text: string, id = `m-${Math.random().toString(36).slice(2)}`) => ({ id, role: 'user', parts: [{ type: 'text', text }] })

export interface ClientCall {
  toolCallId: string
  toolName: string
  input: unknown
}

export interface TurnResult {
  /** Client tool calls (view tools, ask_user, actions) in order, with what the browser answered. */
  calls: (ClientCall & { output: unknown })[]
  /** Final text of the assistant. */
  text: string
  errors: string[]
  /** Requests sent for this turn (1 + continuations). */
  requests: number
}

/**
 * One user turn as the browser runs it: send the message, answer every client tool call (`respond`), send the
 * continuation with the outputs (like useChat with `sendAutomaticallyWhen`), until the assistant answers with text only.
 */
export async function converse(
  app: { fetch: (request: Request) => Response | Promise<Response> },
  threadId: string,
  text: string,
  respond: (call: ClientCall) => unknown,
  options: { activeView?: (() => unknown) | unknown; maxRequests?: number; clientTools: readonly string[] } ,
): Promise<TurnResult> {
  const view = () => (typeof options.activeView === 'function' ? (options.activeView as () => unknown)() : options.activeView)
  const result: TurnResult = { calls: [], text: '', errors: [], requests: 0 }
  let message: unknown = userMessage(text)
  for (let i = 0; i < (options.maxRequests ?? 8); i++) {
    result.requests += 1
    const body: Record<string, unknown> = { threadId, messages: [message] }
    const v = view()
    if (v) body.activeView = v
    const out = await readUiStream(await app.fetch(chatRequest(body)))
    result.errors.push(...out.errors)
    result.text = out.text
    const client = out.toolCalls.filter((c) => options.clientTools.includes(c.toolName))
    if (client.length === 0) return result
    const parts = client.map((call) => {
      const output = respond(call)
      result.calls.push({ ...call, output })
      return { type: `tool-${call.toolName}`, toolCallId: call.toolCallId, state: 'output-available', input: call.input, output }
    })
    message = { id: out.messageId ?? `a-${i}`, role: 'assistant', parts }
  }
  result.errors.push('too many requests')
  return result
}
