import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import { documentMailDraft, listDocumentMails, sendDocumentMail } from '../services/documentMail.ts'
import { deleteMailAccount, getMailAccount, sendTestMail, setMailAccount, testMailAccount } from '../services/mail.ts'
import {
  DocumentMailDraftSchema,
  DocumentMailInputSchema,
  DocumentMailSchema,
  MailAccountInputSchema,
  MailAccountSchema,
  MailAccountTestSchema,
} from '../services/mailSchemas.ts'
import type { AppEnv } from '../types.ts'
import { IdParamSchema, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const tags = ['E-Mail']
const middleware = [requireSession]

const getAccountRoute = createRoute({
  method: 'get',
  path: '/api/mail-account',
  tags,
  security,
  middleware,
  summary: 'E-Mail-Konto der App (ohne Passwort; nur Administratoren)',
  responses: { 200: jsonContent(MailAccountSchema.nullable(), 'Konto oder null'), ...errorResponses() },
})

const setAccountRoute = createRoute({
  method: 'put',
  path: '/api/mail-account',
  tags,
  security,
  middleware,
  summary: 'E-Mail-Konto einstellen (Passwort wird verschlüsselt; ohne `password` bleibt das bisherige)',
  request: { body: jsonBody(MailAccountInputSchema) },
  responses: { 200: jsonContent(MailAccountSchema, 'Gespeichert'), ...errorResponses(409, 422) },
})

const deleteAccountRoute = createRoute({
  method: 'delete',
  path: '/api/mail-account',
  tags,
  security,
  middleware,
  summary: 'E-Mail-Konto entfernen',
  responses: { 200: jsonContent(z.object({ deleted: z.boolean() }), 'Entfernt'), ...errorResponses() },
})

const testAccountRoute = createRoute({
  method: 'post',
  path: '/api/mail-account/test',
  tags,
  security,
  middleware,
  summary: 'Anmeldung an beiden Mailservern testen (Werte aus dem Formular; speichert und sendet nichts)',
  request: { body: jsonBody(MailAccountInputSchema) },
  responses: { 200: jsonContent(MailAccountTestSchema, 'Ergebnis'), ...errorResponses(409, 422) },
})

const testMailRoute = createRoute({
  method: 'post',
  path: '/api/mail-account/test-mail',
  tags,
  security,
  middleware,
  summary: 'Testmail an den angemeldeten Administrator senden',
  responses: { 200: jsonContent(z.object({ sentTo: z.string() }), 'Gesendet'), ...errorResponses(409, 422, 502) },
})

const draftRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/mail-draft',
  tags,
  security,
  middleware,
  summary: 'Vorschlag für die E-Mail mit dem Beleg (Empfänger, Betreff, Text); sendet nichts',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(DocumentMailDraftSchema, 'Vorschlag'), ...errorResponses(404) },
})

const listRoute = createRoute({
  method: 'get',
  path: '/api/documents/{id}/mails',
  tags,
  security,
  middleware,
  summary: 'Gesendete E-Mails des Belegs, neueste zuerst',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(z.object({ items: z.array(DocumentMailSchema) }), 'E-Mails'), ...errorResponses(404) },
})

const sendRoute = createRoute({
  method: 'post',
  path: '/api/documents/{id}/mails',
  tags,
  security,
  middleware,
  summary: 'Ausgestellten Beleg per E-Mail senden (fixiertes PDF im Anhang)',
  description: 'Nur für Menschen, nicht für Agents. 409, wenn der Beleg nicht oder nicht im aktuellen Stand ausgestellt ist.',
  request: { params: IdParamSchema, body: jsonBody(DocumentMailInputSchema) },
  responses: { 201: jsonContent(DocumentMailSchema, 'Gesendet'), ...errorResponses(404, 409, 422, 502) },
})

export function registerMail(app: OpenAPIHono<AppEnv>) {
  app.openapi(getAccountRoute, async (c) => c.json(await getMailAccount(serviceContext(c)), 200))
  app.openapi(setAccountRoute, async (c) => c.json(await setMailAccount(serviceContext(c), c.req.valid('json')), 200))
  app.openapi(deleteAccountRoute, async (c) => c.json(await deleteMailAccount(serviceContext(c)), 200))
  app.openapi(testAccountRoute, async (c) => c.json(await testMailAccount(serviceContext(c), c.req.valid('json')), 200))
  app.openapi(testMailRoute, async (c) => c.json(await sendTestMail(serviceContext(c)), 200))
  app.openapi(draftRoute, async (c) => c.json(await documentMailDraft(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(listRoute, async (c) => c.json(await listDocumentMails(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(sendRoute, async (c) => c.json(await sendDocumentMail(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 201))
}
