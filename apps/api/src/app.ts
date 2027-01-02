import { OpenAPIHono } from '@hono/zod-openapi'
import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { Auth } from './auth.ts'
import type { Db } from './db/client.ts'
import { requireSession } from './middleware/require-session.ts'
import { registerAnalysis } from './routes/analysis.ts'
import { registerAssistantChats } from './routes/assistantChats.ts'
import { DEFAULT_CATALOG_MAX_BYTES, registerCatalog } from './routes/catalog.ts'
import { registerCustomers } from './routes/customers.ts'
import { registerDocuments } from './routes/documents.ts'
import { registerFiles } from './routes/files.ts'
import { registerHealth } from './routes/health.ts'
import { registerImport } from './routes/import.ts'
import { registerMail } from './routes/mail.ts'
import { registerMcp } from './routes/mcp.ts'
import { registerMe } from './routes/me.ts'
import { registerSettings } from './routes/settings.ts'
import type { FilesConfig, PdfServiceConfig } from './services/context.ts'
import type { MailConnectors } from './services/mail.ts'
import type { SecretBox } from './services/secrets.ts'
import { asServiceError, httpStatusOf } from './services/errors.ts'
import { DEFAULT_AGENT_FILE_MAX_BYTES, DEFAULT_FILE_MAX_BYTES, base64RequestBytes } from './services/files.ts'
import type { AppEnv } from './types.ts'

export type AppDeps = {
  db: Db
  auth: Auth
  /** Allowed browser origins (CORS). */
  webOrigins: string[]
  /** PDF render service (apps/pdf); without it the PDF route answers 502. */
  pdf?: PdfServiceConfig
  /** File storage and limits (uploads, issued PDFs). */
  files?: FilesConfig
  /** Encryption of stored access data (supplier portals, mail account); without it they cannot be saved. */
  secrets?: SecretBox
  /** Tests: stand-ins for the mail server. */
  mail?: MailConnectors
  /**
   * Request body limits in bytes (default: 1 MB, legacy import 50 MB, catalog upload 200 MB, saving an assistant chat
   * 8 MB; uploads and MCP: derived from the file limits).
   */
  bodyLimits?: { default?: number; import?: number; catalog?: number; assistantChat?: number }
}

export const DEFAULT_BODY_LIMIT = 1024 * 1024
export const IMPORT_BODY_LIMIT = 50 * 1024 * 1024
/** Saving an assistant chat sends the whole conversation (tool results included). */
export const ASSISTANT_CHAT_BODY_LIMIT = 8 * 1024 * 1024

function limitBody(maxSize: number): MiddlewareHandler {
  const mb = (maxSize / 1024 / 1024).toLocaleString('de-AT', { maximumFractionDigits: 1 })
  return bodyLimit({
    maxSize,
    onError: (c) => c.json({ error: 'payload_too_large', message: `Die Anfrage ist zu groß (höchstens ${mb} MB).` }, 413),
  })
}

/** Error code of an HTTPException (thrown by Hono validators/middleware), e.g. malformed JSON → `invalid_json`. */
function httpErrorCode(err: HTTPException): string {
  if (err.status === 400) return /json/i.test(err.message) ? 'invalid_json' : 'bad_request'
  if (err.status === 401) return 'unauthorized'
  if (err.status === 403) return 'forbidden'
  if (err.status === 413) return 'payload_too_large'
  return 'http_error'
}

/** Room for multipart/JSON framing around a file. */
const ENVELOPE_BYTES = 256 * 1024

