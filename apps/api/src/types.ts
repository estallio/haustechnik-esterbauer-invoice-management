import type { Auth } from './auth.ts'
import type { Db } from './db/client.ts'
import type { PdfServiceConfig } from './services/context.ts'

export type SessionData = Auth['$Infer']['Session']

export type AppEnv = {
  Variables: {
    db: Db
    auth: Auth
    pdf: PdfServiceConfig | undefined
    user: SessionData['user']
    session: SessionData['session']
  }
}
