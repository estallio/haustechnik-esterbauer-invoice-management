import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from '../types.ts'

/** Rejects with 401 unless the request carries a valid Better Auth session (cookie or bearer). */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  const data = await c.get('auth').api.getSession({ headers: c.req.raw.headers })
  if (!data) throw new HTTPException(401, { message: 'Nicht angemeldet' })
  c.set('user', data.user)
  c.set('session', data.session)
  await next()
})
