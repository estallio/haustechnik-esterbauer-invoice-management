// Schemas of the stored assistant chats (REST input/output and the JSON Lines export).
import { IsoDateSchema, IsoDateTimeSchema } from '@hte/shared'
import { z } from 'zod'

/** Chat id chosen by the browser (uuid-like). */
export const ASSISTANT_CHAT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const ASSISTANT_CHAT_ID_MESSAGE = 'Ungültige Chat-ID (1–64 Zeichen: A–Z, a–z, 0–9, _ und -).'
export const AssistantChatIdSchema = z.string().regex(ASSISTANT_CHAT_ID_PATTERN, ASSISTANT_CHAT_ID_MESSAGE)

/** One AI SDK `UIMessage`: `id`, `role` and `parts` are checked, everything else is stored as-is. */
export const AssistantChatMessageSchema = z.looseObject({
  id: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  parts: z.array(z.unknown()),
})

export const ASSISTANT_CHAT_MAX_MESSAGES = 1000

export const AssistantChatInputSchema = z
  .object({
    title: z.string().trim().min(1, 'Der Titel darf nicht leer sein.').max(200, 'Der Titel ist zu lang (höchstens 200 Zeichen).'),
    messages: z
      .array(AssistantChatMessageSchema)
      .min(1, 'Der Chat braucht mindestens eine Nachricht.')
      .max(ASSISTANT_CHAT_MAX_MESSAGES, `Der Chat hat zu viele Nachrichten (höchstens ${ASSISTANT_CHAT_MAX_MESSAGES}).`),
  })
  .meta({ id: 'AssistantChatInput' })
export type AssistantChatInput = z.input<typeof AssistantChatInputSchema>

export const AssistantChatSummarySchema = z
  .object({
    id: z.string(),
    title: z.string(),
    messageCount: z.int(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'AssistantChatSummary' })
export type AssistantChatSummary = z.infer<typeof AssistantChatSummarySchema>

export const AssistantChatSchema = AssistantChatSummarySchema.extend({
  /** AI SDK `UIMessage[]` as saved. */
  messages: z.array(z.unknown()),
}).meta({ id: 'AssistantChat' })
export type AssistantChat = z.infer<typeof AssistantChatSchema>

export const AssistantChatListFilterSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})
export type AssistantChatListFilter = z.input<typeof AssistantChatListFilterSchema>

export const AssistantChatListSchema = z
  .object({ items: z.array(AssistantChatSummarySchema), total: z.int() })
  .meta({ id: 'AssistantChatList' })
export type AssistantChatList = z.infer<typeof AssistantChatListSchema>

export const AssistantChatExportFilterSchema = z.object({
  /** Only chats of this user (email). */
  userEmail: z.string().trim().min(1).optional(),
  /** Only chats changed on or after this day (00:00 UTC). */
  since: IsoDateSchema.optional(),
})
export type AssistantChatExportFilter = z.input<typeof AssistantChatExportFilterSchema>

/** One line of `chats:export` (JSON Lines). */
export interface AssistantChatExportRecord {
  chatId: string
  userEmail: string
  title: string
  createdAt: string
  updatedAt: string
  messageCount: number
  messages: unknown[]
}
