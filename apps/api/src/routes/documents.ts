import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { DocumentTypeSchema, IsoDateSchema } from '@hte/shared'
import { requireSession } from '../middleware/require-session.ts'
import {
  AnyStatusSchema,
  ConvertInputSchema,
  ConvertResultSchema,
  DocumentChecksResultSchema,
  DocumentCreateInputSchema,
  DocumentDeleteResultSchema,
  DocumentListResultSchema,
  DocumentResultSchema,
  DocumentUpdateInputSchema,
  DuplicateInputSchema,
  ExportInputSchema,
  ExportResultSchema,
} from '../services/schemas.ts'
import {
  convertOffer,
  createDocument,
  deleteDocument,
  duplicateDocument,
  getDocumentChecks,
  getDocumentResult,
  listDocuments,
  updateDocument,
} from '../services/documents.ts'
import { exportDocument, pdfDownloadPath } from '../services/export.ts'
import { getDocumentPdf } from '../services/pdf.ts'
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
  q: z.string().optional().openapi({ description: 'Freitext (alle Wörter): Nummer, Kunde, Betreff, Projekt, Überschrift, Titel/Texte der Positionen' }),
  dateFrom: IsoDateSchema.optional(),
  dateTo: IsoDateSchema.optional(),
  netMinCents: z.coerce.number().int().optional().openapi({ description: 'Netto ab (Cent)' }),
  netMaxCents: z.coerce.number().int().optional().openapi({ description: 'Netto bis (Cent)' }),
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
  summary: 'Beleg anlegen (Nummer laut Nummernkreis: Angebote beim Anlegen, Rechnungen erst beim Export)',
  request: { body: jsonBody(DocumentCreateInputSchema) },
  responses: { 201: jsonContent(DocumentResultSchema, 'Angelegt, mit Prüfungen'), ...errorResponses(409, 422) },
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg laden (mit Prüfungen; Angebote mit den daraus erzeugten Rechnungen)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(DocumentResultSchema, 'Beleg mit Prüfungen'), ...errorResponses(404) },
})

const updateRoute = createRoute({
  method: 'patch',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg ändern (nur übergebene Felder; `version` erforderlich)',
  description:
    'Rechnungen: Status `SENT`/`PAID`/`CANCELLED` erst nach dem Export (sonst 422 `status_requires_export`). Eine exportierte ' +
    'Rechnung umnummerieren nur mit `confirm: true` (Administratoren; sonst 409 `confirmation_required` mit `checks`); die ' +
    'bisherige Nummer bleibt gesperrt, die Änderung wird protokolliert (`reason`). API-Schlüssel (Agents): nur nie exportierte ' +
    'Entwürfe, keine Nummern, Status nur `DRAFT` (403).',
  request: { params: IdParamSchema, body: jsonBody(DocumentUpdateInputSchema) },
  responses: { 200: jsonContent(DocumentResultSchema, 'Geändert, mit Prüfungen'), ...errorResponses(404, 409, 422) },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg endgültig löschen (nicht exportierte Nummer wird frei; exportierte Nummern bleiben gesperrt)',
  description:
    'Exportierte Rechnungen nur mit `confirm=true` (Administratoren; sonst 409 `confirmation_required` mit `checks` – ' +
    'empfohlen ist Stornieren + Gutschrift). Gelöscht wird endgültig; das Protokoll (audit log) behält eine Kopie. ' +
    'Agents (API-Schlüssel) dürfen nicht löschen (403).',
  request: {
    params: IdParamSchema,
    query: z.object({
      version: z.coerce.number().int().positive().optional(),
      confirm: BooleanQuery.openapi({ description: 'Löschen einer exportierten Rechnung bestätigen' }),
      reason: z.string().max(500).optional().openapi({ description: 'Begründung (Protokoll)' }),
    }),
  },
  responses: { 200: jsonContent(DocumentDeleteResultSchema, 'Gelöscht, mit Prüfungen'), ...errorResponses(404, 409) },
})

const duplicateRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/duplicate',
  tags,
  security,
  middleware,
  summary: 'Beleg duplizieren (neuer Entwurf; Nummer laut Nummernkreis)',
  request: { params: IdParamSchema, body: jsonBody(DuplicateInputSchema, false) },
  responses: { 201: jsonContent(DocumentResultSchema, 'Kopie'), ...errorResponses(404, 409, 422) },
})

const convertRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/convert',
  tags,
  security,
  middleware,
  summary: 'Angebot in Rechnung umwandeln (auch mehrfach: Teilrechnungen; Auswahl der Alternativen je Position)',
  request: { params: IdParamSchema, body: jsonBody(ConvertInputSchema, false) },
  responses: { 201: jsonContent(ConvertResultSchema, 'Rechnung angelegt, Angebot verrechnet'), ...errorResponses(404, 409, 422) },
})

const exportRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/export',
  tags,
  security,
  middleware,
  summary: 'Beleg exportieren/abschließen: Nummer vergeben (falls keine), Status „Beim Kunden“ bzw. „Wartet auf Zahlung“, PDF',
  description:
    'Prüfungen mit Schweregrad `error` verhindern den Export (422 `export_blocked` mit `checks`). Rechnungsdatum vor heute → ' +
    'Exportdatum (Hinweis `DATE_SET_TO_EXPORT_DATE`). Schlägt die PDF-Erstellung fehl (Zeitlimit 20 s), wird nichts geändert ' +
    '(keine Nummer verbraucht). Das PDF wird gespeichert (`GET …/pdf`) und kommt Base64-kodiert in `pdf.base64`; die Nummer ' +
    'bleibt danach dauerhaft vergeben. 503 `busy`, wenn der PDF-Dienst ausgelastet ist. Agents nur mit `agentsMayExport`.',
  request: { params: IdParamSchema, body: jsonBody(ExportInputSchema, false) },
  responses: { 200: jsonContent(ExportResultSchema, 'Exportiert, mit PDF'), ...errorResponses(404, 409, 422, 502, 503) },
})

const checksRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/checks',
  tags,
  security,
  middleware,
  summary: 'Prüfungen eines Belegs (Hinweis / Warnung / Fehler; Fehler verhindern den Export)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(DocumentChecksResultSchema, 'Prüfungen'), ...errorResponses(404) },
})

const pdfRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/pdf',
  tags,
  security,
  middleware,
  summary: 'PDF des Belegs: exportiert → gespeichertes PDF des letzten Exports, sonst bzw. mit `preview=true` Vorschau des aktuellen Stands',
  description: 'Header `X-Pdf-Source`: `stored` (gespeichertes Export-PDF) oder `preview` (neu erzeugt). Ändert nichts.',
  request: {
    params: IdParamSchema,
    query: z.object({
      download: BooleanQuery,
      preview: BooleanQuery.openapi({ description: 'Aktuellen Stand neu erzeugen statt des gespeicherten Export-PDFs' }),
    }),
  },
  responses: {
    200: {
      description: 'PDF',
      content: { 'application/pdf': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } },
    },
    ...errorResponses(404, 422, 502, 503),
  },
})

export function registerDocuments(app: OpenAPIHono<AppEnv>) {
  app.openapi(listRoute, async (c) => {
    return c.json(await listDocuments(serviceContext(c), c.req.valid('query')), 200)
  })

  app.openapi(createDocumentRoute, async (c) => {
    const result = await createDocument(serviceContext(c), c.req.valid('json'))
    return c.json(result, 201)
  })

  app.openapi(getRoute, async (c) => {
    return c.json(await getDocumentResult(serviceContext(c), c.req.valid('param').id), 200)
  })

  app.openapi(updateRoute, async (c) => {
    const result = await updateDocument(serviceContext(c), c.req.valid('param').id, c.req.valid('json'))
    return c.json(result, 200)
  })

  app.openapi(deleteRoute, async (c) => {
    const { version, confirm, reason } = c.req.valid('query')
    const result = await deleteDocument(serviceContext(c), c.req.valid('param').id, {
      ...(version === undefined ? {} : { version }),
      ...(confirm === undefined ? {} : { confirm: confirm === 'true' }),
      ...(reason === undefined ? {} : { reason }),
    })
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

  app.openapi(exportRoute, async (c) => {
    const body = (c.req.valid('json') as z.input<typeof ExportInputSchema> | undefined) ?? {}
    const id = c.req.valid('param').id
    const { pdf, ...result } = await exportDocument(serviceContext(c), id, body)
    return c.json(
      {
        ...result,
        pdf: {
          filename: pdf.filename,
          mimeType: 'application/pdf' as const,
          sizeBytes: pdf.pdf.length,
          downloadPath: pdfDownloadPath(id),
          base64: Buffer.from(pdf.pdf).toString('base64'),
        },
      },
      200,
    )
  })

  app.openapi(checksRoute, async (c) => c.json(await getDocumentChecks(serviceContext(c), c.req.valid('param').id), 200))

  app.openapi(pdfRoute, async (c) => {
    const query = c.req.valid('query')
    const { pdf, filename, source } = await getDocumentPdf(serviceContext(c), c.req.valid('param').id, { preview: query.preview === 'true' })
    const disposition = query.download === 'true' ? 'attachment' : 'inline'
    return c.body(pdf, 200, {
      'Content-Type': 'application/pdf',
      'Content-Length': String(pdf.length),
      'X-Pdf-Source': source,
      'Content-Disposition': `${disposition}; filename="${filename.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
    })
  })
}
