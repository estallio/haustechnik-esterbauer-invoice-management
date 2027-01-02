// E-mail: the mail account (settings) and mails with documents to customers.
import { z } from 'zod'

const IdSchema = z.string().min(1)
const IsoDateTimeSchema = z.iso.datetime()
/** Version of the document (optimistic locking). */
const VersionSchema = z.int().positive()
const PortSchema = z.int().min(1).max(65535)
const HostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9.-]+$/, 'Nur der Name des Servers, z. B. mail.example.at.')
  .max(200)
const AddressSchema = z.email('Diese E-Mail-Adresse ist ungültig.').max(254)

export const MailAccountSchema = z
  .object({
    username: z.string(),
    smtpHost: z.string(),
    smtpPort: z.int(),
    imapHost: z.string(),
    imapPort: z.int(),
    fromAddress: z.string(),
    /** Answers and the office's copy go here; empty = the sender address. */
    replyTo: z.string(),
    updatedAt: IsoDateTimeSchema,
  })
  .meta({ id: 'MailAccount', description: 'E-Mail-Konto der App; das Passwort verlässt den Server nie.' })
export type MailAccount = z.infer<typeof MailAccountSchema>

export const MailAccountInputSchema = z
  .object({
    username: z.string().trim().min(1, 'Der Benutzername fehlt.').max(254),
    /** Leave out to keep the stored password (not possible with other servers, ports or another user). */
    password: z.string().min(1).max(500).optional(),
    smtpHost: HostSchema,
    smtpPort: PortSchema.default(587),
    imapHost: HostSchema,
    imapPort: PortSchema.default(993),
    /** Leave out when the username is the address. */
    fromAddress: AddressSchema.optional(),
    replyTo: AddressSchema.or(z.literal('')).default(''),
  })
  .meta({ id: 'MailAccountInput' })
export type MailAccountInput = z.input<typeof MailAccountInputSchema>

const CheckSchema = z.object({ ok: z.boolean(), message: z.string() })
export const MailAccountTestSchema = z
  .object({ smtp: CheckSchema, imap: CheckSchema })
  .meta({ id: 'MailAccountTest', description: 'Ergebnis des Verbindungstests: Senden (SMTP) und Empfangen (IMAP)' })
export type MailAccountTest = z.infer<typeof MailAccountTestSchema>

export const DocumentMailSchema = z
  .object({
    id: IdSchema,
    recipients: z.array(z.string()),
    subject: z.string(),
    status: z.enum(['sending', 'sent', 'failed']),
    note: z.string(),
    sentAt: IsoDateTimeSchema,
    /** Name of the user who sent it. */
    sentBy: z.string().nullable(),
    /** The attached frozen PDF. */
    filePath: z.string(),
  })
  .meta({ id: 'DocumentMail' })
export type DocumentMail = z.infer<typeof DocumentMailSchema>

export const DocumentMailDraftSchema = z
  .object({
    /** A mail account is set up. */
    configured: z.boolean(),
    /**
     * `ready`: the frozen PDF can be sent; `not_issued`: issue it first; `outdated`: the content was changed after the
     * last issue – issue it again first.
     */
    state: z.enum(['ready', 'not_issued', 'outdated']),
    recipients: z.array(z.string()),
    subject: z.string(),
    text: z.string(),
    /** Address of the office: gets answers and, if wanted, a copy. */
    office: z.string(),
    filename: z.string().nullable(),
    version: VersionSchema,
  })
  .meta({ id: 'DocumentMailDraft', description: 'Vorschlag für die E-Mail; es wird nichts gesendet.' })
export type DocumentMailDraft = z.infer<typeof DocumentMailDraftSchema>

export const DocumentMailInputSchema = z
  .object({
    recipients: z.array(AddressSchema).min(1, 'Der Empfänger fehlt.').max(10),
    subject: z.string().trim().min(1, 'Der Betreff fehlt.').max(200),
    text: z.string().trim().min(1, 'Der Text fehlt.').max(10_000),
    /** Blind copy to the office's address. */
    copyToOffice: z.boolean().default(true),
    /** Version the user saw; a document changed meanwhile is not sent (409). */
    version: VersionSchema,
  })
  .meta({ id: 'DocumentMailInput' })
export type DocumentMailInput = z.input<typeof DocumentMailInputSchema>
