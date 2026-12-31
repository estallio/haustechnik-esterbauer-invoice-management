// Local development without Docker (`pnpm --filter @hte/api dev:local`): an embedded PGlite database on disk
// (`./data/pglite`), port 3300, a fixed DEVELOPMENT-ONLY auth secret. Every value can be overridden by the environment
// or `apps/api/.env.local`. Never use this for production (the API refuses `pglite:` with NODE_ENV=production).
//
// Test data: stop the API, then `pnpm --filter @hte/api seed:dev` (PGlite allows only one process per directory).
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Defaults of the local development mode (also used by `seed:dev`). */
export const DEV_LOCAL_DEFAULTS: Readonly<Record<string, string>> = {
  NODE_ENV: 'development',
  PORT: '3300',
  DATABASE_URL: 'pglite:./data/pglite',
  // DEVELOPMENT ONLY – a public value; production needs `openssl rand -base64 32`.
  BETTER_AUTH_SECRET: 'dev-only-insecure-secret-for-local-development',
  // DEVELOPMENT ONLY – every sign-in accepts this code, no mail server needed (the API refuses it in production).
  DEV_LOGIN_CODE: '123456',
  // The browser talks to the Vite dev server (apps/app), which proxies /api to this API.
  BETTER_AUTH_URL: 'http://localhost:5173',
  WEB_ORIGIN: 'http://localhost:5173,http://127.0.0.1:5173',
  // `PORT=3301 pnpm --filter @hte/pdf dev` (needs the Typst CLI) for PDF preview/issue.
  PDF_SERVICE_URL: 'http://localhost:3301',
  FILE_STORAGE_DIR: './data/files',
}

export function applyDevLocalDefaults(env: NodeJS.ProcessEnv = process.env): void {
  for (const [key, value] of Object.entries(DEV_LOCAL_DEFAULTS)) {
    if (env[key] === undefined || env[key] === '') env[key] = value
  }
}

// `tsx src/dev-local.ts`: start the API with these defaults.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  applyDevLocalDefaults()
  await import('./index.ts')
}
