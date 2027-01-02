import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { isPgliteUrl, openDatabase } from './db/client.ts'
import { loadEnv } from './env.ts'
import { createLoginMailer, mailAccountRow } from './services/mail.ts'
import { RenderLimiter } from './services/limiter.ts'
import { createSecretBox, secretKeyFrom } from './services/secrets.ts'
import { failInterrupted, startFetchSchedule } from './services/supplierFetch.ts'
import { LocalFileStorage } from './services/storage.ts'

const env = loadEnv()

const { db, close } = await openDatabase(env.DATABASE_URL, { migrate: env.RUN_MIGRATIONS })
if (env.RUN_MIGRATIONS) console.log('Migrations applied')
if (isPgliteUrl(env.DATABASE_URL)) console.log(`Development database (PGlite): ${env.DATABASE_URL}`)
const secrets = createSecretBox(secretKeyFrom(env))
const auth = createAuth(db, env, createLoginMailer({ db, secrets }, env.BETTER_AUTH_URL))
if (env.NODE_ENV === 'production' && !(await mailAccountRow({ db }))) {
  console.warn('No mail account yet: sign in with a code from `pnpm user:code --email …` and set one up in Einstellungen → E-Mail.')
}
await failInterrupted({ db, userId: null })
const app = createApp({
  db,
  auth,
  webOrigins: env.WEB_ORIGIN,
  pdf: {
    url: env.PDF_SERVICE_URL,
    timeoutMs: env.PDF_TIMEOUT_MS,
    limiter: new RenderLimiter({ concurrency: env.PDF_CONCURRENCY }),
  },
  files: {
    storage: new LocalFileStorage(env.FILE_STORAGE_DIR),
    maxBytes: Math.round(env.FILE_MAX_MB * 1024 * 1024),
    agentMaxBytes: Math.round(env.AGENT_FILE_MAX_MB * 1024 * 1024),
  },
  secrets,
  bodyLimits: { catalog: Math.round(env.CATALOG_MAX_MB * 1024 * 1024) },
})

const server = serve(
  // A catalog of 200 MB over a slow line takes longer than Node's default of 5 minutes for a whole request.
  { fetch: app.fetch, port: env.PORT, serverOptions: { requestTimeout: 30 * 60_000 } },
  (info) => {
    console.log(`API listening on http://localhost:${info.port}`)
  },
)

// Daily fetch of supplier files (only suppliers with a source and „täglich“ switched on).
const fetchSchedule = env.SUPPLIER_FETCH
  ? startFetchSchedule(
      { db, userId: null, secrets, files: { storage: new LocalFileStorage(env.FILE_STORAGE_DIR) } },
      { hour: env.SUPPLIER_FETCH_HOUR },
    )
  : null

/** Longest wait for running requests (e.g. an issue with PDF render) before exiting anyway. */
const SHUTDOWN_GRACE_MS = 25_000
let shuttingDown = false

function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  fetchSchedule?.stop()
  console.log(`${signal} received, shutting down (waiting for running requests)…`)
  const force = setTimeout(() => {
    console.error('Shutdown timed out, exiting.')
    process.exit(1)
  }, SHUTDOWN_GRACE_MS)
  force.unref()
  // Stop accepting connections, let running requests finish, close idle keep-alive sockets.
  server.close((error) => {
    void close()
      .catch((closeError: unknown) => console.error('Closing the database failed', closeError))
      .finally(() => process.exit(error ? 1 : 0))
  })
  if ('closeIdleConnections' in server) server.closeIdleConnections()
}
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
