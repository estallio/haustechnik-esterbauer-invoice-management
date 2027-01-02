import { apiKey } from '@better-auth/api-key'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer, emailOTP } from 'better-auth/plugins'
import { count } from 'drizzle-orm'
import type { Db } from './db/client.ts'
import { schema } from './db/client.ts'
import type { UserRole } from './db/schema/index.ts'
import type { Env } from './env.ts'
import { LOGIN_CODE_MINUTES } from './services/mail.ts'
import type { LoginMailer } from './services/mail.ts'

export type AuthConfig = Pick<Env, 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'WEB_ORIGIN' | 'NODE_ENV'> & Partial<Pick<Env, 'DEV_LOGIN_CODE'>>

/** Prefix of API keys (`hte_…`); also accepted as `Authorization: Bearer hte_…`. */
export const API_KEY_PREFIX = 'hte_'

/** Permissions of every API key: scope `agent` (agent restrictions, see `services/permissions.ts`). */
export const AGENT_KEY_PERMISSIONS = { scope: ['agent'] }

/** Codes one address can request per hour; with 3 tries per code guessing one of a million codes is hopeless. */
export const MAX_CODES_PER_HOUR = 10
const HOUR_MS = 60 * 60_000

/** Counts the codes requested per address, whether or not it has an account (the answer must not tell). */
function codeLimiter() {
  const requests = new Map<string, number[]>()
  return (email: string, now = Date.now()): boolean => {
    if (requests.size > 5_000) for (const [key, times] of requests) if (times.at(-1)! <= now - HOUR_MS) requests.delete(key)
    const recent = (requests.get(email) ?? []).filter((time) => time > now - HOUR_MS)
    if (recent.length >= MAX_CODES_PER_HOUR) return false
    requests.set(email, [...recent, now])
    return true
  }
}

/** Days a session lasts without use. */
export const SESSION_DAYS = 365

const SEND_CODE_PATH = '/email-otp/send-verification-otp'

/** Endpoints of Better Auth nobody needs here: there are no passwords, and addresses are changed by the CLI. */
const DISABLED_PATHS = [
  '/email-otp/check-verification-otp',
  '/email-otp/verify-email',
  '/email-otp/request-password-reset',
  '/email-otp/reset-password',
  '/email-otp/request-email-change',
  '/email-otp/change-email',
  '/forget-password/email-otp',
  '/request-password-reset',
  '/reset-password',
  '/change-password',
  '/change-email',
]

async function userCount(db: Db): Promise<number> {
  const [row] = await db.select({ value: count() }).from(schema.user)
  return row?.value ?? 0
}

/**
 * Better Auth: sign-in with a 6-digit code sent by e-mail, sessions, API keys. No passwords and no sign-up: users are
 * created with `pnpm --filter @hte/api user:create` (`users.ts`); the first user becomes admin.
 */
export function createAuth(db: Db, config: AuthConfig, mailer: LoginMailer | null = null) {
  const mayRequestCode = codeLimiter()
  const devCode = config.NODE_ENV === 'production' ? undefined : config.DEV_LOGIN_CODE
  return betterAuth({
    appName: 'Haustechnik Esterbauer',
    secret: config.BETTER_AUTH_SECRET,
    baseURL: config.BETTER_AUTH_URL,
    trustedOrigins: config.WEB_ORIGIN,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    disabledPaths: DISABLED_PATHS,
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== SEND_CODE_PATH) return
        const { email, type } = (ctx.body ?? {}) as { email?: unknown; type?: unknown }
        if (type !== 'sign-in' || typeof email !== 'string') throw new APIError('BAD_REQUEST', { code: 'INVALID_REQUEST', message: 'Ungültige Anfrage.' })
        if (config.NODE_ENV === 'production' && !(await mailer?.ready())) {
          throw new APIError('SERVICE_UNAVAILABLE', { code: 'MAIL_NOT_CONFIGURED', message: 'Der E-Mail-Versand ist auf dem Server nicht eingerichtet.' })
        }
        if (!devCode && !mayRequestCode(email.trim().toLowerCase())) {
          throw new APIError('TOO_MANY_REQUESTS', { code: 'TOO_MANY_CODES', message: 'Zu viele Codes angefordert. Bitte in einer Stunde noch einmal versuchen.' })
        }
      }),
    },
    user: {
      additionalFields: {
        // `admin` | `user`; set by `user:create` (input: false: never from a request). See databaseHooks below.
        role: { type: 'string', required: false, defaultValue: 'user', input: false },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            // Users are created by the CLI only (no endpoint context); refuse anything coming in over HTTP.
            if (ctx?.path) return false
            const existing = await userCount(db)
            const role: UserRole = existing === 0 || (user as { role?: unknown }).role === 'admin' ? 'admin' : 'user'
            return { data: { ...user, role } }
          },
        },
      },
    },
    session: {
      // A year without use; every day of use starts it again, so nobody has to sign in regularly. (Browsers keep cookies
      // for at most 400 days.) A lost device: `user:create --update --email … --sign-out`.
      expiresIn: SESSION_DAYS * 24 * 60 * 60,
      updateAge: 60 * 60 * 24, // refresh daily
    },
    advanced: {
      // Behind Caddy/HTTPS in production -> secure cookies.
      useSecureCookies: config.NODE_ENV === 'production' && config.BETTER_AUTH_URL.startsWith('https://'),
    },
    // ---- Plugins (add later, each usually needs a schema addition + `pnpm db:generate`) ----
    // passkey()          from '@better-auth/passkey'
    // twoFactor()        from 'better-auth/plugins'
    // oauthProvider()/mcp() for MCP clients
    plugins: [
      // `POST /api/auth/email-otp/send-verification-otp` { email, type: 'sign-in' }, then `POST /api/auth/sign-in/email-otp`
      // { email, otp }. An unknown address gets the same answer, but no mail. After 3 wrong tries the code is void.
      emailOTP({
        otpLength: 6,
        expiresIn: LOGIN_CODE_MINUTES * 60,
        allowedAttempts: 3,
        disableSignUp: true,
        storeOTP: 'hashed',
        // Per IP address; an office shares one.
        rateLimit: { window: 60, max: 10 },
        ...(devCode ? { generateOTP: () => devCode } : {}),
        // Not awaited: the time to send would tell whether the address has an account.
        sendVerificationOTP: async ({ email, otp }) => {
          void (async () => {
            if (mailer && (await mailer.ready())) await mailer.send(email, otp)
            else if (config.NODE_ENV === 'development') console.log(`[dev] Anmeldecode für ${email}: ${otp}`)
          })().catch((error: unknown) => {
            console.error('Sign-in code could not be sent:', error instanceof Error ? error.message : 'unknown error')
          })
        },
      }),
      // `Authorization: Bearer <session token>` is accepted like the session cookie (full user session). The token is
      // the `set-auth-token` response header of sign-in.
      bearer(),
      // Long-lived keys for agents: `POST /api/auth/api-key/create` (signed in) → `{ key: 'hte_…' }`. Sent as
      // `x-api-key: hte_…` or `Authorization: Bearer hte_…`; verified in `middleware/require-session.ts`. Keys don't
      // create sessions (no access to /api/auth/*); every key acts as agent (scope `agent`).
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        enableSessionForAPIKeys: false,
        permissions: { defaultPermissions: AGENT_KEY_PERMISSIONS },
        rateLimit: { enabled: true, timeWindow: 60_000, maxRequests: 600 },
      }),
    ],
  })
}

export type Auth = ReturnType<typeof createAuth>
