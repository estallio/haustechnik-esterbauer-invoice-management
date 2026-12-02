// MCP server: one instance per request (stateless Streamable HTTP), bound to the signed-in user's service context.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ServiceContext } from '../services/context.ts'
import { toolModules } from './tools/index.ts'

const INSTRUCTIONS = `Angebots- und Rechnungsverwaltung von Haustechnik Esterbauer.
- Beträge sind immer in Cent (Ganzzahl). Preise netto, USt. wird berechnet.
- Neue Belege sind Entwürfe; Nummern vergibt das System. Status nur DRAFT/SENT änderbar.
- Vor dem Ändern get_document aufrufen (Version!). Antworten enthalten Hinweise (warnings) – bitte an den Benutzer weitergeben.
- Kunden zuerst mit search_customers suchen, dann per customerId verknüpfen.`

export function createMcpServer(ctx: ServiceContext): McpServer {
  const server = new McpServer({ name: 'haustechnik-esterbauer', version: '0.1.0' }, { instructions: INSTRUCTIONS })
  for (const register of toolModules) register(server, ctx)
  return server
}
