import { z } from '@hono/zod-openapi'
import { CheckSchema } from '@hte/shared'
import type { Context } from 'hono'
import type { ServiceContext } from '../services/context.ts'
import type { AppEnv } from '../types.ts'

/** Uniform JSON error body of all API errors. */
export const ErrorSchema = z
  .object({
    /** Machine-readable code, e.g. `not_found`, `validation_error`, `number_conflict`, `version_conflict`. */
    error: z.string(),
    /** German, human-readable message. */
    message: z.string(),
    issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() })).optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    /** Document checks, e.g. the errors that block issuing (`issue_blocked`). */
    checks: z.array(CheckSchema).optional(),
  })
  .meta({ id: 'Error' })

const errorDescriptions = {
  401: 'Nicht angemeldet (`unauthorized`)',
  403: 'Keine Berechtigung (`forbidden`: nur Administratoren bzw. für Agents nicht erlaubt)',
  404: 'Nicht gefunden',
  409: 'Konflikt (Nummer vergeben, Version veraltet, `confirmation_required` mit `checks`)',
  413: 'Anfrage bzw. Datei zu groß (`payload_too_large`)',
  422: 'Ungültige Eingabe bzw. Ausstellen durch Prüfungen blockiert (`issue_blocked` mit `checks`)',
  429: 'Zu viele Anfragen (API-Schlüssel)',
  502: 'PDF-Dienst oder Mailserver fehlgeschlagen',
  503: 'PDF-Dienst ausgelastet (`busy`)',
} as const

type ErrorStatusCode = keyof typeof errorDescriptions
type ErrorResponse = { description: string; content: { 'application/json': { schema: typeof ErrorSchema } } }

/** OpenAPI error responses (all share `ErrorSchema`). 401, 403, 413 and 429 are always included. */
export function errorResponses<const S extends Exclude<ErrorStatusCode, 401 | 403 | 413 | 429>[]>(...statuses: S) {
  const out: Record<number, ErrorResponse> = {}
  for (const status of [401, 403, 413, 429, ...statuses] as ErrorStatusCode[]) {
    out[status] = { description: errorDescriptions[status], content: { 'application/json': { schema: ErrorSchema } } }
  }
  return out as { [K in 401 | 403 | 413 | 429 | S[number]]: ErrorResponse }
}

export const jsonContent = <T>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
})

export const jsonBody = <T>(schema: T, required = true) => ({
  required,
  content: { 'application/json': { schema } },
})

export const IdParamSchema = z.object({
  id: z.string().min(1).openapi({ param: { name: 'id', in: 'path' }, example: '0b9f0c8e-1d6f-4c0b-9d0a-3a1c2b4d5e6f' }),
})

/** `true`/`false` query flag. */
export const BooleanQuery = z.enum(['true', 'false']).optional()

export const security: Record<string, string[]>[] = [{ cookieAuth: [] }, { apiKey: [] }]

/**
 * Service context for the signed-in user of this request. Sessions act as `user`, API keys as `agent`;
 * `{ agent: true }` forces agent restrictions (MCP tools).
 */
export function serviceContext(c: Context<AppEnv>, options: { agent?: boolean } = {}): ServiceContext {
  const pdf = c.get('pdf')
  const files = c.get('files')
  const secrets = c.get('secrets')
  const mail = c.get('mail')
  const actor = c.get('actor')
  return {
    db: c.get('db'),
    userId: c.get('user').id,
    actor: options.agent ? { ...actor, kind: 'agent' } : actor,
    ...(pdf ? { pdf } : {}),
    ...(files ? { files } : {}),
    ...(secrets ? { secrets } : {}),
    ...(mail ? { mail } : {}),
  }
}

/** `Content-Disposition` with an ASCII fallback and the UTF-8 file name (RFC 6266). */
export function contentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  return `${disposition}; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}
