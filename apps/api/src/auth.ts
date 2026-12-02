import { apiKey } from '@better-auth/api-key'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { bearer } from 'better-auth/plugins'
import { count } from 'drizzle-orm'
import type { Db } from './db/client.ts'
import { schema } from './db/client.ts'
import type { UserRole } from './db/schema/index.ts'
import type { Env } from './env.ts'

export type AuthConfig = Pick<Env, 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'WEB_ORIGIN' | 'NODE_ENV'>

/** Prefix of API keys (`hte_…`); also accepted as `Authorization: Bearer hte_…`. */
export const API_KEY_PREFIX = 'hte_'

/** Permissions of every API key: scope `agent` (agent restrictions, see `services/permissions.ts`). */
export const AGENT_KEY_PERMISSIONS = { scope: ['agent'] }

async function userCount(db: Db): Promise<number> {
  const [row] = await db.select({ value: count() }).from(schema.user)
  return row?.value ?? 0
}

/**
 * Better Auth: e-mail/password sign-in, sessions, API keys. There is no sign-up: users are created with
 * `pnpm --filter @hte/api user:create` (`users.ts`); the first user becomes admin.
 */
export function createAuth(db: Db, config: AuthConfig) {
  return betterAuth({
    appName: 'Haustechnik Esterbauer',
    secret: config.BETTER_AUTH_SECRET,
    baseURL: config.BETTER_AUTH_URL,
    trustedOrigins: config.WEB_ORIGIN,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: {
      enabled: true,
      // No public registration (`/api/auth/sign-up/email` answers with an error).
      disableSignUp: true,
      minPasswordLength: 10,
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
