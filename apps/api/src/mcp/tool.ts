// Small helper around `McpServer.registerTool`: validated input/output schemas, result = structured JSON +
// short German text, `ServiceError` → MCP tool error with the German message.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { ServiceContext } from '../services/context.ts'
import { asServiceError } from '../services/errors.ts'
import type { ServiceError } from '../services/errors.ts'
import { checksText } from './tools/format.ts'

/** Registers a group of tools on a per-request MCP server. See `tools/index.ts` for the list of modules. */
export type ToolModule = (server: McpServer, ctx: ServiceContext) => void

/** Success value of a tool: `data` becomes `structuredContent`, `text` the human-readable summary. */
export interface ToolOutput<T> {
  data: T
  text: string
  /** Additional content blocks (e.g. an embedded PDF). */
  extra?: CallToolResult['content']
}

export interface ToolConfig<I extends z.ZodObject, O extends z.ZodObject> {
  /** Tool name in snake_case. */
  name: string
  /** Short title (German). */
  title: string
  /** Description for the agent (German): what it does, what to watch out for. */
  description: string
  input: I
  output: O
  /** Read-only tools never change data. Default: false. */
  readOnly?: boolean
  /** Deletes data permanently (MCP hint for clients to confirm). Default: false. */
  destructive?: boolean
}

/** German text of an error, incl. the machine-readable code, useful details (e.g. current version) and checks. */
export function errorText(error: ServiceError): string {
  const parts = [`Fehler (${error.code}): ${error.message}`]
  if (error.issues?.length) {
    parts.push(...error.issues.map((issue) => `- ${issue.path.join('.') || '(Beleg)'}: ${issue.message}`))
  }
  if (error.details && Object.keys(error.details).length > 0) parts.push(`Details: ${JSON.stringify(error.details)}`)
  return parts.join('\n') + (error.checks ? checksText(error.checks) : '')
}

export function toolError(error: unknown): CallToolResult {
  const serviceError = asServiceError(error)
  if (serviceError) return { isError: true, content: [{ type: 'text', text: errorText(serviceError) }] }
  console.error(error)
  return { isError: true, content: [{ type: 'text', text: 'Fehler (internal_error): Interner Fehler.' }] }
}

export function defineTool<I extends z.ZodObject, O extends z.ZodObject>(
  server: McpServer,
  config: ToolConfig<I, O>,
  run: (args: z.output<I>) => ToolOutput<z.output<O>> | Promise<ToolOutput<z.output<O>>>,
): void {
  server.registerTool(
    config.name,
    {
      title: config.title,
      description: config.description,
      // Fresh objects: schemas with `.meta({ id })` (OpenAPI components) would be emitted as `$ref` without `type: object`.
      inputSchema: z.object(config.input.shape),
      outputSchema: z.object(config.output.shape),
      annotations: { readOnlyHint: config.readOnly ?? false, destructiveHint: config.destructive ?? false, openWorldHint: false },
    },
    (async (args: z.output<I>): Promise<CallToolResult> => {
      try {
        const { data, text, extra } = await run(args)
        return {
          content: [{ type: 'text', text }, ...(extra ?? [])],
          structuredContent: data as Record<string, unknown>,
        }
      } catch (error) {
        return toolError(error)
      }
    }) as never, // generic zod args vs. SDK callback type; args are validated by the SDK from `config.input`
  )
}
