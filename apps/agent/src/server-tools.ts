// The read-only server tools (the API's MCP endpoint) for the chat. The tool definitions are the same for every user, so
// they are listed once per process and refreshed in the background; every call runs with the caller's own credentials.
// Compared to a new MCP client with `listTools` per request this saves several round trips and – the big part – the
// compilation of an output validator per tool and request (200–400 ms each, blocking the event loop). The API validates
// its own output, and the model only gets the text.
import { createTool } from '@mastra/core/tools'
import { toStandardSchema } from '@mastra/core/schema'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { filterTools } from './allowlist.ts'
import type { AgentConfig } from './config.ts'

const CALL_TIMEOUT_MS = 30_000
/** After an API update new tool definitions are picked up at the latest after this time. */
const REFRESH_MS = 5 * 60_000

type ToolDefinition = { name: string; description: string; inputSchema: ReturnType<typeof toStandardSchema> }

export async function connectMcp(config: AgentConfig, forward: Record<string, string>): Promise<Client> {
  const client = new Client({ name: 'hte-agent', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${config.apiUrl}/mcp`), { requestInit: { headers: forward } }), {
    timeout: CALL_TIMEOUT_MS,
  })
  return client
}

/** The text of a tool result – what the model gets; errors are text too, so the model can react to them. */
export function resultText(result: Awaited<ReturnType<Client['callTool']>>): string {
  const text = ((result.content ?? []) as { type: string; text?: string }[])
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join('\n')
  return result.isError ? `Fehler: ${text || 'Werkzeug fehlgeschlagen.'}` : text
}

export interface RequestTools {
  tools: Record<string, unknown>
  close(): Promise<void>
}

export function createServerTools(config: AgentConfig) {
  let cached: { at: number; definitions: ToolDefinition[] } | undefined
  let loading: Promise<ToolDefinition[]> | undefined

  function load(forward: Record<string, string>): Promise<ToolDefinition[]> {
    loading ??= (async () => {
      const client = await connectMcp(config, forward)
      try {
        const { tools } = await client.listTools(undefined, { timeout: CALL_TIMEOUT_MS })
        const kept = filterTools(Object.fromEntries(tools.map((t) => [t.name, t]))).tools
        const definitions = Object.values(kept).map((t) => ({
          name: t.name,
          description: t.description ?? '',
          inputSchema: toStandardSchema(t.inputSchema as Parameters<typeof toStandardSchema>[0]),
        }))
        cached = { at: Date.now(), definitions }
        return definitions
      } finally {
        await client.close().catch(() => undefined)
      }
    })().finally(() => {
      loading = undefined
    })
    return loading
  }

  return {
    /** The tools for one chat request, bound to the caller's credentials. The connection opens with the first call. */
    async forRequest(forward: Record<string, string>): Promise<RequestTools> {
      if (cached && Date.now() - cached.at > REFRESH_MS) load(forward).catch(() => undefined)
      const definitions = cached?.definitions ?? (await load(forward))
      let connection: Promise<Client> | undefined
      const connect = () => {
        connection ??= connectMcp(config, forward).catch((error: unknown) => {
          connection = undefined // the next call tries again
          throw error
        })
        return connection
      }
      const tools = Object.fromEntries(
        definitions.map(({ name, description, inputSchema }) => [
          name,
          createTool({
            id: name,
            description,
            inputSchema: inputSchema as never,
            execute: async (input: unknown, context?: { abortSignal?: AbortSignal }) => {
              const client = await connect()
              return resultText(
                await client.callTool({ name, arguments: (input ?? {}) as Record<string, unknown> }, undefined, {
                  timeout: CALL_TIMEOUT_MS,
                  signal: context?.abortSignal,
                }),
              )
            },
          }),
        ]),
      )
      return { tools, close: async () => void (await connection?.then((client) => client.close()).catch(() => undefined)) }
    },
  }
}
