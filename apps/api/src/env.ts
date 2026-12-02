import { z } from 'zod'

const boolish = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().min(1).regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL'),
  /** Secret for signing/encrypting sessions & tokens (>= 32 chars). `openssl rand -base64 32` */
  BETTER_AUTH_SECRET: z.string().min(32, 'must be at least 32 characters'),
  /** Public base URL of the API (as seen by the browser), e.g. https://app.example.com */
  BETTER_AUTH_URL: z.url(),
  /** Origin(s) of the web app, comma-separated. Used for CORS and Better Auth trusted origins. */
  WEB_ORIGIN: z
    .string()
    .default('http://localhost:5173')
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim().replace(/\/$/, ''))
        .filter(Boolean),
    )
    .pipe(z.array(z.url()).min(1)),
  /** Apply SQL migrations on startup. */
  RUN_MIGRATIONS: boolish.default(true),
  /** Base URL of the PDF render service (apps/pdf). */
  PDF_SERVICE_URL: z.url().default('http://localhost:3001'),
  /** Allow public e-mail/password sign-up. Set to false once the first admin exists. */
  AUTH_SIGN_UP_ENABLED: boolish.default(true),
})

export type Env = z.infer<typeof envSchema>

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source)
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid environment:\n${lines.join('\n')}`)
  }
  return parsed.data
}
