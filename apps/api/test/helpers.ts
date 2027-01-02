import { PGlite } from '@electric-sql/pglite'
import { randomBytes } from 'node:crypto'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { createApp } from '../src/app.ts'
import { createAuth } from '../src/auth.ts'
import type { AuthConfig } from '../src/auth.ts'
import type { Db } from '../src/db/client.ts'
import { migrationsFolder } from '../src/db/migrate.ts'
import { schema } from '../src/db/client.ts'
import type { FilesConfig, PdfServiceConfig, ServiceContext } from '../src/services/context.ts'
import { createSecretBox } from '../src/services/secrets.ts'
import { RenderLimiter } from '../src/services/limiter.ts'
import { MemoryFileStorage } from '../src/services/storage.ts'
import { createUserAccount, issueLoginCode } from '../src/users.ts'
import { createLoginMailer } from '../src/services/mail.ts'
import type { LoginMailer, MailConnectors } from '../src/services/mail.ts'
import type { UserRole } from '../src/db/schema/index.ts'

export const TEST_ORIGIN = 'http://localhost:5173'

/** Fake PDF service: answers every render request with a tiny PDF. */
export const fakePdfFetch = (async () =>
  new Response(new TextEncoder().encode('%PDF-1.7\n%fake\n'), { headers: { 'content-type': 'application/pdf' } })) as unknown as typeof fetch

export async function createTestApp(
  overrides: {
    pdfFetch?: typeof fetch
    pdfTimeoutMs?: number
    limiter?: RenderLimiter
    bodyLimits?: { default?: number; import?: number; catalog?: number }
    files?: Partial<FilesConfig>
    sendLoginCode?: LoginMailer['send']
    mail?: MailConnectors
    auth?: Partial<AuthConfig>
  } = {},
) {
  // pg_trgm as in production (migration 0008 creates the catalog trigram index).
  const client = new PGlite({ extensions: { pg_trgm } })
  const pgDb = drizzle(client, { schema })
  await migrate(pgDb, { migrationsFolder })
  const db = pgDb as unknown as Db
  const secrets = createSecretBox(randomBytes(32))
  const { sendLoginCode, mail } = overrides
  const mailer = sendLoginCode
    ? { ready: async () => true, send: sendLoginCode }
    : createLoginMailer({ db, secrets, ...(mail ? { mail } : {}) }, 'https://app.example.com')
  const auth = createAuth(db, {
    NODE_ENV: 'test',
    BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-123',
    BETTER_AUTH_URL: 'http://localhost:3000',
    WEB_ORIGIN: [TEST_ORIGIN],
    ...overrides.auth,
  }, mailer)
  const pdf: PdfServiceConfig = {
    url: 'http://pdf.test',
    fetch: overrides.pdfFetch ?? fakePdfFetch,
    limiter: overrides.limiter ?? new RenderLimiter({ concurrency: 4, maxQueue: 32 }),
    ...(overrides.pdfTimeoutMs ? { timeoutMs: overrides.pdfTimeoutMs } : {}),
  }
  const storage = new MemoryFileStorage()
  const files: FilesConfig = { storage, ...overrides.files }
  const app = createApp({
    db,
    auth,
    webOrigins: [TEST_ORIGIN],
    pdf,
    files,
    secrets,
    ...(mail ? { mail } : {}),
    ...(overrides.bodyLimits ? { bodyLimits: overrides.bodyLimits } : {}),
  })
  /** Service context without user (services can be called directly in tests), with the (fake) PDF service and storage. */
  const ctx: ServiceContext = { db, userId: null, pdf, files, secrets, ...(mail ? { mail } : {}) }
  return { app, db, auth, ctx, storage, close: () => client.close() }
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

type TestApp = { app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }; auth: Awaited<ReturnType<typeof createTestApp>>['auth'] }

/** Signs an existing user in with a code (issued on the server, like `user:code`). */
export async function signInWithCode(t: TestApp, email: string): Promise<Response> {
  return t.app.request('/api/auth/sign-in/email-otp', json({ email, otp: await issueLoginCode(t.auth, email) }))
}

/**
 * Creates a test user like `user:create` (if it doesn't exist yet), signs in and returns the Cookie header. The first
 * user of an app becomes admin; further users get `role` (default `user`).
 */
export async function signIn(t: TestApp, email = 'test@example.com', role: UserRole = 'user') {
  await createUserAccount(t.auth, { email, name: 'Test', role }).catch((error: Error) => {
    if (!error.message.includes('bereits')) throw error
  })
  return cookieHeader(await signInWithCode(t, email))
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
