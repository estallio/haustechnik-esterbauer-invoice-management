import { OpenAPIHono } from '@hono/zod-openapi'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import type { Auth } from './auth.ts'
import type { Db } from './db/client.ts'
import { registerCustomers } from './routes/customers.ts'
import { registerDocuments } from './routes/documents.ts'
import { registerHealth } from './routes/health.ts'
import { registerImport } from './routes/import.ts'
import { registerMcp } from './routes/mcp.ts'
import { registerMe } from './routes/me.ts'
import { registerSettings } from './routes/settings.ts'
import type { PdfServiceConfig } from './services/context.ts'
import { ServiceError, httpStatusOf } from './services/errors.ts'
import type { AppEnv } from './types.ts'

export type AppDeps = {
  db: Db
  auth: Auth
  /** Allowed browser origins (CORS). */
  webOrigins: string[]
  /** PDF render service (apps/pdf); without it the PDF route answers 502. */
  pdf?: PdfServiceConfig
}

export function createApp({ db, auth, webOrigins, pdf }: AppDeps) {
  const app = new OpenAPIHono<AppEnv>({
    // Uniform JSON body for request validation failures.
    defaultHook: (result, c) => {
      if (!result.success) {
        const issues = result.error.issues.map((issue) => ({
          path: issue.path.map((p) => (typeof p === 'number' ? p : String(p))),
          message: issue.message,
        }))
        const first = issues[0]
        const where = first && first.path.length > 0 ? ` (${first.path.join('.')})` : ''
        return c.json(
          { error: 'validation_error', message: `Ungültige Anfrage${where}: ${first?.message ?? ''}`, issues },
          422,
        )
      }
    },
  })

  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('auth', auth)
    c.set('pdf', pdf)
    await next()
  })

  app.use(
    '*',
    cors({
      origin: webOrigins,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'Accept', 'Mcp-Protocol-Version'],
      maxAge: 600,
    }),
  )

  // Better Auth: /api/auth/sign-up/email, /sign-in/email, /get-session, /sign-out, ...
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

  registerHealth(app)
  registerMe(app)
  registerDocuments(app)
  registerCustomers(app)
  registerSettings(app)
  registerImport(app)
  registerMcp(app)

  app.openAPIRegistry.registerComponent('securitySchemes', 'cookieAuth', {
    type: 'apiKey',
    in: 'cookie',
    name: 'better-auth.session_token',
    description: 'Session-Cookie von Better Auth (POST /api/auth/sign-in/email)',
  })

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Haustechnik Esterbauer API', version: '0.1.0' },
    tags: [
      { name: 'system', description: 'Health and meta' },
      { name: 'auth', description: 'Session info (Better Auth endpoints live under /api/auth/*)' },
      { name: 'documents', description: 'Angebote und Rechnungen' },
      { name: 'customers', description: 'Kundenstamm' },
      { name: 'settings', description: 'Firmendaten und Nummernkreise' },
      { name: 'import', description: 'Import der Altdaten' },
    ],
  })

  app.notFound((c) => c.json({ error: 'not_found', message: 'Nicht gefunden' }, 404))

  app.onError((err, c) => {
    if (err instanceof ServiceError) {
      return c.json(
        {
          error: err.code,
          message: err.message,
          ...(err.issues ? { issues: err.issues } : {}),
          ...(err.details ? { details: err.details } : {}),
          ...(err.checks ? { checks: err.checks } : {}),
        },
        httpStatusOf(err.code),
      )
    }
    if (err instanceof HTTPException) {
      return c.json({ error: 'http_error', message: err.message }, err.status)
    }
    console.error(err)
    return c.json({ error: 'internal_error', message: 'Interner Fehler' }, 500)
  })

  return app
}

export type App = ReturnType<typeof createApp>
