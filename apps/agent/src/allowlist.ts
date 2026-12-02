// Which server tools (MCP tools of the API) the assistant may use. Read-only in the MVP: nothing that creates, changes,
// deletes or issues, and no PDFs/files (Base64 would blow up the context).
import { UI_TOOL_NAMES } from '@hte/shared'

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
] as const

const allowed = new Set<string>(SERVER_TOOL_ALLOWLIST)
const reserved = new Set<string>(UI_TOOL_NAMES)

/** Keeps only allowlisted tools; a server tool may never shadow a UI tool. Returns the kept tools and the dropped names. */
export function filterTools<T>(tools: Record<string, T>): { tools: Record<string, T>; dropped: string[] } {
  const kept: Record<string, T> = {}
  const dropped: string[] = []
  for (const [name, tool] of Object.entries(tools)) {
    if (allowed.has(name) && !reserved.has(name)) kept[name] = tool
    else dropped.push(name)
  }
  return { tools: kept, dropped }
}
