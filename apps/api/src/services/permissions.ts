// Permissions: roles (`admin` / `user`) and the agent restrictions. Agents (MCP tools and REST requests with an API
// key) may only work on drafts: create drafts (status DRAFT, numbers by the system), edit and delete documents that are
// DRAFT and were never issued (no number changes, status only DRAFT), attach files, and issue (assigns the number,
// freezes the PDF). Everything else (status changes, issued documents, deleting customers/files, settings,
// import, …) is done by people.
import type { ServiceContext } from './context.ts'
import { actorOf } from './context.ts'
import { ServiceError } from './errors.ts'

export const isAgent = (ctx: Pick<ServiceContext, 'actor'>): boolean => actorOf(ctx).kind === 'agent'

export function forbidden(message: string, details?: Record<string, unknown>): ServiceError {
  return new ServiceError('forbidden', message, details ? { details } : {})
}

/** Agents may not do this at all. */
export function forbidAgent(ctx: Pick<ServiceContext, 'actor'>, action: string): void {
  if (isAgent(ctx)) throw forbidden(`${action} ist für Agents (MCP/API-Schlüssel) nicht erlaubt – bitte in der App erledigen.`)
}

/** Only admins (never agents). */
export function requireAdmin(ctx: Pick<ServiceContext, 'actor'>, action: string): void {
  forbidAgent(ctx, action)
  if (actorOf(ctx).role !== 'admin') throw forbidden(`${action} ist nur für Administratoren erlaubt.`)
}
