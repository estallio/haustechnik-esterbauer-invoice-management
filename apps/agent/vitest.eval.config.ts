import { defineConfig } from 'vitest/config'

// Eval against the real model (needs MISTRAL_API_KEY; skipped otherwise). `pnpm --filter @hte/agent eval`
export default defineConfig({ test: { include: ['test/**/*.eval.ts'], testTimeout: 120_000 } })
