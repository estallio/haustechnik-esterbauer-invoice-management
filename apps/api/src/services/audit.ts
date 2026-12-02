// Append-only audit log (table `audit_log`; UPDATE/DELETE are rejected by triggers): issues, renumbering, content
// changes (`edit`) and deletion of issued documents, imported issued numbers. (Entries written before the rename say
// `export`.)
import type { DocumentType } from '@hte/shared'
import { auditLog } from '../db/schema/index.ts'
import type { AuditAction } from '../db/schema/index.ts'
import type { ServiceContext, Tx } from './context.ts'
import { actorOf, nowOf } from './context.ts'

export interface AuditEntry {
  action: AuditAction
  documentId: string
  documentType: DocumentType
  number: string | null
  previousNumber?: string | null
  reason?: string | null
  details?: Record<string, unknown>
}

export async function appendAudit(tx: Tx, ctx: ServiceContext, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    at: nowOf(ctx),
    action: entry.action,
    documentId: entry.documentId,
    documentType: entry.documentType,
    number: entry.number,
    previousNumber: entry.previousNumber ?? null,
    userId: ctx.userId,
    actor: actorOf(ctx).kind,
    reason: entry.reason?.trim() || null,
    details: entry.details ?? null,
  })
}
