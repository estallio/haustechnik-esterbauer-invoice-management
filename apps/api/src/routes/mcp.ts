// MCP endpoint (Streamable HTTP, stateless): POST/GET/DELETE /mcp. Requires an API key (`x-api-key` or
// `Authorization: Bearer hte_…`) or a Better Auth session. MCP tools always act as agent (drafts only, see
// `services/permissions.ts`), whatever the sign-in.
import type { OpenAPIHono } from '@hono/zod-openapi'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createMcpServer } from '../mcp/server.ts'
import { requireSession } from '../middleware/require-session.ts'
import { DEFAULT_AGENT_FILE_MAX_BYTES, base64RequestBytes } from '../services/files.ts'
import type { AppEnv } from '../types.ts'
import { serviceContext } from './common.ts'

export function registerMcp(app: OpenAPIHono<AppEnv>) {
  app.on(['POST', 'GET', 'DELETE'], '/mcp', requireSession, async (c) => {
    // Stateless: there is no server-initiated stream and no session to end. The spec allows 405 for GET (SSE) and
    // DELETE; this avoids an idle stream plus a server instance per GET. Clients fall back to POST only.
    if (c.req.method !== 'POST') {
      return c.json(
        { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server): use POST.' }, id: null },
        405,
        { Allow: 'POST' },
      )
    }
    const server = createMcpServer(serviceContext(c, { agent: true }))
    // Stateless: no session id; JSON responses instead of SSE for POST.
    // Body limit: room for `attach_file` (Base64) – at least the SDK default of 4 MiB.
    const maxRequestBodySize = Math.max(4 * 1024 * 1024, base64RequestBytes(c.get('files')?.agentMaxBytes ?? DEFAULT_AGENT_FILE_MAX_BYTES))
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true, maxRequestBodySize })
    await server.connect(transport)
    try {
      return await transport.handleRequest(c.req.raw)
    } finally {
      await transport.close()
      await server.close()
    }
  })
}
