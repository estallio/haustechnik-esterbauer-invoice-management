// UI tools: schemas only, no `execute` – the browser runs them (AI SDK client-tool flow). The schemas are shared with
// the app (@hte/shared), so the model can only name targets the app knows.
import { createTool } from '@mastra/core/tools'
import { UI_TOOLS } from '@hte/shared'
import type { UiToolName } from '@hte/shared'

export function createUiTools() {
  return Object.fromEntries(
    (Object.entries(UI_TOOLS) as [UiToolName, (typeof UI_TOOLS)[UiToolName]][]).map(([name, def]) => [
      name,
      createTool({ id: name, description: def.description, inputSchema: def.inputSchema }),
    ]),
  )
}
