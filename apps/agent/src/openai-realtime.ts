// Conversation mode with OpenAI Realtime (speech-to-speech, comparison to the Mistral chain). The browser talks to
// OpenAI directly over WebRTC; this server only
// - mints a short-lived client secret with the session config (instructions, voice, tools) – the API key stays here,
// - runs the read-only server tools (the API's MCP, with the user's own credentials and the same allowlist).
// Client tools (view tools, actions) run in the browser as in the text chat. `ask_user` is left out: by voice the model
// asks directly.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { ActiveView } from '@hte/shared'
import { SERVER_TOOL_ALLOWLIST, filterTools } from './allowlist.ts'
import { activeViewBlock } from './assistant.ts'
import { DOMAIN_TERMS } from './realtime.ts'
import type { AgentConfig } from './config.ts'
import { clientToolDefs } from './ui-tools.ts'

const BASE_INSTRUCTIONS = readFileSync(new URL('./instructions.md', import.meta.url), 'utf8')

/** What changes when the assistant speaks instead of writing. */
export const VOICE_INSTRUCTIONS = `

# Sprachmodus (hat Vorrang vor den Regeln oben)

Du führst gerade ein **gesprochenes Gespräch** mit dem Installateur (Audio, freihändig). Deshalb:

- Sprich natürlich, freundlich und **kurz** (ein, zwei Sätze), Deutsch mit österreichischer Färbung, „du“.
- Kein Markdown, keine Listen, keine IDs, keine Belegnummern-Kürzel buchstabieren. Beträge und Zahlen so, wie man sie sagt („zwölftausend Euro brutto“, „Rechnung zweitausendsechsundzwanzig null null eins“).
- Bevor du Werkzeuge nutzt, sag in wenigen Worten, was du machst („Moment, ich schau nach.“).
- **Rückfragen stellst du direkt mündlich** – \`ask_user\` gibt es hier nicht. Eine Frage auf einmal.
- Was im Chat als Ergebnis sichtbar ist (Schritte, Aktionen), musst du nicht vorlesen; nenne nur das Wichtigste.
- Wird dir ins Wort gefallen, hör auf und geh auf das Neue ein.`

export type RealtimeTool = { type: 'function'; name: string; description: string; parameters: unknown }

const jsonSchema = (schema: z.ZodType) => {
  const out = z.toJSONSchema(schema) as Record<string, unknown>
  delete out.$schema
  return out
}

/** View tools and actions (no `ask_user`) in OpenAI's function format. */
export function clientRealtimeTools(): RealtimeTool[] {
  return Object.entries(clientToolDefs())
    .filter(([name]) => name !== 'ask_user')
    .map(([name, def]) => ({ type: 'function', name, description: def.description, parameters: jsonSchema(def.inputSchema) }))
}

async function withMcp<T>(config: AgentConfig, forward: Record<string, string>, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'hte-agent-realtime', version: '1' })
  const transport = new StreamableHTTPClientTransport(new URL(`${config.apiUrl}/mcp`), { requestInit: { headers: forward } })
  await client.connect(transport)
  try {
    return await run(client)
  } finally {
    await client.close().catch(() => undefined)
  }
}

/** The allowlisted server tools of the API, in OpenAI's function format. */
export async function serverRealtimeTools(config: AgentConfig, forward: Record<string, string>): Promise<RealtimeTool[]> {
  const { tools } = await withMcp(config, forward, (client) => client.listTools())
  const kept = filterTools(Object.fromEntries(tools.map((t) => [t.name, t]))).tools
  return Object.values(kept).map((t) => ({ type: 'function', name: t.name, description: t.description ?? '', parameters: t.inputSchema }))
}

const allowed = new Set<string>(SERVER_TOOL_ALLOWLIST)
export const isRealtimeServerTool = (name: string) => allowed.has(name)

