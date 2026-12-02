// All tool modules of the MCP server. Every tool only calls service functions (`src/services`).
import type { ToolModule } from '../tool.ts'
import { analysisTools } from './analysis.ts'
import { customerTools } from './customers.ts'
import { documentTools } from './documents.ts'
import { fileTools } from './files.ts'
import { settingsTools } from './settings.ts'

/**
 * EXTENSION POINT – catalog tools (requirements section 4/5): once the catalog service exists
 * (`src/services/catalog.ts`), add a module `catalogTools` (e.g. `search_articles`, `get_article`,
 * `suggest_material`) in `tools/catalog.ts` and append it here. Nothing else needs to change.
 */
export const toolModules: ToolModule[] = [documentTools, customerTools, fileTools, analysisTools, settingsTools]
