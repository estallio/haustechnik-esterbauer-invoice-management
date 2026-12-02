import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import { customerOverview } from '../services/analysis.ts'
import { createCustomer, deleteCustomer, getCustomer, listCustomers, updateCustomer } from '../services/customers.ts'
import {
  CustomerInputSchema,
  CustomerListResultSchema,
  CustomerOverviewSchema,
  CustomerSchema,
  CustomerUpdateInputSchema,
  SiteInputSchema,
  SiteListSchema,
  SiteSchema,
  SiteUpdateInputSchema,
} from '../services/schemas.ts'
import { createSite, deleteSite, listSites, updateSite } from '../services/sites.ts'
import type { AppEnv } from '../types.ts'
import { IdParamSchema, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

const tags = ['customers']
const middleware = [requireSession]

const listRoute = createRoute({
  method: 'get',
  path: '/api/customers',
  tags,
  security,
  middleware,
  summary: 'Kunden suchen (Name, Kundennummer, Adresse, E-Mail)',
  request: {
    query: z.object({
      q: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).optional(),
    }),
  },
  responses: { 200: jsonContent(CustomerListResultSchema, 'Trefferliste'), ...errorResponses(422) },
})

const createCustomerRoute = createRoute({
  method: 'post',
  path: '/api/customers',
  tags,
  security,
  middleware,
  summary: 'Kunde anlegen (Kundennummer aus dem Nummernkreis, falls `customerNumber` fehlt)',
  request: { body: jsonBody(CustomerInputSchema) },
  responses: { 201: jsonContent(CustomerSchema, 'Angelegt'), ...errorResponses(409, 422) },
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/customers/{id}',
  tags,
  security,
  middleware,
  summary: 'Kunde laden',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(CustomerSchema, 'Kunde'), ...errorResponses(404) },
})

const updateRoute = createRoute({
  method: 'patch',
  path: '/api/customers/{id}',
  tags,
  security,
  middleware,
  summary: 'Kunde ändern (nur übergebene Felder)',
  request: { params: IdParamSchema, body: jsonBody(CustomerUpdateInputSchema) },
  responses: { 200: jsonContent(CustomerSchema, 'Geändert'), ...errorResponses(404, 409, 422) },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/customers/{id}',
  tags,
  security,
  middleware,
  summary: 'Kunde endgültig löschen (mit Standorten und Dateien; Belege behalten ihre Kundendaten)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(CustomerSchema, 'Gelöscht'), ...errorResponses(404) },
})

const overviewRoute = createRoute({
  method: 'get',
  path: '/api/customers/{id}/overview',
  tags,
  security,
  middleware,
  summary: 'Kundenübersicht: Belege je Status, offene Rechnungen, Summen, Standorte, letzte Aktivität',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(CustomerOverviewSchema, 'Übersicht'), ...errorResponses(404) },
})

const SiteParamsSchema = IdParamSchema.extend({
  siteId: z.string().min(1).openapi({ param: { name: 'siteId', in: 'path' } }),
})

const listSitesRoute = createRoute({
  method: 'get',
  path: '/api/customers/{id}/sites',
  tags,
  security,
  middleware,
  summary: 'Standorte des Kunden',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(SiteListSchema, 'Standorte'), ...errorResponses(404) },
})

const createSiteRoute = createRoute({
  method: 'post',
  path: '/api/customers/{id}/sites',
  tags,
  security,
  middleware,
  summary: 'Standort anlegen (Baustelle/Adresse)',
  request: { params: IdParamSchema, body: jsonBody(SiteInputSchema) },
  responses: { 201: jsonContent(SiteSchema, 'Angelegt'), ...errorResponses(404, 422) },
})

const updateSiteRoute = createRoute({
  method: 'patch',
  path: '/api/customers/{id}/sites/{siteId}',
  tags,
  security,
  middleware,
  summary: 'Standort ändern (Belege behalten ihre Momentaufnahme)',
  request: { params: SiteParamsSchema, body: jsonBody(SiteUpdateInputSchema) },
  responses: { 200: jsonContent(SiteSchema, 'Geändert'), ...errorResponses(404, 422) },
})

const deleteSiteRoute = createRoute({
  method: 'delete',
  path: '/api/customers/{id}/sites/{siteId}',
  tags,
  security,
  middleware,
  summary: 'Standort endgültig löschen (Belege behalten ihre Momentaufnahme)',
  request: { params: SiteParamsSchema },
  responses: { 200: jsonContent(SiteSchema, 'Gelöscht'), ...errorResponses(404) },
})

export function registerCustomers(app: OpenAPIHono<AppEnv>) {
  app.openapi(listRoute, async (c) => {
    return c.json(await listCustomers(serviceContext(c), c.req.valid('query')), 200)
  })
  app.openapi(createCustomerRoute, async (c) => c.json(await createCustomer(serviceContext(c), c.req.valid('json')), 201))
  app.openapi(getRoute, async (c) => c.json(await getCustomer(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(updateRoute, async (c) =>
    c.json(await updateCustomer(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(deleteRoute, async (c) => c.json(await deleteCustomer(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(overviewRoute, async (c) => c.json(await customerOverview(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(listSitesRoute, async (c) => c.json(await listSites(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(createSiteRoute, async (c) =>
    c.json(await createSite(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 201),
  )
  app.openapi(updateSiteRoute, async (c) => {
    const { id, siteId } = c.req.valid('param')
    return c.json(await updateSite(serviceContext(c), id, siteId, c.req.valid('json')), 200)
  })
  app.openapi(deleteSiteRoute, async (c) => {
    const { id, siteId } = c.req.valid('param')
    return c.json(await deleteSite(serviceContext(c), id, siteId), 200)
  })
}
