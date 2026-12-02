import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import type { AppEnv } from '../types.ts'

const MeSchema = z
  .object({ id: z.string(), email: z.string(), name: z.string() })
  .openapi('Me')

export const meRoute = createRoute({
  method: 'get',
  path: '/api/me',
  tags: ['auth'],
  summary: 'Current user (requires a session)',
  middleware: [requireSession] as const,
  responses: {
    200: { description: 'The signed-in user', content: { 'application/json': { schema: MeSchema } } },
    401: { description: 'Not signed in' },
  },
})

export function registerMe(app: OpenAPIHono<AppEnv>) {
  app.openapi(meRoute, (c) => {
    const { id, email, name } = c.get('user')
    return c.json({ id, email, name }, 200)
  })
}
