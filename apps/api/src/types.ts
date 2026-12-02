import type { Auth } from './auth.ts'
import type { Db } from './db/client.ts'

export type SessionData = Auth['$Infer']['Session']

export type AppEnv = {
  Variables: {
    db: Db
    auth: Auth
    user: SessionData['user']
    session: SessionData['session']
  }
}
