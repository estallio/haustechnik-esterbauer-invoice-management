import { apiKey } from '@better-auth/api-key'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { bearer } from 'better-auth/plugins'
import { count } from 'drizzle-orm'
import type { Db } from './db/client.ts'
import { schema } from './db/client.ts'
import type { UserRole } from './db/schema/index.ts'
import type { Env } from './env.ts'

export type AuthConfig = Pick<
  Env,
  'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'WEB_ORIGIN' | 'AUTH_SIGN_UP_ENABLED' | 'NODE_ENV'
>

/** Prefix of API keys (`hte_…`); also accepted as `Authorization: Bearer hte_…`. */
export const API_KEY_PREFIX = 'hte_'

/** Permissions of every API key: scope `agent` (agent restrictions, see `services/permissions.ts`). */
export const AGENT_KEY_PERMISSIONS = { scope: ['agent'] }

const SIGN_UP_PATH = '/sign-up/email'

async function userCount(db: Db): Promise<number> {
  const [row] = await db.select({ value: count() }).from(schema.user)
  return row?.value ?? 0
}

export function createAuth(db: Db, config: AuthConfig) {
  /**
   * Public sign-up is open only while no user exists (the first account becomes admin) or if
   * `AUTH_SIGN_UP_ENABLED=true`. Further accounts: `pnpm --filter @hte/api user:create` (bypasses this check).
   */
  const signUpAllowed = async () => config.AUTH_SIGN_UP_ENABLED || (await userCount(db)) === 0

  return betterAuth({
    appName: 'Haustechnik Esterbauer',
    secret: config.BETTER_AUTH_SECRET,
    baseURL: config.BETTER_AUTH_URL,
    trustedOrigins: config.WEB_ORIGIN,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
    },
    user: {
      additionalFields: {
        // `admin` | `user`; never settable via sign-up (input: false). See databaseHooks below.
        role: { type: 'string', required: false, defaultValue: 'user', input: false },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === SIGN_UP_PATH && !(await signUpAllowed())) {
          throw new APIError('FORBIDDEN', {
            code: 'SIGN_UP_DISABLED',
            message: 'Die Registrierung ist geschlossen. Neue Benutzer legt ein Administrator an (pnpm --filter @hte/api user:create).',
          })
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            const existing = await userCount(db)
            // Second guard right before the insert (sign-up only; the CLI creates users without an endpoint context).
            if (ctx?.path === SIGN_UP_PATH && !config.AUTH_SIGN_UP_ENABLED && existing > 0) return false
            const role: UserRole = existing === 0 || (user as { role?: unknown }).role === 'admin' ? 'admin' : 'user'
            return { data: { ...user, role } }
          },
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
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
