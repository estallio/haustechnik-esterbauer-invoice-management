import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { usesMockModel } from './model.ts'
import { attachRealtime } from './realtime.ts'

const config = loadConfig()
// Production must not silently fall back to the scripted test model.
if (usesMockModel(config) && process.env.NODE_ENV === 'production' && process.env.AGENT_ALLOW_MOCK !== 'true') {
  console.error('[agent] MISTRAL_API_KEY is not set (set AGENT_ALLOW_MOCK=true to run the scripted test model anyway).')
  process.exit(1)
}
const app = await createApp({ config })
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[agent] http://localhost:${info.port} → API ${config.apiUrl}`)
  console.log(
    usesMockModel(config)
      ? '[agent] MISTRAL_API_KEY not set: running with the scripted mock model (test mode).'
      : `[agent] model ${config.model} (Mistral, reasoning ${config.reasoningEffort}), ${config.databaseUrl ? 'threads in Postgres' : 'threads in memory'}`,
  )
})
// Live speech-to-text (WebSocket upgrade on /agent/transcribe/realtime).
attachRealtime(server as import('node:http').Server, { config })

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 10_000).unref()
  })
}
