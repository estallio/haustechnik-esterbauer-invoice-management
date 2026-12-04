// Stored chats of the in-app assistant: each signed-in person sees and changes only their own chats (someone else's id
// answers 404, so existence never leaks). Agents (MCP, API keys) have no access. `exportAssistantChats` feeds the
// `chats:export` CLI (JSON Lines for evals, few-shot context and analysis).
import { and, asc, count, desc, eq, gte, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { assistantChats, user } from '../db/schema/index.ts'
import {
  AssistantChatExportFilterSchema,
  AssistantChatIdSchema,
  AssistantChatInputSchema,
  AssistantChatListFilterSchema,
} from './assistantChatSchemas.ts'
import type {
  AssistantChat,
  AssistantChatExportFilter,
  AssistantChatExportRecord,
  AssistantChatInput,
  AssistantChatList,
  AssistantChatListFilter,
  AssistantChatSummary,
} from './assistantChatSchemas.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, notFound, parseOrThrow } from './errors.ts'
import { forbidAgent } from './permissions.ts'

type ChatRow = typeof assistantChats.$inferSelect

const summaryColumns = {
  id: assistantChats.id,
  title: assistantChats.title,
  messageCount: assistantChats.messageCount,
  createdAt: assistantChats.createdAt,
  updatedAt: assistantChats.updatedAt,
}

function toSummary(row: Pick<ChatRow, 'id' | 'title' | 'messageCount' | 'createdAt' | 'updatedAt'>): AssistantChatSummary {
  return {
    id: row.id,
    title: row.title,
    messageCount: row.messageCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** The signed-in person owning the chats; agents and calls without a user are rejected. */
function ownerOf(ctx: ServiceContext): string {
  forbidAgent(ctx, 'Der Zugriff auf Assistenten-Chats')
  if (!ctx.userId) throw new ServiceError('unauthorized', 'Nicht angemeldet')
  return ctx.userId
}

const chatNotFound = (id: string) => notFound(`Chat ${id} nicht gefunden.`)

export async function listAssistantChats(ctx: ServiceContext, filter: AssistantChatListFilter = {}): Promise<AssistantChatList> {
  const userId = ownerOf(ctx)
  const f = parseOrThrow(AssistantChatListFilterSchema, filter, 'Abfrage')
  const where = eq(assistantChats.userId, userId)
  const [rows, [total]] = await Promise.all([
    ctx.db
      .select(summaryColumns)
      .from(assistantChats)
      .where(where)
      .orderBy(desc(assistantChats.updatedAt), desc(assistantChats.id))
      .limit(f.limit)
      .offset(f.offset),
    ctx.db.select({ value: count() }).from(assistantChats).where(where),
  ])
  return { items: rows.map(toSummary), total: total?.value ?? 0 }
}

export async function getAssistantChat(ctx: ServiceContext, id: string): Promise<AssistantChat> {
  const userId = ownerOf(ctx)
  const chatId = parseOrThrow(AssistantChatIdSchema, id, 'Chat-ID')
  const [row] = await ctx.db
    .select()
    .from(assistantChats)
    .where(and(eq(assistantChats.id, chatId), eq(assistantChats.userId, userId)))
  if (!row) throw chatNotFound(chatId)
  return { ...toSummary(row), messages: row.messages }
}

/** Creates or replaces a chat of the signed-in person (title and all messages). Someone else's id → 404. */
export async function saveAssistantChat(ctx: ServiceContext, id: string, input: AssistantChatInput): Promise<AssistantChatSummary> {
  const userId = ownerOf(ctx)
  const chatId = parseOrThrow(AssistantChatIdSchema, id, 'Chat-ID')
  const data = parseOrThrow(AssistantChatInputSchema, input, 'Chat')
  const now = nowOf(ctx)
  // One statement: the update only applies to an own chat; a foreign row makes RETURNING empty.
  const [row] = await ctx.db
    .insert(assistantChats)
    .values({ id: chatId, userId, title: data.title, messages: data.messages, messageCount: data.messages.length, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: assistantChats.id,
      set: {
        title: sql`excluded.title`,
        messages: sql`excluded.messages`,
        messageCount: sql`excluded.message_count`,
        updatedAt: now,
      },
      setWhere: eq(assistantChats.userId, userId),
    })
    .returning(summaryColumns)
  if (!row) throw chatNotFound(chatId)
  return toSummary(row)
}

export async function deleteAssistantChat(ctx: ServiceContext, id: string): Promise<void> {
  const userId = ownerOf(ctx)
  const chatId = parseOrThrow(AssistantChatIdSchema, id, 'Chat-ID')
  const deleted = await ctx.db
    .delete(assistantChats)
    .where(and(eq(assistantChats.id, chatId), eq(assistantChats.userId, userId)))
    .returning({ id: assistantChats.id })
  if (deleted.length === 0) throw chatNotFound(chatId)
}

/**
 * All stored chats (oldest first) for the JSON Lines export, read in batches. Optional filters: one user (email) and
 * chats changed on or after a day (`since`, 00:00 UTC). An unknown email is an error (404).
 */
export async function* exportAssistantChats(
  db: Db,
  filter: AssistantChatExportFilter = {},
  options: { batchSize?: number } = {},
): AsyncGenerator<AssistantChatExportRecord> {
  const f = parseOrThrow(AssistantChatExportFilterSchema, filter, 'Filter')
  const conditions: SQL[] = []
  if (f.userEmail) {
    const email = f.userEmail.toLowerCase()
    const [owner] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
    if (!owner) throw notFound(`Benutzer ${email} nicht gefunden.`)
    conditions.push(eq(assistantChats.userId, owner.id))
  }
  if (f.since) conditions.push(gte(assistantChats.updatedAt, new Date(`${f.since}T00:00:00.000Z`)))
  const where = conditions.length > 0 ? and(...conditions) : undefined
  const batchSize = options.batchSize ?? 50
  for (let offset = 0; ; offset += batchSize) {
    const rows = await db
      .select({ chat: assistantChats, userEmail: user.email })
      .from(assistantChats)
      .innerJoin(user, eq(user.id, assistantChats.userId))
      .where(where)
      .orderBy(asc(assistantChats.createdAt), asc(assistantChats.id))
      .limit(batchSize)
      .offset(offset)
    for (const { chat, userEmail } of rows) {
      yield {
        chatId: chat.id,
        userEmail,
        title: chat.title,
        createdAt: chat.createdAt.toISOString(),
        updatedAt: chat.updatedAt.toISOString(),
        messageCount: chat.messageCount,
        messages: chat.messages,
      }
    }
    if (rows.length < batchSize) return
  }
}
