import { createRoute, z } from '@hono/zod-openapi'
import type { OpenAPIHono } from '@hono/zod-openapi'
import { requireSession } from '../middleware/require-session.ts'
import {
  ASSISTANT_CHAT_ID_MESSAGE,
  ASSISTANT_CHAT_ID_PATTERN,
  AssistantChatInputSchema,
  AssistantChatListSchema,
  AssistantChatSchema,
  AssistantChatSummarySchema,
} from '../services/assistantChatSchemas.ts'
import { deleteAssistantChat, getAssistantChat, listAssistantChats, saveAssistantChat } from '../services/assistantChats.ts'
import type { AppEnv } from '../types.ts'
import { errorResponses, jsonBody, jsonContent, security, serviceContext } from './common.ts'

// Own chats of the signed-in person only (someone else's id → 404); API keys get 403 (agents have no access).
const tags = ['assistant']
const middleware = [requireSession]

const ChatParamSchema = z.object({
  id: z.string().regex(ASSISTANT_CHAT_ID_PATTERN, ASSISTANT_CHAT_ID_MESSAGE).openapi({ param: { name: 'id', in: 'path' }, example: 'k3J9x2-Qm7' }),
})

const listRoute = createRoute({
  method: 'get',
  path: '/api/assistant/chats',
  tags,
  security,
  middleware,
  summary: 'Eigene Assistenten-Chats (zuletzt geänderte zuerst)',
  request: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(200).optional(),
      offset: z.coerce.number().int().min(0).optional(),
    }),
  },
  responses: { 200: jsonContent(AssistantChatListSchema, 'Chats'), ...errorResponses(422) },
})

const getRoute = createRoute({
  method: 'get',
  path: '/api/assistant/chats/{id}',
  tags,
  security,
  middleware,
  summary: 'Eigenen Chat mit allen Nachrichten laden',
  request: { params: ChatParamSchema },
  responses: { 200: jsonContent(AssistantChatSchema, 'Chat'), ...errorResponses(404, 422) },
})

const putRoute = createRoute({
  method: 'put',
  path: '/api/assistant/chats/{id}',
  tags,
  security,
  middleware,
  summary: 'Chat speichern (anlegen oder ersetzen; ID wählt der Browser, höchstens 8 MB)',
  request: { params: ChatParamSchema, body: jsonBody(AssistantChatInputSchema) },
  responses: { 200: jsonContent(AssistantChatSummarySchema, 'Gespeichert'), ...errorResponses(404, 422) },
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/api/assistant/chats/{id}',
  tags,
  security,
  middleware,
  summary: 'Eigenen Chat endgültig löschen',
  request: { params: ChatParamSchema },
  responses: { 204: { description: 'Gelöscht' }, ...errorResponses(404, 422) },
})

export function registerAssistantChats(app: OpenAPIHono<AppEnv>) {
  app.openapi(listRoute, async (c) => c.json(await listAssistantChats(serviceContext(c), c.req.valid('query')), 200))
  app.openapi(getRoute, async (c) => c.json(await getAssistantChat(serviceContext(c), c.req.valid('param').id), 200))
  app.openapi(putRoute, async (c) =>
    c.json(await saveAssistantChat(serviceContext(c), c.req.valid('param').id, c.req.valid('json')), 200),
  )
  app.openapi(deleteRoute, async (c) => {
    await deleteAssistantChat(serviceContext(c), c.req.valid('param').id)
    return c.body(null, 204)
  })
}
