// Small typed fetch wrapper: same-origin requests with the session cookie, JSON in/out, one error type.
import type { Check } from '@hte/shared'

/** Error body of the API (`{ error, message, issues?, checks? }`); Better Auth answers `{ code, message }`. */
export interface ApiErrorBody {
  error: string
  message: string
  issues?: { path: (string | number)[]; message: string }[]
  details?: Record<string, unknown>
  checks?: Check[]
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly issues: ApiErrorBody['issues']
  readonly details: ApiErrorBody['details']
  readonly checks: Check[]

  constructor(status: number, body: ApiErrorBody) {
    super(body.message)
    this.name = 'ApiError'
    this.status = status
    this.code = body.error
    this.issues = body.issues
    this.details = body.details
    this.checks = body.checks ?? []
  }
}

export const isApiError = (error: unknown): error is ApiError => error instanceof ApiError

type QueryValue = string | number | boolean | null | undefined | readonly (string | number)[]
export type QueryParams = Record<string, QueryValue>

export interface RequestOptions {
  query?: QueryParams
  /** JSON body (or `FormData` for uploads). */
  body?: unknown
  signal?: AbortSignal
}

let unauthorizedHandler: ((path: string) => void) | null = null

/** Called on every 401 outside `/api/auth/*` (session expired → back to the login). */
export function setUnauthorizedHandler(handler: ((path: string) => void) | null): void {
  unauthorizedHandler = handler
}

export function buildUrl(path: string, query?: QueryParams): string {
  if (!query) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) for (const v of value) params.append(key, String(v))
    else params.set(key, String(value))
  }
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

const STATUS_MESSAGES: Record<number, string> = {
  401: 'Nicht angemeldet.',
  403: 'Keine Berechtigung.',
  404: 'Nicht gefunden.',
  413: 'Die Anfrage ist zu groß.',
  429: 'Zu viele Anfragen – bitte kurz warten.',
  502: 'Der PDF-Dienst ist nicht erreichbar.',
  503: 'Der Server ist ausgelastet – bitte gleich noch einmal versuchen.',
}

async function errorFromResponse(res: Response): Promise<ApiError> {
  let body: Partial<ApiErrorBody> & { code?: string } = {}
  let isJson = false
  try {
    body = (await res.json()) as typeof body
    isJson = true
  } catch {
    // not JSON (proxy error page, …)
  }
  // 502/503/504 without our JSON body come from a proxy in front of the API (e.g. Vite dev server, reverse proxy):
  // the API itself is down – not the PDF service, which the API reports as JSON 502.
  if (!isJson && (res.status === 502 || res.status === 503 || res.status === 504)) {
    return new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar. Bitte Verbindung prüfen.' } as ApiErrorBody)
  }
  const code = body.error ?? body.code ?? `http_${res.status}`
  const message = body.message || STATUS_MESSAGES[res.status] || `Fehler ${res.status} vom Server.`
  return new ApiError(res.status, { ...body, error: code, message } as ApiErrorBody)
}

export async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const { query, body, signal } = options
  const headers: Record<string, string> = { accept: 'application/json' }
  let payload: BodyInit | undefined
  if (body instanceof FormData) payload = body
  else if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  let res: Response
  try {
    res = await fetch(buildUrl(path, query), { method, headers, body: payload, signal, credentials: 'include' })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar. Bitte Verbindung prüfen.' })
  }
  if (!res.ok) {
    const error = await errorFromResponse(res)
    if (res.status === 401 && !path.startsWith('/api/auth/') && path !== '/api/me') unauthorizedHandler?.(path)
    throw error
  }
  if (res.status === 204) return undefined as T
  const type = res.headers.get('content-type') ?? ''
  return (type.includes('application/json') ? await res.json() : undefined) as T
}

/** Binary response (PDF preview) with the same error handling as JSON requests. */
export async function fetchBlob(path: string, signal?: AbortSignal): Promise<Blob> {
  let res: Response
  try {
    res = await fetch(path, { credentials: 'include', signal, headers: { accept: 'application/pdf, application/json' } })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(0, { error: 'network_error', message: 'Der Server ist nicht erreichbar. Bitte Verbindung prüfen.' })
  }
  if (!res.ok) {
    const error = await errorFromResponse(res)
    if (res.status === 401) unauthorizedHandler?.(path)
    throw error
  }
  return res.blob()
}

export const api = {
  get: <T>(path: string, query?: QueryParams, signal?: AbortSignal) => request<T>('GET', path, { query, signal }),
  post: <T>(path: string, body?: unknown, query?: QueryParams) => request<T>('POST', path, { body: body ?? {}, query }),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, { body }),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
  delete: <T>(path: string, query?: QueryParams) => request<T>('DELETE', path, { query }),
}
