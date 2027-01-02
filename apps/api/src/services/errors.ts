// Typed service errors with German messages. REST maps `code` to an HTTP status (see `httpStatusOf`),
// MCP tools return `message` as tool error text.
import type { Check } from '@hte/shared'

export type ServiceErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'busy'
  /** Deleting/renumbering an issued invoice without `confirm: true` (checks explain why). */
  | 'confirmation_required'
  /** File (or base64 content) larger than allowed. */
  | 'payload_too_large'
  | 'not_found'
  | 'validation_error'
  | 'number_conflict'
  | 'version_conflict'
  | 'conflict'
  | 'company_not_configured'
  | 'pdf_service_error'
  /** The mail server refused or was not reachable. */
  | 'mail_error'
  /** Issue blocked by checks with severity `error` (the checks are attached). */
  | 'issue_blocked'

export interface ValidationIssue {
  path: (string | number)[]
  message: string
}

export class ServiceError extends Error {
  readonly code: ServiceErrorCode
  readonly details: Record<string, unknown> | undefined
  readonly issues: ValidationIssue[] | undefined
  /** Document checks (e.g. why issuing is blocked). */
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

export type ErrorStatus = 401 | 403 | 404 | 409 | 413 | 422 | 429 | 502 | 503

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
    case 'payload_too_large':
      return 413
    case 'validation_error':
    case 'company_not_configured':
    case 'issue_blocked':
      return 422
    case 'rate_limited':
      return 429
    case 'mail_error':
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

/** The error (or one of its causes: drizzle wraps driver errors) has one of these SQLSTATE codes. */
function hasSqlState(error: unknown, codes: readonly string[]): boolean {
  let current: unknown = error
  for (let i = 0; i < 5 && current; i++) {
    if (typeof current === 'object' && current !== null && codes.includes((current as { code?: unknown }).code as string)) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/** Postgres unique violation (SQLSTATE 23505), also when wrapped by drizzle. */
export const isUniqueViolation = (error: unknown): boolean => hasSqlState(error, ['23505'])

/**
 * The `ServiceError` to report for any thrown error, `null` if it is an internal one. Text that PostgreSQL cannot store
 * (NUL characters; SQLSTATE 22021 in text, 22P05 in jsonb) is an input error.
 */
export function asServiceError(error: unknown): ServiceError | null {
  if (error instanceof ServiceError) return error
  if (hasSqlState(error, ['22021', '22P05'])) {
    return new ServiceError('validation_error', 'Der Text enthält ungültige Zeichen (NUL) – bitte entfernen.', { cause: error })
  }
  return null
}
