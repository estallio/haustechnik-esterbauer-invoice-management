// Typed service errors with German messages. REST maps `code` to an HTTP status (see `httpStatusOf`),
// MCP tools return `message` as tool error text.
import type { Check } from '@hte/shared'

export type ServiceErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'busy'
  /** Deleting/renumbering an exported invoice without `confirm: true` (checks explain why). */
  | 'confirmation_required'
  /** Invoice status SENT/PAID/CANCELLED before the export (check `STATUS_REQUIRES_EXPORT`). */
  | 'status_requires_export'
  | 'not_found'
  | 'validation_error'
  | 'number_conflict'
  | 'version_conflict'
  | 'conflict'
  | 'company_not_configured'
  | 'pdf_service_error'
  /** Export blocked by checks with severity `error` (the checks are attached). */
  | 'export_blocked'

export interface ValidationIssue {
  path: (string | number)[]
  message: string
}

export class ServiceError extends Error {
  readonly code: ServiceErrorCode
  readonly details: Record<string, unknown> | undefined
  readonly issues: ValidationIssue[] | undefined
  /** Document checks (e.g. why an export is blocked). */
  readonly checks: Check[] | undefined

  constructor(
    code: ServiceErrorCode,
    message: string,
    extra: { details?: Record<string, unknown>; issues?: ValidationIssue[]; checks?: Check[]; cause?: unknown } = {},
  ) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause })
    this.name = 'ServiceError'
    this.code = code
    this.details = extra.details
    this.issues = extra.issues
    this.checks = extra.checks
  }
}

export const notFound = (message: string) => new ServiceError('not_found', message)

export type ErrorStatus = 401 | 403 | 404 | 409 | 422 | 429 | 502 | 503

export function httpStatusOf(code: ServiceErrorCode): ErrorStatus {
  switch (code) {
    case 'unauthorized':
      return 401
    case 'forbidden':
      return 403
    case 'not_found':
      return 404
    case 'number_conflict':
    case 'version_conflict':
    case 'conflict':
    case 'confirmation_required':
      return 409
    case 'validation_error':
    case 'company_not_configured':
    case 'export_blocked':
    case 'status_requires_export':
      return 422
    case 'rate_limited':
      return 429
    case 'pdf_service_error':
      return 502
    case 'busy':
      return 503
  }
}

/** Converts zod issues to a compact, serializable form. */
export function toIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): ValidationIssue[] {
  return issues.map((issue) => ({
    path: issue.path.map((p) => (typeof p === 'number' ? p : String(p))),
    message: issue.message,
  }))
}

/** Parses with a zod schema; throws a `validation_error` ServiceError with German summary on failure. */
export function parseOrThrow<T>(
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } } },
  value: unknown,
  what: string,
): T {
  const result = schema.safeParse(value)
  if (result.success) return result.data
  const issues = toIssues(result.error.issues)
  const first = issues[0]
  const where = first && first.path.length > 0 ? ` (${first.path.join('.')})` : ''
  throw new ServiceError('validation_error', `${what} ist ungültig${where}: ${first?.message ?? 'unbekannter Fehler'}`, { issues })
}

/** Postgres unique violation (SQLSTATE 23505), also when wrapped by drizzle. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  for (let i = 0; i < 5 && current; i++) {
    if (typeof current === 'object' && current !== null && (current as { code?: unknown }).code === '23505') return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}
