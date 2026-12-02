import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import type { Db } from './db/client.ts'
import { schema } from './db/client.ts'
import type { Env } from './env.ts'

export type AuthConfig = Pick<
  Env,
  'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL' | 'WEB_ORIGIN' | 'AUTH_SIGN_UP_ENABLED' | 'NODE_ENV'
>

export function createAuth(db: Db, config: AuthConfig) {
  return betterAuth({
    appName: 'Haustechnik Esterbauer',
    secret: config.BETTER_AUTH_SECRET,
    baseURL: config.BETTER_AUTH_URL,
    trustedOrigins: config.WEB_ORIGIN,
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      // TODO: Sign-up should later be restricted to admins (invite flow / admin plugin).
      // Until then it can be switched off via AUTH_SIGN_UP_ENABLED=false once the first user exists.
      disableSignUp: !config.AUTH_SIGN_UP_ENABLED,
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
    // admin()            from 'better-auth/plugins'  (roles, restrict sign-up to admins)
    // apiKey()           from '@better-auth/api-key' (service/agent access)
    // oauthProvider()/mcp() for MCP clients
    plugins: [],
  })
}

export type Auth = ReturnType<typeof createAuth>
