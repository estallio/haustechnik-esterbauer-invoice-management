import { z } from 'zod'

const boolish = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')

/** Marker of the placeholder values in `.env.example`; rejected in production. */
const PLACEHOLDER = /change-?me/i

const optionalText = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined)

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    /**
     * Full connection URL. Special characters in user/password must be percent-encoded – or leave it empty and set
     * `DATABASE_HOST`, `DATABASE_PORT`, `DATABASE_USER`, `DATABASE_PASSWORD`, `DATABASE_NAME` (encoded automatically;
     * docker-compose.yml does this).
     */
    DATABASE_URL: z
      .string()
      // `pglite:<dir>`: embedded PGlite database for local development (see db/client.ts `openDatabase`).
      .regex(/^(postgres(ql)?:\/\/|pglite:)/, 'must be a postgres:// URL (or pglite:<dir> in development)')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    DATABASE_HOST: z.string().min(1).optional(),
    DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
    DATABASE_USER: z.string().min(1).optional(),
    DATABASE_PASSWORD: z.string().optional(),
    DATABASE_NAME: z.string().min(1).optional(),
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
    /** Mail server for the sign-in codes; without it codes come only from the CLI (`user:code`). */
    SMTP_HOST: optionalText,
    /** 587 = STARTTLS (required), 465 = TLS. */
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_USER: optionalText,
    SMTP_PASSWORD: optionalText,
    /** Sender, e.g. `Haustechnik Esterbauer <app@example.com>`. */
    SMTP_FROM: optionalText,
    /** DEVELOPMENT ONLY: this code is always the sign-in code (set by `dev:local`); refused in production. */
    DEV_LOGIN_CODE: z
      .string()
      .regex(/^\d{6}$/, 'must have 6 digits')
      .optional()
      .or(z.literal('').transform(() => undefined)),
    /** Apply SQL migrations on startup. */
    RUN_MIGRATIONS: boolish.default(true),
    /** Base URL of the PDF render service (apps/pdf). */
    PDF_SERVICE_URL: z.url().default('http://localhost:3001'),
    /** Timeout of one PDF render in ms (issue and preview). */
    PDF_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(20_000),
    /** PDF renders (issue/preview) running at the same time; more are queued briefly, then answered with 503. */
    PDF_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    /** Directory of the file storage (uploads, issued PDFs); in Docker a volume (`/data/files`). */
    FILE_STORAGE_DIR: z.string().min(1).default('./data/files'),
    /** Largest file (upload) in MB. */
    FILE_MAX_MB: z.coerce.number().min(1).max(200).default(20),
    /** Largest file agents may attach (MCP sends it Base64-encoded) in MB. */
    AGENT_FILE_MAX_MB: z.coerce.number().min(1).max(50).default(5),
    /** Largest catalog upload (Datanorm ZIP or file) in MB. */
    CATALOG_MAX_MB: z.coerce.number().min(1).max(2000).default(200),
    /** Daily automatic fetch of supplier files (suppliers with a source and „täglich“). */
    SUPPLIER_FETCH: boolish.default(true),
    /** From this hour (Vienna time) on the daily fetch runs. */
    SUPPLIER_FETCH_HOUR: z.coerce.number().int().min(0).max(23).default(5),
    /**
     * Key for stored supplier/mailbox access data (32 bytes, Base64: `openssl rand -base64 32`). Optional: without it
     * the key is derived from BETTER_AUTH_SECRET. Changing it makes stored access data unreadable (enter them again).
     */
    SUPPLIER_SECRET_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, Base64 (openssl rand -base64 32)')
      .optional()
      .or(z.literal('').transform(() => undefined)),
  })
  .superRefine((env, ctx) => {
    const hasUrl = env.DATABASE_URL !== undefined
    const hasParts = env.DATABASE_HOST !== undefined && env.DATABASE_USER !== undefined && env.DATABASE_NAME !== undefined
    if (!hasUrl && !hasParts) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'set DATABASE_URL or DATABASE_HOST + DATABASE_USER + DATABASE_PASSWORD + DATABASE_NAME',
      })
    }
    if (env.SMTP_HOST && !env.SMTP_FROM) ctx.addIssue({ code: 'custom', path: ['SMTP_FROM'], message: 'set the sender address together with SMTP_HOST' })
    if (env.NODE_ENV !== 'production') return
    if (env.DEV_LOGIN_CODE) ctx.addIssue({ code: 'custom', path: ['DEV_LOGIN_CODE'], message: 'is for local development only – remove it' })
    if (env.DATABASE_URL?.startsWith('pglite:')) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_URL'], message: 'pglite: is for local development only – use PostgreSQL in production' })
    }
    if (PLACEHOLDER.test(env.BETTER_AUTH_SECRET)) {
      ctx.addIssue({ code: 'custom', path: ['BETTER_AUTH_SECRET'], message: 'placeholder from .env.example – set a random secret (openssl rand -base64 32)' })
    }
    const password = hasUrl ? passwordOfUrl(env.DATABASE_URL!) : env.DATABASE_PASSWORD
    if (password !== undefined && PLACEHOLDER.test(password)) {
      ctx.addIssue({ code: 'custom', path: ['DATABASE_PASSWORD'], message: 'placeholder password from .env.example – set POSTGRES_PASSWORD' })
    }
  })
  .transform(({ DATABASE_URL, DATABASE_HOST, DATABASE_PORT, DATABASE_USER, DATABASE_PASSWORD, DATABASE_NAME, ...rest }) => ({
    ...rest,
    DATABASE_URL:
      DATABASE_URL ??
      databaseUrl({ host: DATABASE_HOST!, port: DATABASE_PORT, user: DATABASE_USER!, password: DATABASE_PASSWORD ?? '', database: DATABASE_NAME! }),
  }))

export type Env = z.infer<typeof envSchema>

function passwordOfUrl(url: string): string | undefined {
  try {
    return decodeURIComponent(new URL(url).password)
  } catch {
    return undefined
  }
}

/** postgres:// URL with percent-encoded credentials (passwords may contain `@`, `/`, `#`, `%`, …). */
export function databaseUrl(parts: { host: string; port: number; user: string; password: string; database: string }): string {
  const auth = `${encodeURIComponent(parts.user)}${parts.password ? `:${encodeURIComponent(parts.password)}` : ''}`
  return `postgres://${auth}@${parts.host}:${parts.port}/${encodeURIComponent(parts.database)}`
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = envSchema.safeParse(source)
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`)
    throw new Error(`Invalid environment:\n${lines.join('\n')}`)
  }
  return parsed.data
}
