// Which server tools (MCP tools of the API) the assistant may use: read-only. Changes never go through MCP (which acts
// as an agent with restricted rules) – the assistant proposes them as client actions, the user confirms, the browser
// performs them as the user. No PDFs/files as Base64 (would blow up the context).
import { CLIENT_TOOL_NAMES } from '@hte/shared'

export const SERVER_TOOL_ALLOWLIST = [
  'search_documents',
  'get_document',
  'customer_overview',
  'find_number_gaps',
  'search_items',
  'search_articles',
  'get_article',
  'search_customers',
  'get_customer',
  'calculate_totals',
  'check_document',
  'list_suppliers',
  'compare_prices',
  'article_to_position',
  'list_customer_sites',
  'list_files',
  'get_company_settings',
  'get_number_ranges',
] as const

const allowed = new Set<string>(SERVER_TOOL_ALLOWLIST)
// Client tools (view tools, ask_user, actions) share names with some MCP tools (create_document, …): the server ones are dropped.
const reserved = new Set<string>(CLIENT_TOOL_NAMES)

/** Keeps only allowlisted tools; a server tool may never shadow a client tool. Returns the kept tools and the dropped names. */
export function filterTools<T>(tools: Record<string, T>): { tools: Record<string, T>; dropped: string[] } {
  const kept: Record<string, T> = {}
  const dropped: string[] = []
  for (const [name, tool] of Object.entries(tools)) {
    if (allowed.has(name) && !reserved.has(name)) kept[name] = tool
    else dropped.push(name)
  }
  return { tools: kept, dropped }
}
