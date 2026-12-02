// All tool modules of the MCP server. Every tool only calls service functions (`src/services`).
import type { ToolModule } from '../tool.ts'
import { analysisTools } from './analysis.ts'
import { catalogTools } from './catalog.ts'
import { customerTools } from './customers.ts'
import { documentTools } from './documents.ts'
import { fileTools } from './files.ts'
import { settingsTools } from './settings.ts'

export const toolModules: ToolModule[] = [documentTools, customerTools, fileTools, analysisTools, settingsTools, catalogTools]
