import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import {
  articlePosition,
  comparePrices,
  createSupplier,
  deleteSupplier,
  getArticle,
  getCatalogImport,
  getSupplier,
  listCatalogImports,
  listDiscountGroups,
  listSuppliers,
  searchArticles,
  setDiscountGroups,
  startCatalogImport,
  updateSupplier,
} from '../services/catalog.ts'
import {
  ArticlePositionInputSchema,
  ArticlePositionSchema,
  ArticleRefSchema,
  ArticleSchema,
  ArticleSearchFilterSchema,
  ArticleSearchResultSchema,
  CatalogImportListSchema,
  CatalogImportSchema,
  DiscountGroupListSchema,
  DiscountGroupsInputSchema,
  PriceComparisonSchema,
  LoginTestInputSchema,
  MailboxMessageSchema,
  MailboxSettingsInputSchema,
  MailboxSettingsSchema,
  MailboxTestInputSchema,
  LoginTestResultSchema,
  SupplierAccountInputSchema,
  SupplierAccountSchema,
  SupplierInputSchema,
  SupplierListSchema,
  SupplierSchema,
  SupplierFetchRunSchema,
  SupplierSourceInfoSchema,
  SupplierUpdateInputSchema,
} from '../services/catalogSchemas.ts'
import {
  deleteSupplierAccount,
  getSupplierAccount,
  listSupplierSources,
  setSupplierAccount,
  testSupplierLogin,
} from '../services/supplierAccounts.ts'
import {
  checkMailbox,
  deleteMailboxSettings,
  getMailboxSettings,
  listMailboxMessages,
  setMailboxSettings,
  testMailbox,
} from '../services/datanormMailbox.ts'
import { listFetchRuns, startSupplierFetch } from '../services/supplierFetch.ts'
import type { AppEnv } from '../types.ts'
import { IdParamSchema, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const tags = ['catalog']
const middleware = [requireSession]

/** Largest catalog upload (ZIP or single Datanorm file); `CATALOG_MAX_MB`, default 200 MB. */
export const DEFAULT_CATALOG_MAX_BYTES = 200 * 1024 * 1024

const listSuppliersRoute = createRoute({
  method: 'get',
  path: '/api/suppliers',
  tags,
  security,
  middleware,
  summary: 'Lieferanten (Großhändler) mit Artikelanzahl, Rabattgruppen und letztem Import',
  responses: { 200: jsonContent(SupplierListSchema, 'Lieferanten') },
})

const createSupplierRoute = createRoute({
  method: 'post',
  path: '/api/suppliers',
  tags,
  security,
  middleware,
  summary: 'Lieferant anlegen (nicht Agents)',
  request: { body: jsonBody(SupplierInputSchema) },
  responses: { 201: jsonContent(SupplierSchema, 'Angelegt'), ...errorResponses(409, 422) },
})

const getSupplierRoute = createRoute({
  method: 'get',
  path: '/api/suppliers/{id}',
  tags,
  security,
  middleware,
  summary: 'Lieferant laden',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(SupplierSchema, 'Lieferant'), ...errorResponses(404) },
})

const updateSupplierRoute = createRoute({
  method: 'patch',
  path: '/api/suppliers/{id}',
  tags,
  security,
  middleware,
  summary: 'Lieferant ändern (nicht Agents)',
  request: { params: IdParamSchema, body: jsonBody(SupplierUpdateInputSchema) },
  responses: { 200: jsonContent(SupplierSchema, 'Geändert'), ...errorResponses(404, 409, 422) },
})

const deleteSupplierRoute = createRoute({
  method: 'delete',
  path: '/api/suppliers/{id}',
  tags,
  security,
  middleware,
  summary: 'Lieferant mit Katalog, Rabattgruppen und Import-Protokoll endgültig löschen (nicht Agents)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(SupplierSchema, 'Gelöscht'), ...errorResponses(404, 409) },
})

const listGroupsRoute = createRoute({
  method: 'get',
  path: '/api/suppliers/{id}/discount-groups',
  tags,
  security,
  middleware,
  summary: 'Rabattgruppen (eigene Konditionen) des Lieferanten',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(DiscountGroupListSchema, 'Rabattgruppen'), ...errorResponses(404) },
})

