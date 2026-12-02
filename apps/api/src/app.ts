import { OpenAPIHono } from '@hono/zod-openapi'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import type { Auth } from './auth.ts'
import type { Db } from './db/client.ts'
import { registerHealth } from './routes/health.ts'
import { registerMe } from './routes/me.ts'
import type { AppEnv } from './types.ts'

export type AppDeps = {
  db: Db
  auth: Auth
  /** Allowed browser origins (CORS). */
  webOrigins: string[]
}

export function createApp({ db, auth, webOrigins }: AppDeps) {
  const app = new OpenAPIHono<AppEnv>({
    // Uniform JSON body for request validation failures.
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json({ error: 'validation_error', message: 'Invalid request', issues: result.error.issues }, 400)
      }
    },
  })

  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('auth', auth)
    await next()
  })

  app.use(
    '*',
    cors({
      origin: webOrigins,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  )

  // Better Auth: /api/auth/sign-up/email, /sign-in/email, /get-session, /sign-out, ...
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

  registerHealth(app)
  registerMe(app)
  // Domain routes (customers, documents, ...) are registered here by later steps.

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Haustechnik Esterbauer API', version: '0.1.0' },
    tags: [
      { name: 'system', description: 'Health and meta' },
      { name: 'auth', description: 'Session info (Better Auth endpoints live under /api/auth/*)' },
    ],
  })

  app.notFound((c) => c.json({ error: 'not_found', message: 'Not found' }, 404))

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return c.json({ error: 'http_error', message: err.message }, err.status)
    }
    console.error(err)
    return c.json({ error: 'internal_error', message: 'Internal server error' }, 500)
  })

  return app
}

export type App = ReturnType<typeof createApp>
