import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import { createCustomer, deleteCustomer, getCustomer, listCustomers, updateCustomer } from '../services/customers.ts'
import { CustomerInputSchema, CustomerListResultSchema, CustomerSchema, CustomerUpdateInputSchema } from '../services/schemas.ts'
import type { AppEnv } from '../types.ts'
import { BooleanQuery, IdParamSchema, errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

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
      includeDeleted: BooleanQuery,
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
  summary: 'Kunde anlegen',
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
  summary: 'Kunde löschen (Soft-Delete)',
  request: { params: IdParamSchema },
  responses: { 200: jsonContent(CustomerSchema, 'Gelöscht'), ...errorResponses(404) },
})

export function registerCustomers(app: OpenAPIHono<AppEnv>) {
  app.openapi(listRoute, async (c) => {
    const { includeDeleted, ...query } = c.req.valid('query')
    return c.json(await listCustomers(serviceContext(c), { ...query, includeDeleted: includeDeleted === 'true' }), 200)
  })
  app.openapi(createCustomerRoute, async (c) => c.json(await createCustomer(serviceContext(c), c.req.valid('json')), 201))
  app.openapi(getRoute, async (c) => c.json(await getCustomer(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(updateRoute, async (c) =>
    c.json(await updateCustomer(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(deleteRoute, async (c) => c.json(await deleteCustomer(serviceContext(c), c.req.valid('param').id), 200))
}