export function createApp({ db, auth, webOrigins, pdf, files, secrets, mail, bodyLimits = {} }: AppDeps) {
  const app = new OpenAPIHono<AppEnv>({
    // Uniform JSON body for request validation failures.
    defaultHook: (result, c) => {
      if (!result.success) {
        const issues = result.error.issues.map((issue) => ({
          path: issue.path.map((p) => (typeof p === 'number' ? p : String(p))),
          message: issue.message,
        }))
        const first = issues[0]
        const where = first && first.path.length > 0 ? ` (${first.path.join('.')})` : ''
        return c.json(
          { error: 'validation_error', message: `Ungültige Anfrage${where}: ${first?.message ?? ''}`, issues },
          422,
        )
      }
    },
  })

  app.use('*', async (c, next) => {
    c.set('db', db)
    c.set('auth', auth)
    c.set('pdf', pdf)
    c.set('files', files)
    c.set('secrets', secrets)
    c.set('mail', mail)
    await next()
  })

  // CORS first: errors of the body limits and the early sign-in check below must be readable for the web app, too.
  app.use(
    '*',
    cors({
      origin: webOrigins,
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'Accept', 'Mcp-Protocol-Version', 'X-Api-Key'],
      exposeHeaders: ['X-Pdf-Source', 'Content-Disposition'],
      maxAge: 600,
    }),
  )

  // Request body limits: 1 MB by default; the legacy import, file uploads, MCP (files as Base64) and saving an assistant
  // chat may send more. The limiter buffers bodies without Content-Length (up to the limit), so the routes with the
  // largest limits check the sign-in first.
  app.use('/api/import/*', requireSession)
  app.on('POST', '/api/suppliers/:id/catalog-imports', requireSession)
  const defaultLimit = limitBody(bodyLimits.default ?? DEFAULT_BODY_LIMIT)
  const importLimit = limitBody(bodyLimits.import ?? IMPORT_BODY_LIMIT)
  const catalogLimit = limitBody((bodyLimits.catalog ?? DEFAULT_CATALOG_MAX_BYTES) + ENVELOPE_BYTES)
  const uploadLimit = limitBody((files?.maxBytes ?? DEFAULT_FILE_MAX_BYTES) + ENVELOPE_BYTES)
  const assistantChatLimit = limitBody(bodyLimits.assistantChat ?? ASSISTANT_CHAT_BODY_LIMIT)
  const mcpLimit = limitBody(Math.max(bodyLimits.default ?? DEFAULT_BODY_LIMIT, base64RequestBytes(files?.agentMaxBytes ?? DEFAULT_AGENT_FILE_MAX_BYTES)))
  app.use('*', (c, next) => {
    const path = c.req.path
    if (path.startsWith('/api/import/')) return importLimit(c, next)
    if (c.req.method === 'POST' && /^\/api\/suppliers\/[^/]+\/catalog-imports$/.test(path)) return catalogLimit(c, next)
    if (c.req.method === 'POST' && /^\/api\/(documents|customers)\/[^/]+\/files$/.test(path)) return uploadLimit(c, next)
    if (path === '/mcp') return mcpLimit(c, next)
    if (c.req.method === 'PUT' && /^\/api\/assistant\/chats\/[^/]+$/.test(path)) return assistantChatLimit(c, next)
    return defaultLimit(c, next)
  })

  // Better Auth: /api/auth/email-otp/send-verification-otp, /sign-in/email-otp, /get-session, /sign-out, /api-key/*, ... (no sign-up: users via CLI)
  app.on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))

  registerHealth(app)
  registerMe(app)
  registerDocuments(app)
  registerCustomers(app)
  registerFiles(app)
  registerAnalysis(app)
  registerSettings(app)
  registerImport(app)
  registerCatalog(app)
  registerAssistantChats(app)
  registerMail(app)
  registerMcp(app)

  app.openAPIRegistry.registerComponent('securitySchemes', 'cookieAuth', {
    type: 'apiKey',
    in: 'cookie',
    name: 'better-auth.session_token',
    description: 'Session-Cookie von Better Auth (POST /api/auth/sign-in/email-otp)',
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', {
    type: 'apiKey',
    in: 'header',
    name: 'x-api-key',
    description:
      'API-Schlüssel (`hte_…`, POST /api/auth/api-key/create; auch als `Authorization: Bearer hte_…`). Wirkt als Agent: nur Entwürfe.',
  })

  app.doc31('/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Haustechnik Esterbauer API', version: '0.1.0' },
    tags: [
      { name: 'system', description: 'Health and meta' },
      { name: 'auth', description: 'Session info (Better Auth endpoints live under /api/auth/*)' },
      { name: 'documents', description: 'Angebote und Rechnungen' },
      { name: 'customers', description: 'Kundenstamm und Standorte' },
      { name: 'files', description: 'Dateien je Beleg und Kunde (inkl. ausgestellter PDFs)' },
      { name: 'analysis', description: 'Auswertungen für den Assistenten (Nummernlücken, Positionssuche)' },
      { name: 'settings', description: 'Firmendaten, Nummernkreise, App-Einstellungen' },
      { name: 'import', description: 'Import der Altdaten' },
      { name: 'assistant', description: 'Gespeicherte Chats des In-App-Assistenten (nur eigene, nur mit Session)' },
    ],
  })

  app.notFound((c) => c.json({ error: 'not_found', message: 'Nicht gefunden' }, 404))

  app.onError((err, c) => {
    const serviceError = asServiceError(err)
    if (serviceError) {
      const { code, message, issues, details, checks } = serviceError
      return c.json(
        { error: code, message, ...(issues ? { issues } : {}), ...(details ? { details } : {}), ...(checks ? { checks } : {}) },
        httpStatusOf(code),
      )
    }
    if (err instanceof HTTPException) {
      const status = (err.status >= 400 ? err.status : 500) as ContentfulStatusCode
      const message = err.status === 400 && /json/i.test(err.message) ? 'Ungültiges JSON im Request-Body.' : err.message || 'Fehler'
      return c.json({ error: httpErrorCode(err), message }, status)
    }
    console.error(err)
    return c.json({ error: 'internal_error', message: 'Interner Fehler' }, 500)
  })

  return app
}

export type App = ReturnType<typeof createApp>
