// The app's mail account: one user and password for sending (SMTP: sign-in codes, documents to customers) and receiving
// (IMAP: Datanorm mails, `datanormMailbox.ts`). Set in Settings → E-Mail by admins, password encrypted, never returned.
import { eq } from 'drizzle-orm'
import { createTransport } from 'nodemailer'
import { mailAccount, user } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { connectImap } from './imap.ts'
import type { MailboxConnector } from './imap.ts'
import { MailAccountInputSchema } from './mailSchemas.ts'
import type { MailAccount, MailAccountInput, MailAccountTest } from './mailSchemas.ts'
import { requireAdmin } from './permissions.ts'
import { getCompanySettings } from './settings.ts'

export { connectImap } from './imap.ts'
export type { MailboxClient, MailboxConnector } from './imap.ts'

const ID = 'default'

export interface SmtpLogin {
  host: string
  port: number
  username: string
  password: string
}

export interface OutgoingMail {
  from: { name: string; address: string }
  to: string[]
  bcc?: string[]
  replyTo?: string
  subject: string
  text: string
  /** Sent by the app itself (sign-in code): no automatic answers, please. */
  automatic?: boolean
  attachments?: { filename: string; content: Uint8Array; contentType: string }[]
}

export interface SmtpClient {
  /** Connects and signs in, sends nothing. */
  verify(): Promise<void>
  /** Answers with the recipients the server refused; rejects if it refused all. */
  send(mail: OutgoingMail): Promise<{ refused: string[] }>
}

/** Connections to the mail server (tests pass stand-ins). */
export interface MailConnectors {
  smtp?: (login: SmtpLogin) => SmtpClient
  imap?: MailboxConnector
}

const isLoopback = (host: string) => ['localhost', '127.0.0.1', '::1'].includes(host)

