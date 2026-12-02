import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { createApp } from '../src/app.ts'
import { createAuth } from '../src/auth.ts'
import type { Db } from '../src/db/client.ts'
import { migrationsFolder } from '../src/db/migrate.ts'
import { schema } from '../src/db/client.ts'
import type { PdfServiceConfig, ServiceContext } from '../src/services/context.ts'

export const TEST_ORIGIN = 'http://localhost:5173'

/** Fake PDF service: answers every render request with a tiny PDF. */
export const fakePdfFetch = (async () =>
  new Response(new TextEncoder().encode('%PDF-1.7\n%fake\n'), { headers: { 'content-type': 'application/pdf' } })) as unknown as typeof fetch

export async function createTestApp(overrides: { signUpEnabled?: boolean; pdfFetch?: typeof fetch } = {}) {
  const client = new PGlite()
  const pgDb = drizzle(client, { schema })
  await migrate(pgDb, { migrationsFolder })
  const db = pgDb as unknown as Db
  const auth = createAuth(db, {
    NODE_ENV: 'test',
    BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-123',
    BETTER_AUTH_URL: 'http://localhost:3000',
    WEB_ORIGIN: [TEST_ORIGIN],
    AUTH_SIGN_UP_ENABLED: overrides.signUpEnabled ?? true,
  })
  const pdf: PdfServiceConfig = { url: 'http://pdf.test', fetch: overrides.pdfFetch ?? fakePdfFetch }
  const app = createApp({ db, auth, webOrigins: [TEST_ORIGIN], pdf })
  /** Service context without user (services can be called directly in tests), with the (fake) PDF service. */
  const ctx: ServiceContext = { db, userId: null, pdf }
  return { app, db, auth, ctx, close: () => client.close() }
}

/** Extracts "name=value" pairs from Set-Cookie headers for reuse as a Cookie header. */
export function cookieHeader(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
}

export const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: TEST_ORIGIN },
  body: JSON.stringify(body),
})

/** Signs up + in a test user and returns the Cookie header. */
export async function signIn(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }) {
  const creds = { email: 'test@example.com', password: 'correct-horse-battery', name: 'Test' }
  await app.request('/api/auth/sign-up/email', json(creds))
  const res = await app.request('/api/auth/sign-in/email', json({ email: creds.email, password: creds.password }))
  return cookieHeader(res)
}

/** Request helper with session cookie and JSON body. */
export function api(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, cookie: string) {
  return async (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { cookie, origin: TEST_ORIGIN, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
}
