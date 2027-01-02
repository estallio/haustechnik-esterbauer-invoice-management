// E-mail: the app's one mail account (sending and receiving) and the log of mails sent to customers.
import { index, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'
import { user } from './auth.ts'
import { documents } from './domain.ts'

/**
 * The app's mail account (one row `default`): sign-in codes and documents go out over SMTP, the Datanorm mails of the
 * suppliers come in over IMAP (`datanorm_mailbox`). Same user and password for both; the password is encrypted.
 */
export const mailAccount = pgTable('mail_account', {
  id: text('id').primaryKey(),
  username: text('username').notNull(),
  passwordEncrypted: text('password_encrypted').notNull(),
  smtpHost: text('smtp_host').notNull(),
  /** 465 = TLS from the start, any other port: STARTTLS required. */
  smtpPort: integer('smtp_port').notNull().default(587),
  imapHost: text('imap_host').notNull(),
  /** 993 = TLS from the start, any other port: STARTTLS required. */
  imapPort: integer('imap_port').notNull().default(993),
  /** Sender address; the name comes from the company data. */
  fromAddress: text('from_address').notNull(),
  /** Where answers of customers and the office's copy go (empty = the sender address). */
  replyTo: text('reply_to').notNull().default(''),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const DOCUMENT_MAIL_STATUSES = ['sending', 'sent', 'failed'] as const

/** Mails with a document to customers: to whom, when, which frozen PDF. No mail texts. */
export const documentMails = pgTable(
  'document_mails',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    /** The attached PDF (`files`, kind `issued_pdf`; kept when the document is deleted). */
    fileId: text('file_id').notNull(),
    recipients: jsonb('recipients').$type<string[]>().notNull(),
    subject: text('subject').notNull(),
    status: text('status', { enum: DOCUMENT_MAIL_STATUSES }).notNull(),
    /** Why it failed, or which addresses were refused. */
    note: text('note').notNull().default(''),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
    sentBy: text('sent_by').references(() => user.id, { onDelete: 'set null' }),
  },
  (t) => [index('document_mails_document_id_idx').on(t.documentId, t.sentAt)],
)
