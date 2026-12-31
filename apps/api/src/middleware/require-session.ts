import { eq } from 'drizzle-orm'
import { createMiddleware } from 'hono/factory'
import { API_KEY_PREFIX } from '../auth.ts'
import { user as userTable } from '../db/schema/index.ts'
import type { UserRole } from '../db/schema/index.ts'
import { ServiceError } from '../services/errors.ts'
import type { AppEnv } from '../types.ts'

const unauthorized = (message = 'Nicht angemeldet') => new ServiceError('unauthorized', message)

/** API key from `x-api-key` or `Authorization: Bearer hte_…`; `null` if the request has none. */
export function apiKeyOf(headers: Headers): string | null {
  const header = headers.get('x-api-key')?.trim()
  if (header) return header
  const authorization = headers.get('authorization')?.trim()
  const match = authorization ? /^Bearer\s+(\S+)$/i.exec(authorization) : null
  return match?.[1]?.startsWith(API_KEY_PREFIX) ? match[1] : null
}

const roleOf = (value: unknown): UserRole => (value === 'admin' ? 'admin' : 'user')

/**
 * Rejects with 401 unless the request carries a valid Better Auth session (cookie or bearer session token) or a valid
 * API key. Sessions act as `user`, API keys as `agent` (agent restrictions on REST, see `services/permissions.ts`).
 * Checks once per request (routes with large bodies already run it before the body limit, see `app.ts`).
 */
export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('authMethod')) return next()
  const auth = c.get('auth')
  const key = apiKeyOf(c.req.raw.headers)
  if (key) {
    const result = await auth.api.verifyApiKey({ body: { key } })
    if (!result.valid || !result.key) {
      if (result.error?.code === 'RATE_LIMITED') {
        throw new ServiceError('rate_limited', 'Zu viele Anfragen mit diesem API-Schlüssel. Bitte kurz warten.')
      }
      throw unauthorized('API-Schlüssel ungültig, abgelaufen oder deaktiviert.')
    }
    const [owner] = await c.get('db').select().from(userTable).where(eq(userTable.id, result.key.referenceId))
    if (!owner) throw unauthorized('API-Schlüssel ungültig.')
    const role = roleOf(owner.role)
    c.set('user', { id: owner.id, email: owner.email, name: owner.name, role })
    c.set('actor', { kind: 'agent', role })
    c.set('authMethod', 'api_key')
    return next()
  }
  const { headers, response: data } = await auth.api.getSession({ headers: c.req.raw.headers, returnHeaders: true })
  if (!data) throw unauthorized()
  const role = roleOf((data.user as { role?: unknown }).role)
  c.set('user', { id: data.user.id, email: data.user.email, name: data.user.name, role })
  c.set('actor', { kind: 'user', role })
  c.set('authMethod', 'session')
  await next()
  // The session was just extended: the browser's cookie must follow, or it expires although the app is in daily use.
  for (const cookie of headers.getSetCookie()) c.header('set-cookie', cookie, { append: true })
})
