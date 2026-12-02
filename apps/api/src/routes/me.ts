import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import type { AppEnv } from '../types.ts'

const MeSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    name: z.string(),
    role: z.enum(['admin', 'user']),
    /** `session` (cookie/bearer session token) or `api_key` (acts as agent). */
    authMethod: z.enum(['session', 'api_key']),
  })
  .openapi('Me')

export const meRoute = createRoute({
  method: 'get',
  path: '/api/me',
  tags: ['auth'],
  summary: 'Current user (requires a session)',
  middleware: [requireSession] as const,
  responses: {
    200: { description: 'The signed-in user', content: { 'application/json': { schema: MeSchema } } },
    401: { description: 'Not signed in (`{ error: "unauthorized", message }`)' },
  },
})

export function registerMe(app: OpenAPIHono<AppEnv>) {
  app.openapi(meRoute, (c) => {
    const { id, email, name, role } = c.get('user')
    return c.json({ id, email, name, role, authMethod: c.get('authMethod') }, 200)
  })
}
