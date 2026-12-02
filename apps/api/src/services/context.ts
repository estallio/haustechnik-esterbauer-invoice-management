import type { Db } from '../db/client.ts'

/** Everything a service needs. REST routes and (later) MCP tools build one per request/call. */
export interface ServiceContext {
  db: Db
  /** Signed-in user (stored as `created_by`); `null` for system tasks. */
  userId: string | null
  /** Clock, injectable for tests. Default: `new Date()`. */
  now?: () => Date
  /** PDF render service (apps/pdf). */
  pdf?: PdfServiceConfig
}

export interface PdfServiceConfig {
  /** Base URL, e.g. `http://pdf:3001`. */
  url: string
  /** Injectable for tests. Default: global `fetch`. */
  fetch?: typeof fetch
  /** Request timeout in ms (default 60 s). */
  timeoutMs?: number
}

export const nowOf = (ctx: ServiceContext): Date => (ctx.now ? ctx.now() : new Date())

/** Database handle inside or outside a transaction. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db
