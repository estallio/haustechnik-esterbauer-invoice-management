// Chats of the in-app assistant (apps/agent), one row per chat and user. The browser chooses the id and saves the whole
// conversation (AI SDK `UIMessage[]`, stored as-is) after every turn, so chats can be reopened and exported for evals.
// Chats contain customer data: they are part of the normal database backup and are deleted together with their user.
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { user } from './auth.ts'

export const assistantChats = pgTable(
  'assistant_chats',
  {
    /** Chosen by the browser (uuid-like, `^[A-Za-z0-9_-]{1,64}$`). */
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** AI SDK `UIMessage[]` exactly as sent by the browser. */
    messages: jsonb('messages').$type<unknown[]>().notNull(),
    /** Denormalized `messages.length` for the list. */
    messageCount: integer('message_count').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('assistant_chats_user_id_updated_at_idx').on(t.userId, t.updatedAt.desc())],
)