const setGroupsRoute = createRoute({
  method: 'put',
  path: '/api/suppliers/{id}/discount-groups',
  tags,
  security,
  middleware,
  summary: 'Rabattgruppen setzen – als Liste oder Text „Rabattgruppe;Prozent;Bezeichnung“ (nicht Agents)',
  request: { params: IdParamSchema, body: jsonBody(DiscountGroupsInputSchema) },
  responses: { 200: jsonContent(DiscountGroupListSchema, 'Rabattgruppen'), ...errorResponses(404, 422) },
})

const ImportFormSchema = z.object({
  file: z.custom<File>((value) => value instanceof File, 'Feld `file` (Datei) fehlt.').openapi({ type: 'string', format: 'binary' }),
  mode: z.enum(['auto', 'full', 'changes']).optional(),
})

const importRoute = createRoute({
  method: 'post',
  path: '/api/suppliers/{id}/catalog-imports',
  tags,
  security,
  middleware,
  summary: 'Datanorm-Katalog importieren (multipart, Feld `file`: ZIP oder Datanorm-Datei; nicht Agents)',
  description:
    'Antwortet sofort mit dem Protokolleintrag (`status: running`); der Import läuft im Hintergrund weiter ' +
    '(Stand über GET /api/catalog/imports/{id}). `mode`: `full` (Artikelstamm – fehlende Artikel werden als gelöscht ' +
    'markiert), `changes` (Änderungsdatei) oder `auto` (Standard: aus Dateikopf/Dateiname). Höchstgröße `CATALOG_MAX_MB`.',
  request: { params: IdParamSchema, body: { required: true, content: { 'multipart/form-data': { schema: ImportFormSchema } } } },
  responses: { 202: jsonContent(CatalogImportSchema, 'Import gestartet'), ...errorResponses(404, 409, 422) },
})

const listImportsRoute = createRoute({
  method: 'get',
  path: '/api/catalog/imports',
  tags,
  security,
  middleware,
  summary: 'Import-Protokoll (neueste 50, optional je Lieferant)',
  request: { query: z.object({ supplierId: z.string().optional() }) },
  responses: { 200: jsonContent(CatalogImportListSchema, 'Importe') },
})

const getImportRoute = createRoute({
  method: 'get',
  path: '/api/catalog/imports/{id}',
  tags,
  security,
  middleware,
  summary: 'Stand eines Imports',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(CatalogImportSchema, 'Import'), ...errorResponses(404) },
})

const searchRoute = createRoute({
  method: 'get',
  path: '/api/catalog/articles',
  tags,
  security,
  middleware,
  summary: 'Artikel suchen (alle Wörter in Artikelnummer, Kurztexten, Matchcode, EAN) mit Listen- und Einkaufspreis',
  request: { query: ArticleSearchFilterSchema },
  responses: { 200: jsonContent(ArticleSearchResultSchema, 'Treffer'), ...errorResponses(422) },
})

const articleRoute = createRoute({
  method: 'get',
  path: '/api/catalog/article',
  tags,
  security,
  middleware,
  summary: 'Artikel mit Langtext laden',
  request: { query: ArticleRefSchema },
  responses: { 200: jsonContent(ArticleSchema, 'Artikel'), ...errorResponses(404, 422) },
})

const compareRoute = createRoute({
  method: 'get',
  path: '/api/catalog/compare',
  tags,
  security,
  middleware,
  summary: 'Preisvergleich: derselbe Artikel (gleiche EAN) bei allen Lieferanten, günstigster Einkaufspreis zuerst',
  request: { query: ArticleRefSchema },
  responses: { 200: jsonContent(PriceComparisonSchema, 'Vergleich'), ...errorResponses(404, 422) },
})

const positionRoute = createRoute({
  method: 'post',
  path: '/api/catalog/position',
  tags,
  security,
  middleware,
  summary: 'Position aus Katalogartikel berechnen (Preisart, Preisherkunft, Marge) – ändert keinen Beleg',
  request: { body: jsonBody(ArticlePositionInputSchema) },
  responses: { 200: jsonContent(ArticlePositionSchema, 'Position'), ...errorResponses(404, 422) },
})

