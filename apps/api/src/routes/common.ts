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
    /** Document checks, e.g. the errors that block an export (`export_blocked`). */
    checks: z.array(CheckSchema).optional(),
  })
  .meta({ id: 'Error' })

const errorDescriptions = {
  401: 'Nicht angemeldet',
  404: 'Nicht gefunden',
  409: 'Konflikt (Nummer vergeben, Version veraltet)',
  422: 'Ungültige Eingabe bzw. Export durch Prüfungen blockiert (`export_blocked` mit `checks`)',
  502: 'PDF-Dienst fehlgeschlagen',
} as const

/** OpenAPI error responses (all share `ErrorSchema`). 401 is always included. */
export function errorResponses<const S extends (404 | 409 | 422 | 502)[]>(...statuses: S) {
  const out: Record<number, { description: string; content: { 'application/json': { schema: typeof ErrorSchema } } }> = {}
  for (const status of [401, ...statuses] as (keyof typeof errorDescriptions)[]) {
    out[status] = { description: errorDescriptions[status], content: { 'application/json': { schema: ErrorSchema } } }
  }
  return out as { [K in 401 | S[number]]: { description: string; content: { 'application/json': { schema: typeof ErrorSchema } } } }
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

export const security = [{ cookieAuth: [] }]

/** Service context for the signed-in user of this request. */
export function serviceContext(c: Context<AppEnv>): ServiceContext {
  const pdf = c.get('pdf')
  return { db: c.get('db'), userId: c.get('user').id, ...(pdf ? { pdf } : {}) }
}
