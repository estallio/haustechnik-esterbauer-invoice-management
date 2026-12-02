import { createRoute, z } from '@hono/zod-openapi'
import { sql } from 'drizzle-orm'
import type { OpenAPIHono } from '@hono/zod-openapi'
import type { AppEnv } from '../types.ts'

const HealthSchema = z
  .object({ status: z.enum(['ok', 'error']), db: z.enum(['up', 'down']) })
  .openapi('Health')

export const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  tags: ['system'],
  summary: 'Liveness/readiness check (includes a database ping)',
  responses: {
    200: { description: 'Service and database are up', content: { 'application/json': { schema: HealthSchema } } },
    503: { description: 'Database unreachable', content: { 'application/json': { schema: HealthSchema } } },
  },
})

export function registerHealth(app: OpenAPIHono<AppEnv>) {
  app.openapi(healthRoute, async (c) => {
    try {
      await c.get('db').execute(sql`select 1`)
      return c.json({ status: 'ok' as const, db: 'up' as const }, 200)
    } catch {
      return c.json({ status: 'error' as const, db: 'down' as const }, 503)
    }
  })
}
