import type { Db } from '../db/client.ts'
import type { UserRole } from '../db/schema/index.ts'
import type { RenderLimiter } from './limiter.ts'
import type { MailConnectors } from './mail.ts'
import type { SecretBox } from './secrets.ts'
import type { FileStorage } from './storage.ts'

/**
 * Who performs an action:
 * - `user`: a person signed in with a session (cookie / bearer session token),
 * - `agent`: MCP tools (always) and REST requests with an API key – may only work on drafts that were never issued
 *   (see `permissions.ts`),
 * - `system`: internal calls (CLI, tests) – no restrictions.
 */
export interface Actor {
  kind: 'user' | 'agent' | 'system'
  role: UserRole
}

export const SYSTEM_ACTOR: Actor = { kind: 'system', role: 'admin' }

/** Everything a service needs. REST routes and MCP tools build one per request/call. */
export interface ServiceContext {
  db: Db
  /** Signed-in user (stored as `created_by`, audit log); `null` for system tasks. */
  userId: string | null
  /** Acting user/agent; missing = `SYSTEM_ACTOR` (internal calls). */
  actor?: Actor
  /** Clock, injectable for tests. Default: `new Date()`. */
  now?: () => Date
  /** PDF render service (apps/pdf). */
  pdf?: PdfServiceConfig
  /** File storage (uploads, issued PDFs). */
  files?: FilesConfig
  /** Encryption of stored access data (supplier portals, mail account). */
  secrets?: SecretBox
  /** Mail server connections, injectable for tests. Default: real SMTP and IMAP. */
  mail?: MailConnectors
}

export interface FilesConfig {
  storage: FileStorage
  /** Largest file in bytes (default 20 MB). */
  maxBytes?: number
  /** Largest file agents (MCP, API keys) may attach, in bytes (default 5 MB; MCP sends it Base64-encoded). */
  agentMaxBytes?: number
}

export interface PdfServiceConfig {
  /** Base URL, e.g. `http://pdf:3001`. */
  url: string
  /** Injectable for tests. Default: global `fetch`. */
  fetch?: typeof fetch
  /** Timeout of one render in ms (default 20 s). */
  timeoutMs?: number
  /** Bounds concurrent renders (default: a shared limiter with 4 slots). */
  limiter?: RenderLimiter
}

export const nowOf = (ctx: ServiceContext): Date => (ctx.now ? ctx.now() : new Date())

export const actorOf = (ctx: Pick<ServiceContext, 'actor'>): Actor => ctx.actor ?? SYSTEM_ACTOR

/** Database handle inside or outside a transaction. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0] | Db