/** Runs one allowlisted server tool as the user; returns the text the model gets. */
export async function callServerTool(config: AgentConfig, forward: Record<string, string>, name: string, args: unknown): Promise<string> {
  if (!allowed.has(name)) throw new Error(`Unbekanntes Werkzeug: ${name}`)
  const result = await withMcp(config, forward, (client) => client.callTool({ name, arguments: (args ?? {}) as Record<string, unknown> }))
  const content = (result.content ?? []) as { type: string; text?: string }[]
  const text = content
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n')
  return result.isError ? `Fehler: ${text || 'Werkzeug fehlgeschlagen.'}` : text
}

/** Customer names of the user's company, for the transcription hint (best effort: none when the API is not reachable). */
export async function customerNames(config: AgentConfig, forward: Record<string, string>): Promise<string[]> {
  try {
    const result = await withMcp(config, forward, (client) => client.callTool({ name: 'search_customers', arguments: {} }))
    const items = (result.structuredContent as { items?: { name?: unknown }[] } | undefined)?.items ?? []
    return items.map((c) => (typeof c.name === 'string' ? c.name.trim() : '')).filter(Boolean)
  } catch {
    return []
  }
}

const MAX_PROMPT_CHARS = 900
/**
 * Hint for the transcription shown in the chat (the realtime model hears the audio itself; this only makes the visible
 * text match): trade, brand names, the company's customers.
 */
export function transcriptionPrompt(names: string[]): string {
  let prompt = `Installateur (Sanitär, Heizung, Lüftung) spricht mit seiner Rechnungs-App: Angebote, Rechnungen, Positionen, Kunden. Marken: ${DOMAIN_TERMS.join(', ')}.`
  const kept: string[] = []
  for (const name of names) {
    if (prompt.length + ' Kunden: '.length + [...kept, name].join(', ').length + 1 > MAX_PROMPT_CHARS) break
    kept.push(name)
  }
  if (kept.length) prompt += ` Kunden: ${kept.join(', ')}.`
  return prompt
}

export function realtimeInstructions(view: ActiveView | undefined, userName: string): string {
  const today = new Date().toLocaleDateString('de-AT', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Vienna' })
  return `${BASE_INSTRUCTIONS}${VOICE_INSTRUCTIONS}\n\nHeute ist ${today}. Du sprichst mit ${userName || 'dem Benutzer'}.${activeViewBlock(view)}`
}

export class RealtimeSetupError extends Error {
  readonly status = 502 as const
  constructor() {
    super('Der Sprachdienst (OpenAI) ist gerade nicht erreichbar.')
    this.name = 'RealtimeSetupError'
  }
}

/** Mints a client secret (valid 10 minutes for starting the session; a started session may run up to 60 minutes). */
export async function createClientSecret(
  config: AgentConfig,
  session: { model: string; instructions: string; tools: RealtimeTool[]; transcriptionPrompt?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ value: string; expiresAt: number }> {
  let response: Response
  try {
    response = await fetchImpl(`${config.openaiBaseUrl}/realtime/client_secrets`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.openaiApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: 600 },
        session: {
          type: 'realtime',
          model: session.model,
          instructions: session.instructions,
          tools: session.tools,
          tool_choice: 'auto',
          audio: {
            input: {
              // Only for the text shown in the chat; the realtime model understands the audio itself.
              transcription: { model: config.openaiTranscribeModel, language: 'de', ...(session.transcriptionPrompt ? { prompt: session.transcriptionPrompt } : {}) },
              // The browser asks for each answer itself (`response.create`), so the current view can go in first.
              turn_detection: { type: 'semantic_vad', eagerness: 'auto', create_response: false, interrupt_response: true },
              noise_reduction: { type: 'near_field' },
            },
            output: { voice: config.openaiVoice },
          },
        },
      }),
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    console.error('[agent] openai realtime: not reachable')
    throw new RealtimeSetupError()
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { code?: unknown; type?: unknown } } | null
    console.error('[agent] openai realtime: status', response.status, body?.error?.code ?? body?.error?.type ?? '')
    throw new RealtimeSetupError()
  }
  const body = (await response.json().catch(() => null)) as { value?: unknown; expires_at?: unknown } | null
  if (!body || typeof body.value !== 'string') throw new RealtimeSetupError()
  return { value: body.value, expiresAt: typeof body.expires_at === 'number' ? body.expires_at : 0 }
}
