import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { createAuth } from './auth.ts'
import { createDb } from './db/client.ts'
import { runMigrations } from './db/migrate.ts'
import { loadEnv } from './env.ts'

const env = loadEnv()

if (env.RUN_MIGRATIONS) {
  await runMigrations(env.DATABASE_URL)
  console.log('Migrations applied')
}

const { db, close } = createDb(env.DATABASE_URL)
const auth = createAuth(db, env)
const app = createApp({ db, auth, webOrigins: env.WEB_ORIGIN, pdf: { url: env.PDF_SERVICE_URL } })

const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`API listening on http://localhost:${info.port}`)
})

const shutdown = () => {
  server.close(() => void close().finally(() => process.exit(0)))
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
