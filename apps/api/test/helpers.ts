import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { createApp } from '../src/app.ts'
import { createAuth } from '../src/auth.ts'
import type { Db } from '../src/db/client.ts'
import { migrationsFolder } from '../src/db/migrate.ts'
import { schema } from '../src/db/client.ts'

export const TEST_ORIGIN = 'http://localhost:5173'

export async function createTestApp(overrides: { signUpEnabled?: boolean } = {}) {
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
  const app = createApp({ db, auth, webOrigins: [TEST_ORIGIN] })
  return { app, db, auth, close: () => client.close() }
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