/** Real SMTP connection. Port 465 = TLS from the start, otherwise STARTTLS is required: nothing goes out unencrypted. */
export function connectSmtp(login: SmtpLogin): SmtpClient {
  const transport = createTransport({
    host: login.host,
    port: login.port,
    secure: login.port === 465,
    requireTLS: login.port !== 465 && !isLoopback(login.host),
    ...(login.username ? { auth: { user: login.username, pass: login.password } } : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  })
  return {
    async verify() {
      await transport.verify()
    },
    async send(mail) {
      const info = await transport.sendMail({
        from: mail.from,
        to: mail.to,
        ...(mail.bcc?.length ? { bcc: mail.bcc } : {}),
        ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
        subject: mail.subject,
        text: mail.text,
        ...(mail.automatic ? { headers: { 'Auto-Submitted': 'auto-generated' } } : {}),
        attachments: (mail.attachments ?? []).map((a) => ({ filename: a.filename, content: Buffer.from(a.content), contentType: a.contentType })),
      })
      return { refused: info.rejected.map((r: string | { address: string }) => (typeof r === 'string' ? r : r.address)) }
    },
  }
}

/** Understandable reason without echoing what was sent. */
export function mailError(error: unknown): string {
  const e = error as {
    authenticationFailed?: boolean
    code?: string
    command?: string
    response?: string
    responseText?: string
    message?: string
    tlsFailed?: boolean
  }
  if (e?.authenticationFailed || e?.code === 'EAUTH') return 'Anmeldung abgelehnt – Benutzer oder Passwort stimmt nicht.'
  if (e?.code === 'ENOTFOUND' || e?.code === 'EDNS') return 'Server nicht gefunden – Adresse prüfen.'
  if (e?.command === 'DATA' && !e.response) return 'Die Verbindung brach beim Senden ab – ob die E-Mail angekommen ist, ist unklar.'
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT') return 'Server nicht erreichbar – Adresse und Port prüfen.'
  if (e?.code === 'NoConnection' || e?.code === 'ECONNRESET' || e?.code === 'EPIPE' || e?.code === 'ECONNECTION') return 'Verbindung zum Mailserver unterbrochen.'
  if (e?.tlsFailed || e?.code === 'ETLS') return `Keine verschlüsselte Verbindung möglich (TLS bzw. STARTTLS): ${e.message ?? ''}`
  if (e?.response) return `Der Mailserver hat abgelehnt: ${e.response.slice(0, 300)}`
  if (e?.responseText) return `Server: ${e.responseText}`
  return e?.message || 'Verbindung fehlgeschlagen.'
}

// ---------- Settings ----------

type Row = typeof mailAccount.$inferSelect

const toAccount = (r: Row): MailAccount => ({
  username: r.username,
  smtpHost: r.smtpHost,
  smtpPort: r.smtpPort,
  imapHost: r.imapHost,
  imapPort: r.imapPort,
  fromAddress: r.fromAddress,
  replyTo: r.replyTo,
  updatedAt: r.updatedAt.toISOString(),
})

function secretsOf(ctx: Pick<ServiceContext, 'secrets'>) {
  if (!ctx.secrets) throw new ServiceError('conflict', 'Zugangsdaten können auf diesem Server nicht gespeichert werden (kein Schlüssel).')
  return ctx.secrets
}

export async function mailAccountRow(ctx: Pick<ServiceContext, 'db'>): Promise<Row | null> {
  const [r] = await ctx.db.select().from(mailAccount).where(eq(mailAccount.id, ID))
  return r ?? null
}

export async function getMailAccount(ctx: ServiceContext): Promise<MailAccount | null> {
  requireAdmin(ctx, 'E-Mail-Konto ansehen')
  const r = await mailAccountRow(ctx)
  return r ? toAccount(r) : null
}

/** The stored password only goes to the servers and user it was entered for. */
const PASSWORD_AGAIN = 'Server, Port oder Benutzer geändert – bitte das Passwort neu eingeben.'
const LOGIN_FIELDS = ['username', 'smtpHost', 'smtpPort', 'imapHost', 'imapPort'] as const

/** The checked input with the password to use: the entered one, otherwise the stored one. */
async function withPassword(ctx: ServiceContext, input: MailAccountInput) {
  const data = parseOrThrow(MailAccountInputSchema, input, 'E-Mail-Konto')
  const fromAddress = data.fromAddress ?? data.username
  if (!MailAccountInputSchema.shape.fromAddress.safeParse(fromAddress).success) {
    throw new ServiceError('validation_error', 'Bitte die Absenderadresse angeben (der Benutzername ist keine E-Mail-Adresse).')
  }
  const stored = await mailAccountRow(ctx)
  if (data.password === undefined) {
    if (!stored) throw new ServiceError('validation_error', 'Das Passwort fehlt.')
    if (LOGIN_FIELDS.some((key) => stored[key] !== data[key])) throw new ServiceError('validation_error', PASSWORD_AGAIN)
  }
  return { ...data, fromAddress, password: data.password ?? decrypt(ctx, stored!) }
}

export async function setMailAccount(ctx: ServiceContext, input: MailAccountInput): Promise<MailAccount> {
  requireAdmin(ctx, 'E-Mail-Konto einstellen')
  const { password, ...data } = await withPassword(ctx, input)
  const values = { ...data, passwordEncrypted: secretsOf(ctx).encrypt(password), updatedBy: ctx.userId, updatedAt: nowOf(ctx) }
  const [saved] = await ctx.db
    .insert(mailAccount)
    .values({ id: ID, ...values })
    .onConflictDoUpdate({ target: mailAccount.id, set: values })
    .returning()
  return toAccount(saved!)
}

export async function deleteMailAccount(ctx: ServiceContext): Promise<{ deleted: boolean }> {
  requireAdmin(ctx, 'E-Mail-Konto entfernen')
  const rows = await ctx.db.delete(mailAccount).where(eq(mailAccount.id, ID)).returning()
  return { deleted: rows.length > 0 }
}

function decrypt(ctx: Pick<ServiceContext, 'secrets'>, r: Row): string {
  try {
    return secretsOf(ctx).decrypt(r.passwordEncrypted)
  } catch {
    throw new ServiceError('conflict', 'Das gespeicherte E-Mail-Passwort lässt sich nicht entschlüsseln (Schlüssel geändert?) – bitte neu eingeben.')
  }
}

const loginsOf = (a: Pick<Row, (typeof LOGIN_FIELDS)[number]>, password: string) => ({
  smtp: { host: a.smtpHost, port: a.smtpPort, username: a.username, password },
  imap: { host: a.imapHost, port: a.imapPort, secure: a.imapPort === 993, username: a.username, password },
})

/** Stored account with decrypted password; `null` if none is set up. */
export async function storedMailLogin(ctx: Pick<ServiceContext, 'db' | 'secrets'>) {
  const r = await mailAccountRow(ctx)
  return r ? { account: r, ...loginsOf(r, decrypt(ctx, r)) } : null
}

/** Signs in to both servers with the form's values (password left out: the stored one); saves and sends nothing. */
export async function testMailAccount(ctx: ServiceContext, input: MailAccountInput): Promise<MailAccountTest> {
  requireAdmin(ctx, 'E-Mail-Konto testen')
  const data = await withPassword(ctx, input)
  const login = loginsOf(data, data.password)
  const attempt = async (run: () => Promise<string>) =>
    run().then(
      (message) => ({ ok: true, message }),
      (error: unknown) => ({ ok: false, message: mailError(error) }),
    )
  const [smtp, imap] = await Promise.all([
    attempt(async () => {
      await (ctx.mail?.smtp ?? connectSmtp)(login.smtp).verify()
      return 'Anmeldung erfolgreich.'
    }),
    attempt(async () => {
      const client = await (ctx.mail?.imap ?? connectImap)({ ...login.imap, folder: 'INBOX' })
      const count = client.count
      await client.close()
      return `Anmeldung erfolgreich, ${count} Nachricht${count === 1 ? '' : 'en'} im Posteingang.`
    }),
  ])
  return { smtp, imap }
}

// ---------- Sending ----------

/** Sends a mail from the app's account. Throws `conflict` (no account) or `mail_error`. */
export async function sendMail(
  ctx: Pick<ServiceContext, 'db' | 'secrets' | 'mail'>,
  mail: Omit<OutgoingMail, 'from'>,
): Promise<{ refused: string[] }> {
  const login = await storedMailLogin(ctx)
  if (!login) throw new ServiceError('conflict', 'Es ist noch kein E-Mail-Konto eingerichtet (Einstellungen → E-Mail).')
  const name = (await getCompanySettings(ctx))?.name.split('\n')[0]?.trim() || 'Rechnungsprogramm'
  try {
    return await (ctx.mail?.smtp ?? connectSmtp)(login.smtp).send({ ...mail, from: { name, address: login.account.fromAddress } })
  } catch (error) {
    throw new ServiceError('mail_error', mailError(error), { cause: error })
  }
}

/** Sends a short mail to the signed-in admin: shows that mails really arrive (and not in the spam folder). */
export async function sendTestMail(ctx: ServiceContext): Promise<{ sentTo: string }> {
  requireAdmin(ctx, 'Testmail senden')
  const [me] = ctx.userId ? await ctx.db.select({ email: user.email }).from(user).where(eq(user.id, ctx.userId)) : []
  if (!me) throw new ServiceError('validation_error', 'Kein angemeldeter Benutzer.')
  await sendMail(ctx, {
    to: [me.email],
    subject: 'Testmail aus dem Rechnungsprogramm',
    text: 'Diese E-Mail bestätigt: Das E-Mail-Konto der App ist richtig eingerichtet und kann senden.',
    automatic: true,
  })
  return { sentTo: me.email }
}

// ---------- Sign-in codes ----------

/** Lifetime of a sign-in code. */
export const LOGIN_CODE_MINUTES = 10

export interface LoginMailer {
  /** Whether codes can be sent at all (a mail account is set up). */
  ready(): Promise<boolean>
  send(email: string, code: string): Promise<void>
}

export function loginCodeMail(code: string, appUrl: string): { subject: string; text: string } {
  return {
    subject: `Anmeldecode: ${code}`,
    text: [
      `Der Code für die Anmeldung bei ${new URL(appUrl).host} lautet:`,
      '',
      code,
      '',
      `Er gilt ${LOGIN_CODE_MINUTES} Minuten und nur einmal.`,
      'Den Code niemandem weitergeben. Wurde keine Anmeldung gestartet, kann diese E-Mail ignoriert werden.',
    ].join('\n'),
  }
}

export function createLoginMailer(ctx: Pick<ServiceContext, 'db' | 'secrets' | 'mail'>, appUrl: string): LoginMailer {
  return {
    ready: async () => (await mailAccountRow(ctx)) !== null,
    send: async (email, code) => {
      await sendMail(ctx, { to: [email], ...loginCodeMail(code, appUrl), automatic: true })
    },
  }
}
