import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { DocumentTypeSchema } from '@hte/shared'
import { requireSession } from '../middleware/require-session.ts'
import { findNumberGaps, searchItems } from '../services/analysis.ts'
import { ITEM_HIT_KINDS, ItemSearchResultSchema, NumberGapsResultSchema } from '../services/schemas.ts'
import type { AppEnv } from '../types.ts'
import { errorResponses, jsonContent, security, serviceContext } from './common.ts'

const tags = ['analysis']
const middleware = [requireSession]

const numberGapsRoute = createRoute({
  method: 'get',
  path: '/api/number-gaps',
  tags,
  security,
  middleware,
  summary: 'Fehlende/übersprungene Nummern je Jahr, inkl. ausgestellter und danach gelöschter Nummern (Protokoll)',
  request: {
    query: z.object({
      type: DocumentTypeSchema.optional().openapi({ description: 'Standard: INVOICE' }),
      year: z.coerce.number().int().optional(),
    }),
  },
  responses: { 200: jsonContent(NumberGapsResultSchema, 'Lücken'), ...errorResponses(422) },
})

const itemSearchRoute = createRoute({
  method: 'get',
  path: '/api/items/search',
  tags,
  security,
  middleware,
  summary: 'Positionen, Alternativen, Gruppen und Texte aller Belege suchen (zum Wiederverwenden; mit Preisen und Quellbeleg)',
  request: {
    query: z.object({
      q: z.string().min(1),
      kinds: z
        .string()
        .optional()
        .openapi({ description: `Kommagetrennt: ${ITEM_HIT_KINDS.join(', ')}` }),
      documentType: DocumentTypeSchema.optional(),
      customerId: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    }),
  },
  responses: { 200: jsonContent(ItemSearchResultSchema, 'Treffer'), ...errorResponses(422) },
})

export function registerAnalysis(app: OpenAPIHono<AppEnv>) {
  app.openapi(numberGapsRoute, async (c) => c.json(await findNumberGaps(serviceContext(c), c.req.valid('query')), 200))
  app.openapi(itemSearchRoute, async (c) => {
    const { kinds, ...query } = c.req.valid('query')
    const result = await searchItems(serviceContext(c), {
      ...query,
      ...(kinds ? { kinds: kinds.split(',').map((kind) => kind.trim()) as (typeof ITEM_HIT_KINDS)[number][] } : {}),
    })
    return c.json(result, 200)
  })
}