const getAccountRoute = createRoute({
  method: 'get',
  path: '/api/suppliers/{id}/account',
  tags,
  security,
  middleware,
  summary: 'Portal-Zugang des Lieferanten (ohne Passwort; nur Administratoren, nicht Agents)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(SupplierAccountSchema.nullable(), 'Zugang oder null'), ...errorResponses(404) },
})

const setAccountRoute = createRoute({
  method: 'put',
  path: '/api/suppliers/{id}/account',
  tags,
  security,
  middleware,
  summary: 'Portal-Zugang speichern (Passwort wird verschlüsselt; ohne `password` bleibt das bisherige)',
  request: { params: IdParamSchema, body: jsonBody(SupplierAccountInputSchema) },
  responses: { 200: jsonContent(SupplierAccountSchema, 'Gespeichert'), ...errorResponses(404, 409, 422) },
})

const deleteAccountRoute = createRoute({
  method: 'delete',
  path: '/api/suppliers/{id}/account',
  tags,
  security,
  middleware,
  summary: 'Portal-Zugang löschen',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(z.object({ deleted: z.boolean() }), 'Gelöscht'), ...errorResponses(404) },
})

const sourcesRoute = createRoute({
  method: 'get',
  path: '/api/supplier-sources',
  tags,
  security,
  middleware,
  summary: 'Abruf-Quellen (Adapter) für den automatischen Abruf der Lieferantendaten',
  responses: { 200: jsonContent(z.object({ items: z.array(SupplierSourceInfoSchema) }), 'Quellen') },
})

const testAccountRoute = createRoute({
  method: 'post',
  path: '/api/suppliers/{id}/account/test',
  tags,
  security,
  middleware,
  summary: 'Portal-Login testen (Werte aus dem Formular oder die gespeicherten; speichert nichts)',
  request: { params: IdParamSchema, body: jsonBody(LoginTestInputSchema) },
  responses: { 200: jsonContent(LoginTestResultSchema, 'Ergebnis'), ...errorResponses(404, 422) },
})

const fetchRoute = createRoute({
  method: 'post',
  path: '/api/suppliers/{id}/fetch',
  tags,
  security,
  middleware,
  summary: 'Neue Dateien des Lieferanten jetzt abrufen und einlesen (läuft im Hintergrund; nur Administratoren)',
  request: { params: IdParamSchema },
  responses: { 202: jsonContent(SupplierFetchRunSchema, 'Abruf gestartet'), ...errorResponses(404, 409, 422) },
})

const fetchRunsRoute = createRoute({
  method: 'get',
  path: '/api/suppliers/{id}/fetch-runs',
  tags,
  security,
  middleware,
  summary: 'Letzte Abrufe des Lieferanten',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(z.object({ items: z.array(SupplierFetchRunSchema) }), 'Abrufe') },
})

const mailboxTags = ['Datanorm-Postfach']

const getMailboxRoute = createRoute({
  method: 'get',
  path: '/api/datanorm-mailbox',
  tags: mailboxTags,
  security,
  middleware,
  summary: 'Datanorm-Postfach (ohne Passwort; nur Administratoren)',
  responses: { 200: jsonContent(MailboxSettingsSchema.nullable(), 'Einstellungen oder null') },
})

const setMailboxRoute = createRoute({
  method: 'put',
  path: '/api/datanorm-mailbox',
  tags: mailboxTags,
  security,
  middleware,
  summary: 'Datanorm-Postfach einstellen (Passwort wird verschlüsselt; ohne `password` bleibt das bisherige)',
  request: { body: jsonBody(MailboxSettingsInputSchema) },
  responses: { 200: jsonContent(MailboxSettingsSchema, 'Gespeichert'), ...errorResponses(409, 422) },
})

const deleteMailboxRoute = createRoute({
  method: 'delete',
  path: '/api/datanorm-mailbox',
  tags: mailboxTags,
  security,
  middleware,
  summary: 'Datanorm-Postfach entfernen',
  responses: { 200: jsonContent(z.object({ deleted: z.boolean() }), 'Entfernt') },
})

const testMailboxRoute = createRoute({
  method: 'post',
  path: '/api/datanorm-mailbox/test',
  tags: mailboxTags,
  security,
  middleware,
  summary: 'Verbindung zum Postfach testen (Werte aus dem Formular oder die gespeicherten; speichert nichts)',
  request: { body: jsonBody(MailboxTestInputSchema) },
  responses: { 200: jsonContent(LoginTestResultSchema, 'Ergebnis'), ...errorResponses(422) },
})

