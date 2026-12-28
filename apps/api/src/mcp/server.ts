// MCP server: one instance per request (stateless Streamable HTTP), bound to the signed-in user's service context.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { ServiceContext } from '../services/context.ts'
import { toolModules } from './tools/index.ts'

const INSTRUCTIONS = `Angebots- und Rechnungsverwaltung von Haustechnik Esterbauer.
- Beträge sind immer in Cent (Ganzzahl). Preise netto, USt. wird berechnet.
- Agents arbeiten nur mit Entwürfen: Neue Belege sind Entwürfe; Nummern vergibt das System. Ändern und Löschen nur bei Entwürfen,
  die nie ausgestellt wurden; keine Nummern, Status nur DRAFT. Ausstellen (issue_document: endgültiges PDF + Nummer) ist erlaubt,
  aber endgültig – nur auf ausdrücklichen Wunsch des Benutzers. Eine PDF-Vorschau (preview_document_pdf) geht immer und stellt nichts aus.
- Vor dem Ändern get_document aufrufen (Version!). Antworten enthalten Prüfungen (checks: info/warning/error) – bitte an den Benutzer weitergeben.
  Speichern scheitert nie an Prüfungen; Fehler (error) verhindern nur das Ausstellen.
- Kunden zuerst mit search_customers suchen, dann per customerId (und ggf. siteId für einen Standort) verknüpfen.
- Wiederverwenden: search_items findet Positionen/Texte früherer Belege, copy_items übernimmt sie.
- reverseCharge (Übergang der Steuerschuld) ist eine ausgeblendete Spezialoption – nur auf ausdrücklichen Wunsch setzen.`

export function createMcpServer(ctx: ServiceContext): McpServer {
  const server = new McpServer({ name: 'haustechnik-esterbauer', version: '0.1.0' }, { instructions: INSTRUCTIONS })
  for (const register of toolModules) register(server, ctx)
  return server
}
