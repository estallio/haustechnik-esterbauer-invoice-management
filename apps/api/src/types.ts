import type { Auth } from './auth.ts'
import type { Db } from './db/client.ts'
import type { UserRole } from './db/schema/index.ts'
import type { Actor, FilesConfig, PdfServiceConfig } from './services/context.ts'
import type { MailConnectors } from './services/mail.ts'
import type { SecretBox } from './services/secrets.ts'

/** Signed-in user of a request (session or API key). */
export interface RequestUser {
  id: string
  email: string
  name: string
  role: UserRole
}

export type AppEnv = {
  Variables: {
    db: Db
    auth: Auth
    pdf: PdfServiceConfig | undefined
    files: FilesConfig | undefined
    secrets: SecretBox | undefined
    mail: MailConnectors | undefined
    user: RequestUser
    /** `user` for sessions, `agent` for API keys (MCP sets `agent` itself). */
    actor: Actor
    /** How the request authenticated. */
    authMethod: 'session' | 'api_key'
  }
}
