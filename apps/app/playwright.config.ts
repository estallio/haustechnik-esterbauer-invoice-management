import { defineConfig, devices } from '@playwright/test'

// Smoke test against a real API (PGlite dev mode, own database `data/e2e-pglite`, seeded), the PDF service (needs the
// Typst CLI) and the Vite dev server. Ports 3310/3311/5180 so it doesn't collide with `pnpm dev:local` / `pnpm dev:app`.
const API_PORT = 3310
const PDF_PORT = 3311
const APP_PORT = 5180
const APP_URL = `http://localhost:${APP_PORT}`

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: APP_URL, ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
  webServer: [
    {
      command: 'node --import tsx src/index.ts',
      cwd: '../pdf',
      url: `http://localhost:${PDF_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: { PORT: String(PDF_PORT) },
    },
    {
      command: 'node --import tsx src/cli/seed-dev.ts && node --import tsx src/dev-local.ts',
      cwd: '../api',
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        PORT: String(API_PORT),
        DATABASE_URL: 'pglite:./data/e2e-pglite',
        FILE_STORAGE_DIR: './data/e2e-files',
        WEB_ORIGIN: APP_URL,
        BETTER_AUTH_URL: APP_URL,
        PDF_SERVICE_URL: `http://localhost:${PDF_PORT}`,
      },
    },
    {
      command: `pnpm exec vite --port ${APP_PORT} --strictPort --bypass-lock`,
      url: APP_URL,
      reuseExistingServer: !process.env.CI,
      env: { HTE_API_URL: `http://localhost:${API_PORT}`, HTE_APP_PORT: String(APP_PORT) },
    },
  ],
})