const checkMailboxRoute = createRoute({
  method: 'post',
  path: '/api/datanorm-mailbox/check',
  tags: mailboxTags,
  security,
  middleware,
  summary: 'Postfach jetzt prüfen: Anhänge einlesen, Abrufe auslösen (wartet auf das Ergebnis)',
  responses: { 200: jsonContent(MailboxSettingsSchema, 'Stand des Postfachs'), ...errorResponses(422) },
})

const mailboxMessagesRoute = createRoute({
  method: 'get',
  path: '/api/datanorm-mailbox/messages',
  tags: mailboxTags,
  security,
  middleware,
  summary: 'Zuletzt bearbeitete Mails des Postfachs (Absender, Betreff, was getan wurde)',
  responses: { 200: jsonContent(z.object({ items: z.array(MailboxMessageSchema) }), 'Mails') },
})

export function registerCatalog(app: OpenAPIHono<AppEnv>) {
  app.openapi(getMailboxRoute, async (c) => c.json(await getMailboxSettings(serviceContext(c)), 200))
  app.openapi(setMailboxRoute, async (c) => c.json(await setMailboxSettings(serviceContext(c), c.req.valid('json')), 200))
  app.openapi(deleteMailboxRoute, async (c) => c.json(await deleteMailboxSettings(serviceContext(c)), 200))
  app.openapi(testMailboxRoute, async (c) => c.json(await testMailbox(serviceContext(c), c.req.valid('json')), 200))
  app.openapi(checkMailboxRoute, async (c) => c.json(await checkMailbox(serviceContext(c), { trigger: 'manual' }), 200))
  app.openapi(mailboxMessagesRoute, async (c) => c.json(await listMailboxMessages(serviceContext(c)), 200))
  app.openapi(sourcesRoute, (c) => c.json(listSupplierSources(), 200))
  app.openapi(testAccountRoute, async (c) =>
    c.json(await testSupplierLogin(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(fetchRoute, async (c) => c.json(await startSupplierFetch(serviceContext(c), c.req.valid('param').id, { trigger: 'manual' }), 202))
  app.openapi(fetchRunsRoute, async (c) => c.json(await listFetchRuns(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(getAccountRoute, async (c) => c.json(await getSupplierAccount(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(setAccountRoute, async (c) =>
    c.json(await setSupplierAccount(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(deleteAccountRoute, async (c) => c.json(await deleteSupplierAccount(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(listSuppliersRoute, async (c) => c.json(await listSuppliers(serviceContext(c)), 200))
  app.openapi(createSupplierRoute, async (c) => c.json(await createSupplier(serviceContext(c), c.req.valid('json')), 201))
  app.openapi(getSupplierRoute, async (c) => c.json(await getSupplier(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(updateSupplierRoute, async (c) =>
    c.json(await updateSupplier(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(deleteSupplierRoute, async (c) => c.json(await deleteSupplier(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(listGroupsRoute, async (c) => c.json(await listDiscountGroups(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(setGroupsRoute, async (c) =>
    c.json(await setDiscountGroups(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(importRoute, async (c) => {
    const form = c.req.valid('form')
    const started = await startCatalogImport(serviceContext(c), {
      supplierId: c.req.valid('param').id,
      fileName: form.file.name,
      data: form.file,
      ...(form.mode ? { mode: form.mode } : {}),
    })
    return c.json(started, 202)
  })
  app.openapi(listImportsRoute, async (c) => c.json(await listCatalogImports(serviceContext(c), c.req.valid('query').supplierId), 200))
  app.openapi(getImportRoute, async (c) => c.json(await getCatalogImport(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(searchRoute, async (c) => c.json(await searchArticles(serviceContext(c), c.req.valid('query')), 200))
  app.openapi(articleRoute, async (c) => c.json(await getArticle(serviceContext(c), c.req.valid('query')), 200))
  app.openapi(compareRoute, async (c) => c.json(await comparePrices(serviceContext(c), c.req.valid('query')), 200))
  app.openapi(positionRoute, async (c) => c.json(await articlePosition(serviceContext(c), c.req.valid('json')), 200))
}
