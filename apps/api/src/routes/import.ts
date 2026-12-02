import { createRoute } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import { importLegacyDocuments } from '../services/legacyImport.ts'
import { LegacyImportInputSchema, LegacyImportReportSchema } from '../services/schemas.ts'
import type { AppEnv } from '../types.ts'
import { errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const importRoute = createRoute({
  method: 'post',
  path: '/api/import/legacy',
  tags: ['import'],
  security,
  middleware: [requireSession] as const,
  summary: 'Altdaten importieren (Administratoren; Electron-/Dexie-Export, bis 50 MB); `dryRun` nur Bericht',
  request: { body: jsonBody(LegacyImportInputSchema) },
  responses: { 200: jsonContent(LegacyImportReportSchema, 'Importbericht'), ...errorResponses(422) },
})

export function registerImport(app: OpenAPIHono<AppEnv>) {
  app.openapi(importRoute, async (c) => c.json(await importLegacyDocuments(serviceContext(c), c.req.valid('json')), 200))
}
