// Client tools: schemas only, no `execute` – the browser runs them (AI SDK client-tool flow). The schemas are shared with
// the app (@hte/shared):
// - view tools (navigate, open_tabs, …): run right away, the model can only name targets the app knows;
// - `ask_user`: a question card, the user's answer (click, text or voice) is the result;
// - actions (create_customer, add_positions, …): the browser performs them right away as the signed-in user, shows the
//   change where it happens and offers „Rückgängig“; issuing and deleting pre-existing records wait for an approval card.
//   The result (executed / failed / rejected / change_requested) comes back as the tool result.
import { createTool } from '@mastra/core/tools'
import { ASK_USER_TOOL, ASSISTANT_ACTIONS, UI_TOOLS } from '@hte/shared'
import type { AssistantActionDef } from '@hte/shared'
import type { z } from 'zod'

type ToolDef = { description: string; inputSchema: z.ZodObject }

const DIRECT_NOTE = ' Läuft sofort in der App (als der Benutzer, mit Rückgängig). Ergebnis: status "executed" (mit IDs) oder "failed" (error).'
const CONFIRM_NOTE =
  ' Der Benutzer bestätigt zuerst auf einer Karte. Ergebnis: status "executed", "rejected" (abgebrochen), "change_requested" (userMessage) oder "failed".'

export function clientToolDefs(): Record<string, ToolDef> {
  const defs: Record<string, ToolDef> = {}
  for (const [name, def] of Object.entries(UI_TOOLS)) defs[name] = def
  defs.ask_user = ASK_USER_TOOL
  for (const [name, def] of Object.entries(ASSISTANT_ACTIONS) as [string, AssistantActionDef][])
    defs[name] = { description: def.description + (def.requiresConfirmation ? CONFIRM_NOTE : DIRECT_NOTE), inputSchema: def.inputSchema }
  return defs
}

export function createUiTools() {
  return Object.fromEntries(
    Object.entries(clientToolDefs()).map(([name, def]) => [name, createTool({ id: name, description: def.description, inputSchema: def.inputSchema })]),
  )
}
