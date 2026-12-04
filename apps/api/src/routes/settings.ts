import { createRoute } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import { CompanySettingsSchema, NumberRangesOutSchema, NumberRangesUpdateSchema } from '../services/schemas.ts'
import {
  getNumberRanges,
  requireCompanySettings,
  updateCompanySettings,
  updateNumberRanges,
} from '../services/settings.ts'
import type { AppEnv } from '../types.ts'
import { errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const tags = ['settings']
const middleware = [requireSession]

const getCompanyRoute = createRoute({
  method: 'get',
  path: '/api/settings/company',
  tags,
  security,
  middleware,
  summary: 'Firmendaten (Kopf/Fußzeile im PDF)',
  responses: { 200: jsonContent(CompanySettingsSchema, 'Firmendaten'), ...errorResponses(422) },
})

const putCompanyRoute = createRoute({
  method: 'put',
  path: '/api/settings/company',
  tags,
  security,
  middleware,
  summary: 'Firmendaten speichern (Administratoren)',
  request: { body: jsonBody(CompanySettingsSchema) },
  responses: { 200: jsonContent(CompanySettingsSchema, 'Gespeichert'), ...errorResponses(422) },
})

const getRangesRoute = createRoute({
  method: 'get',
  path: '/api/settings/number-ranges',
  tags,
  security,
  middleware,
  summary: 'Nummernkreise (Angebote, Rechnungen, Kunden) mit Zeitpunkt der Vergabe',
  responses: { 200: jsonContent(NumberRangesOutSchema, 'Nummernkreise') },
})

const putRangesRoute = createRoute({
  method: 'put',
  path: '/api/settings/number-ranges',
  tags,
  security,
  middleware,
  summary: 'Nummernkreise ändern (Administratoren; Platzhalter {YYYY}, {YY}, {SEQ}, {SEQ:n}; `assignOn`: create | issue)',
  request: { body: jsonBody(NumberRangesUpdateSchema) },
  responses: { 200: jsonContent(NumberRangesOutSchema, 'Gespeichert'), ...errorResponses(422) },
})

export function registerSettings(app: OpenAPIHono<AppEnv>) {
  app.openapi(getCompanyRoute, async (c) => c.json(await requireCompanySettings(serviceContext(c)), 200))
  app.openapi(putCompanyRoute, async (c) => c.json(await updateCompanySettings(serviceContext(c), c.req.valid('json')), 200))
  app.openapi(getRangesRoute, async (c) => c.json(await getNumberRanges(serviceContext(c)), 200))
  app.openapi(putRangesRoute, async (c) => c.json(await updateNumberRanges(serviceContext(c), c.req.valid('json')), 200))
}
