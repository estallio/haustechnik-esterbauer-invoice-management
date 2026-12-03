import { existsSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

// Eval against the real model (needs MISTRAL_API_KEY; skipped otherwise). `pnpm --filter @hte/agent eval` reads the key
// from the environment or the repo's root `.env` (like `pnpm dev:agent`); it is never printed.
const rootEnv = new URL('../../.env', import.meta.url)
if (!process.env.MISTRAL_API_KEY && existsSync(rootEnv)) process.loadEnvFile(rootEnv)

export default defineConfig({ test: { include: ['test/**/*.eval.ts'], testTimeout: 300_000, hookTimeout: 60_000 } })
