import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { DocumentTypeSchema, IsoDateSchema } from '@hte/shared'
import { requireSession } from '../middleware/require-session.ts'
import {
  AnyStatusSchema,
  ConvertInputSchema,
  ConvertResultSchema,
  DocumentCreateInputSchema,
  DocumentListResultSchema,
  DocumentUpdateInputSchema,
  DocumentWriteResultSchema,
  DuplicateInputSchema,
  StoredDocumentSchema,
} from '../services/schemas.ts'
import {
  convertOffer,
  createDocument,
  deleteDocument,
  duplicateDocument,
  getDocument,
  listDocuments,
  updateDocument,
} from '../services/documents.ts'
import { renderDocumentPdf } from '../services/pdf.ts'
import type { AppEnv } from '../types.ts'
import { BooleanQuery, IdParamSchema, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const tags = ['documents']
const middleware = [requireSession]

const ListQuerySchema = z.object({
  type: DocumentTypeSchema.optional(),
  status: AnyStatusSchema.optional(),
  customerId: z.string().optional(),
  number: z.string().optional().openapi({ description: 'Nummer enthält' }),
  customerName: z.string().optional().openapi({ description: 'Kundenname enthält' }),
  subject: z.string().optional().openapi({ description: 'Betreff enthält' }),
  projectName: z.string().optional().openapi({ description: 'Projektbezeichnung enthält' }),
  q: z.string().optional().openapi({ description: 'Freitext (alle Wörter): Nummer, Kunde, Betreff, Projekt, Überschrift, Positionen' }),
  dateFrom: IsoDateSchema.optional(),
  dateTo: IsoDateSchema.optional(),
  netMinCents: z.coerce.number().int().optional().openapi({ description: 'Netto ab (Cent)' }),
  netMaxCents: z.coerce.number().int().optional().openapi({ description: 'Netto bis (Cent)' }),
  includeDeleted: BooleanQuery,
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

const listRoute = createRoute({
  method: 'get',
  path: '/api/documents',
  tags,
  security,
  middleware,
  summary: 'Belege suchen (neueste zuerst)',
  request: { query: ListQuerySchema },
  responses: { 200: jsonContent(DocumentListResultSchema, 'Trefferliste'), ...errorResponses(422) },
})

const createDocumentRoute = createRoute({
  method: 'post',
  path: '/api/documents',
  tags,
  security,
  middleware,
  summary: 'Beleg anlegen (vergibt die nächste Nummer, falls `number` fehlt)',
  request: { body: jsonBody(DocumentCreateInputSchema) },
  responses: { 201: jsonContent(DocumentWriteResultSchema, 'Angelegt'), ...errorResponses(409, 422) },
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg laden',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(StoredDocumentSchema, 'Beleg'), ...errorResponses(404) },
})

const updateRoute = createRoute({
  method: 'patch',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg ändern (nur übergebene Felder; `version` erforderlich)',
  request: { params: IdParamSchema, body: jsonBody(DocumentUpdateInputSchema) },
  responses: { 200: jsonContent(DocumentWriteResultSchema, 'Geändert, mit Hinweisen'), ...errorResponses(404, 409, 422) },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg löschen (Soft-Delete, Nummer bleibt reserviert)',
  request: {
    params: IdParamSchema,
    query: z.object({ version: z.coerce.number().int().positive().optional() }),
  },
  responses: { 200: jsonContent(StoredDocumentSchema, 'Gelöscht'), ...errorResponses(404, 409) },
})

const duplicateRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/duplicate',
  tags,
  security,
  middleware,
  summary: 'Beleg duplizieren (neuer Entwurf mit neuer Nummer)',
  request: { params: IdParamSchema, body: jsonBody(DuplicateInputSchema, false) },
  responses: { 201: jsonContent(DocumentWriteResultSchema, 'Kopie'), ...errorResponses(404, 409, 422) },
})

const convertRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/convert',
  tags,
  security,
  middleware,
  summary: 'Angebot in Rechnung umwandeln (Auswahl der Alternativen je Position)',
  request: { params: IdParamSchema, body: jsonBody(ConvertInputSchema, false) },
  responses: { 201: jsonContent(ConvertResultSchema, 'Rechnung angelegt, Angebot verrechnet'), ...errorResponses(404, 409, 422) },
})

const pdfRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/pdf',
  tags,
  security,
  middleware,
  summary: 'PDF des Belegs (Typst)',
  request: { params: IdParamSchema, query: z.object({ download: BooleanQuery }) },
  responses: {
    200: {
      description: 'PDF',
      content: { 'application/pdf': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } },
    },
    ...errorResponses(404, 422, 502),
  },
})

export function registerDocuments(app: OpenAPIHono<AppEnv>) {
  app.openapi(listRoute, async (c) => {
    const { includeDeleted, ...query } = c.req.valid('query')
    const result = await listDocuments(serviceContext(c), { ...query, includeDeleted: includeDeleted === 'true' })
    return c.json(result, 200)
  })

  app.openapi(createDocumentRoute, async (c) => {
    const result = await createDocument(serviceContext(c), c.req.valid('json'))
    return c.json(result, 201)
  })

  app.openapi(getRoute, async (c) => {
    return c.json(await getDocument(serviceContext(c), c.req.valid('param').id), 200)
  })

  app.openapi(updateRoute, async (c) => {
    const result = await updateDocument(serviceContext(c), c.req.valid('param').id, c.req.valid('json'))
    return c.json(result, 200)
  })

  app.openapi(deleteRoute, async (c) => {
    const { version } = c.req.valid('query')
    const result = await deleteDocument(serviceContext(c), c.req.valid('param').id, version === undefined ? {} : { version })
    return c.json(result, 200)
  })

  app.openapi(duplicateRoute, async (c) => {
    const body = (c.req.valid('json') as z.input<typeof DuplicateInputSchema> | undefined) ?? {}
    return c.json(await duplicateDocument(serviceContext(c), c.req.valid('param').id, body), 201)
  })

  app.openapi(convertRoute, async (c) => {
    const body = (c.req.valid('json') as z.input<typeof ConvertInputSchema> | undefined) ?? {}
    return c.json(await convertOffer(serviceContext(c), c.req.valid('param').id, body), 201)
  })

  app.openapi(pdfRoute, async (c) => {
    const { pdf, filename } = await renderDocumentPdf(serviceContext(c), c.req.valid('param').id)
    const disposition = c.req.valid('query').download === 'true' ? 'attachment' : 'inline'
    return c.body(pdf, 200, {
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdf.length),
      'Content-Disposition': `${disposition}; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
    })
  })
}
