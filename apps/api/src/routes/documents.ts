import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { DocumentTypeSchema, IsoDateSchema } from '@hte/shared'
import { requireSession } from '../middleware/require-session.ts'
import { copyItemsFromDocument, groupDocumentItems } from '../services/assist.ts'
import {
  AnyStatusSchema,
  ConvertInputSchema,
  ConvertResultSchema,
  CopyItemsInputSchema,
  DocumentChecksResultSchema,
  DocumentCreateInputSchema,
  DocumentDeleteResultSchema,
  DocumentListResultSchema,
  DocumentResultSchema,
  DocumentUpdateInputSchema,
  DuplicateInputSchema,
  GroupItemsInputSchema,
  IssueInputSchema,
  IssueResultSchema,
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
import { issueDocument } from '../services/issue.ts'
import { getIssuedPdf, renderPreviewPdf } from '../services/pdf.ts'
import type { AppEnv } from '../types.ts'
import { BooleanQuery, IdParamSchema, contentDisposition, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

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
  summary: 'Beleg anlegen (Nummer laut Nummernkreis: Angebote beim Anlegen, Rechnungen erst beim Ausstellen)',
  request: { body: jsonBody(DocumentCreateInputSchema) },
  responses: { 201: jsonContent(DocumentResultSchema, 'Angelegt, mit Prüfungen'), ...errorResponses(409, 422) },
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg laden (mit Prüfungen)',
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
    'Status frei setzbar (Rechnung als versendet/bezahlt markiert, aber nicht ausgestellt → Warnung `STATUS_NOT_ISSUED`). Eine ' +
    'ausgestellte Rechnung umnummerieren nur mit `confirm: true` (Administratoren; sonst 409 `confirmation_required` mit ' +
    '`checks`); die bisherige Nummer bleibt gesperrt, die Änderung wird protokolliert (`reason`). API-Schlüssel (Agents): nur ' +
    'nie ausgestellte Entwürfe, keine Nummern, Status nur `DRAFT` (403).',
  request: { params: IdParamSchema, body: jsonBody(DocumentUpdateInputSchema) },
  responses: { 200: jsonContent(DocumentResultSchema, 'Geändert, mit Prüfungen'), ...errorResponses(404, 409, 422) },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/documents/{id}',
  tags,
  security,
  middleware,
  summary: 'Beleg endgültig löschen (mit hochgeladenen Dateien; nie ausgestellte Nummer wird frei)',
  description:
    'Ausgestellte Rechnungen nur mit `confirm=true` (Administratoren; sonst 409 `confirmation_required` mit `checks` – ' +
    'empfohlen ist Stornieren + Gutschrift). Gelöscht wird endgültig; das Protokoll (audit log) behält eine Kopie, ausgestellte ' +
    'PDFs bleiben zur Aufbewahrung erhalten, ausgestellte Nummern gesperrt. Agents (API-Schlüssel): nur nie ausgestellte Entwürfe (403).',
  request: {
    params: IdParamSchema,
    query: z.object({
      version: z.coerce.number().int().positive().optional(),
      confirm: BooleanQuery.openapi({ description: 'Löschen einer ausgestellten Rechnung bestätigen' }),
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
  summary: 'Beleg duplizieren (neuer Entwurf ohne Leistungszeitraum und „Gültig bis“; Nummer laut Nummernkreis)',
  request: { params: IdParamSchema, body: jsonBody(DuplicateInputSchema, false) },
  responses: { 201: jsonContent(DocumentResultSchema, 'Kopie'), ...errorResponses(404, 409, 422) },
})

const convertRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/convert',
  tags,
  security,
  middleware,
  summary: 'Angebot in Rechnung umwandeln (Auswahl der Alternativen je Position; mehrfach möglich)',
  request: { params: IdParamSchema, body: jsonBody(ConvertInputSchema, false) },
  responses: { 201: jsonContent(ConvertResultSchema, 'Rechnung angelegt, Angebot verrechnet'), ...errorResponses(404, 409, 422) },
})

const issueRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/issue',
  tags,
  security,
  middleware,
  summary: 'Beleg ausstellen (Rechnung ausstellen): endgültiges PDF erzeugen und fixieren, Nummer vergeben (falls keine)',
  description:
    'Prüfungen mit Schweregrad `error` verhindern das Ausstellen (422 `issue_blocked` mit `checks`). Rechnungsdatum vor heute → ' +
    'Ausstellungsdatum (Hinweis `DATE_SET_TO_ISSUE_DATE`); Status `DRAFT` → `SENT`. Das PDF wird als Datei (`kind: issued_pdf`) ' +
    'gespeichert (`file`, Download `GET …/pdf`) und bleibt unverändert; erneutes Ausstellen speichert ein weiteres PDF. Schlägt die ' +
    'PDF-Erstellung fehl (Zeitlimit 20 s), bleibt der Beleg ein Entwurf ohne Nummer; wurde inzwischen eine höhere Nummer ' +
    'vergeben, behält er seine für den nächsten Versuch. `version` kann danach höher sein – neu laden. 503 `busy`, wenn der ' +
    'PDF-Dienst ausgelastet ist. Für eine Vorschau ohne Ausstellen: `GET …/preview.pdf`.',
  request: { params: IdParamSchema, body: jsonBody(IssueInputSchema, false) },
  responses: { 200: jsonContent(IssueResultSchema, 'Ausgestellt, mit fixiertem PDF'), ...errorResponses(404, 409, 422, 502, 503) },
})

const checksRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/checks',
  tags,
  security,
  middleware,
  summary: 'Prüfungen eines Belegs (Hinweis / Warnung / Fehler; Fehler verhindern das Ausstellen)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(DocumentChecksResultSchema, 'Prüfungen'), ...errorResponses(404) },
})

const pdfResponse = {
  description: 'PDF',
  content: { 'application/pdf': { schema: z.string().openapi({ type: 'string', format: 'binary' }) } },
}

const issuedPdfRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/pdf',
  tags,
  security,
  middleware,
  summary: 'Ausgestelltes PDF (fixiert, so wie ausgestellt; letztes Ausstellen)',
  description: '404, wenn der Beleg noch nicht ausgestellt wurde – dann `GET …/preview.pdf` verwenden. Ändert nichts.',
  request: { params: IdParamSchema, query: z.object({ download: BooleanQuery }) },
  responses: { 200: pdfResponse, ...errorResponses(404) },
})

const previewPdfRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/preview.pdf',
  tags,
  security,
  middleware,
  summary: 'PDF-Vorschau des aktuellen Stands (jeder Beleg, jederzeit; kein Ausstellen, nichts wird gespeichert)',
  request: { params: IdParamSchema, query: z.object({ download: BooleanQuery }) },
  responses: { 200: pdfResponse, ...errorResponses(404, 422, 502, 503) },
})

const groupItemsRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/group-items',
  tags,
  security,
  middleware,
  summary: 'Beleg ohne Gruppen in Gruppen umwandeln (Zuordnung oder eine Gruppe mit allen Positionen; Reihenfolge bleibt)',
  request: { params: IdParamSchema, body: jsonBody(GroupItemsInputSchema) },
  responses: { 200: jsonContent(DocumentResultSchema, 'Geändert, mit Prüfungen'), ...errorResponses(404, 409, 422) },
})

const copyItemsRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/copy-items',
  tags,
  security,
  middleware,
  summary: 'Gruppen, Positionen, Alternativen und Texte aus einem anderen Beleg übernehmen (neue IDs)',
  request: { params: IdParamSchema, body: jsonBody(CopyItemsInputSchema) },
  responses: { 200: jsonContent(DocumentResultSchema, 'Geändert, mit Prüfungen'), ...errorResponses(404, 409, 422) },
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

  app.openapi(issueRoute, async (c) => {
    const body = (c.req.valid('json') as z.input<typeof IssueInputSchema> | undefined) ?? {}
    const { pdf: _pdf, ...result } = await issueDocument(serviceContext(c), c.req.valid('param').id, body)
    return c.json(result, 200)
  })

  app.openapi(checksRoute, async (c) => c.json(await getDocumentChecks(serviceContext(c), c.req.valid('param').id), 200))

  const pdfHeaders = (pdf: Uint8Array, filename: string, download: string | undefined) => ({
    'Content-Type': 'application/pdf',
    'Content-Length': String(pdf.length),
    'Content-Disposition': contentDisposition(download === 'true' ? 'attachment' : 'inline', filename),
    'Cache-Control': 'no-store',
  })

  app.openapi(issuedPdfRoute, async (c) => {
    const { pdf, filename } = await getIssuedPdf(serviceContext(c), c.req.valid('param').id)
    return c.body(pdf, 200, pdfHeaders(pdf, filename, c.req.valid('query').download))
  })

  app.openapi(previewPdfRoute, async (c) => {
    const { pdf, filename } = await renderPreviewPdf(serviceContext(c), c.req.valid('param').id)
    return c.body(pdf, 200, pdfHeaders(pdf, filename, c.req.valid('query').download))
  })

  app.openapi(groupItemsRoute, async (c) =>
    c.json(await groupDocumentItems(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )

  app.openapi(copyItemsRoute, async (c) =>
    c.json(await copyItemsFromDocument(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
}
