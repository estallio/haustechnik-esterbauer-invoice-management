// The Datanorm mailbox (IMAP): settings (admins only, password encrypted), connection test and the check that reads new
// mails, imports Datanorm attachments and starts a supplier's fetch on a notice (rules: `datanormMail.ts`). The mailbox
// is opened read-only – nothing is moved, flagged or deleted; which mails were handled is kept in `mailbox_messages`.
import { randomId } from '@hte/shared'
import { desc, eq, ne } from 'drizzle-orm'
import { ImapFlow } from 'imapflow'
import { datanormMailbox, mailboxMessages, suppliers } from '../db/schema/index.ts'
import { startCatalogImport } from './catalog.ts'
import { LoginTestInputSchema, MailboxSettingsInputSchema } from './catalogSchemas.ts'
import type { LoginTestInput, LoginTestResult, MailboxMessage, MailboxSettings, MailboxSettingsInput } from './catalogSchemas.ts'
import { SYSTEM_ACTOR, nowOf } from './context.ts'
import type { ServiceContext } from './context.ts'
import { decide, parseMail } from './datanormMail.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { requireAdmin } from './permissions.ts'
import { startSupplierFetch } from './supplierFetch.ts'

const ID = 'default'
/** How far back a check looks (mails older than that are left alone). */
const LOOKBACK_DAYS = 30
/** New mails handled per check at most (the rest follows next time). */
const MAX_PER_CHECK = 50

export interface MailboxLogin {
  host: string
  port: number
  secure: boolean
  username: string
  password: string
  folder: string
}

export interface MailboxClient {
  /** Messages in the folder. */
  readonly count: number
  /** Mails received since `since` whose id `skip` does not reject, oldest first, with their raw source. */
  messages(since: Date, skip: (messageId: string) => boolean): AsyncIterable<{ messageId: string; raw: Uint8Array }>
  close(): Promise<void>
}

export type MailboxConnector = (login: MailboxLogin) => Promise<MailboxClient>

/** Real IMAP connection, folder opened read-only (EXAMINE). */
export const connectImap: MailboxConnector = async (login) => {
  const client = new ImapFlow({
    host: login.host,
    port: login.port,
    secure: login.secure,
    auth: { user: login.username, pass: login.password },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
  })
  await client.connect()
  const box = await client.mailboxOpen(login.folder, { readOnly: true })
  return {
    count: box.exists,
    async *messages(since, skip) {
      const uids = await client.search({ since }, { uid: true })
      if (!uids || !uids.length) return
      const wanted: number[] = []
      for await (const msg of client.fetch(uids, { uid: true, envelope: true }, { uid: true })) {
        const id = msg.envelope?.messageId || `uid:${box.uidValidity}:${msg.uid}`
        if (!skip(id)) wanted.push(msg.uid)
      }
      for (const uid of wanted) {
        const msg = await client.fetchOne(String(uid), { uid: true, envelope: true, source: true }, { uid: true })
        if (msg && msg.source) yield { messageId: msg.envelope?.messageId || `uid:${box.uidValidity}:${uid}`, raw: msg.source }
      }
    },
    async close() {
      await client.logout().catch(() => client.close())
    },
  }
}

type Row = typeof datanormMailbox.$inferSelect

const toSettings = (row: Row): MailboxSettings => ({
  host: row.host,
  port: row.port,
  secure: row.secure,
  username: row.username,
  folder: row.folder,
  enabled: row.enabled,
  hasPassword: row.passwordEncrypted !== '',
  lastCheckAt: row.lastCheckAt?.toISOString() ?? null,
  lastCheckStatus: row.lastCheckStatus ?? null,
  lastCheckMessage: row.lastCheckMessage,
  updatedAt: row.updatedAt.toISOString(),
})

function secretsOf(ctx: ServiceContext) {
  if (!ctx.secrets) throw new ServiceError('conflict', 'Zugangsdaten können auf diesem Server nicht gespeichert werden (kein Schlüssel).')
  return ctx.secrets
}

async function row(ctx: ServiceContext): Promise<Row | undefined> {
  const [r] = await ctx.db.select().from(datanormMailbox).where(eq(datanormMailbox.id, ID))
  return r
}

export async function getMailboxSettings(ctx: ServiceContext): Promise<MailboxSettings | null> {
  requireAdmin(ctx, 'Datanorm-Postfach ansehen')
  const r = await row(ctx)
  return r ? toSettings(r) : null
}

export async function setMailboxSettings(ctx: ServiceContext, input: MailboxSettingsInput): Promise<MailboxSettings> {
  requireAdmin(ctx, 'Datanorm-Postfach einstellen')
  const data = parseOrThrow(MailboxSettingsInputSchema, input, 'Postfach')
  const existing = await row(ctx)
  if (!existing && data.password === undefined) throw new ServiceError('validation_error', 'Das Passwort fehlt.')
  const values = {
    host: data.host,
    port: data.port ?? (data.secure === false ? 143 : 993),
    secure: data.secure ?? true,
    username: data.username,
    folder: data.folder || 'INBOX',
    enabled: data.enabled ?? existing?.enabled ?? false,
    passwordEncrypted: data.password !== undefined ? secretsOf(ctx).encrypt(data.password) : existing!.passwordEncrypted,
    updatedBy: ctx.userId,
    updatedAt: nowOf(ctx),
  }
  const [saved] = await ctx.db
    .insert(datanormMailbox)
    .values({ id: ID, ...values })
    .onConflictDoUpdate({ target: datanormMailbox.id, set: values })
    .returning()
  return toSettings(saved!)
}

export async function deleteMailboxSettings(ctx: ServiceContext): Promise<{ deleted: boolean }> {
  requireAdmin(ctx, 'Datanorm-Postfach entfernen')
  const rows = await ctx.db.delete(datanormMailbox).where(eq(datanormMailbox.id, ID)).returning()
  return { deleted: rows.length > 0 }
}

async function storedLogin(ctx: ServiceContext): Promise<MailboxLogin | null> {
  const r = await row(ctx)
  if (!r) return null
  let password: string
  try {
    password = secretsOf(ctx).decrypt(r.passwordEncrypted)
  } catch {
    throw new ServiceError(
      'conflict',
      'Das gespeicherte Postfach-Passwort lässt sich nicht entschlüsseln (Schlüssel geändert?) – bitte neu eingeben.',
    )
  }
  return { host: r.host, port: r.port, secure: r.secure, username: r.username, password, folder: r.folder }
}

/** Connects with the form's values (or, where left out, the stored ones) and opens the folder; saves nothing. */
export async function testMailbox(
  ctx: ServiceContext,
  input: LoginTestInput & { host?: string; port?: number; secure?: boolean; folder?: string },
  connect: MailboxConnector = connectImap,
): Promise<LoginTestResult> {
  requireAdmin(ctx, 'Datanorm-Postfach testen')
  parseOrThrow(LoginTestInputSchema, { username: input.username, password: input.password }, 'Postfach')
  const stored = await storedLogin(ctx).catch(() => null)
  const secure = input.secure ?? stored?.secure ?? true
  const login: MailboxLogin = {
    host: input.host || stored?.host || '',
    port: input.port ?? stored?.port ?? (secure ? 993 : 143),
    secure,
    username: input.username || stored?.username || '',
    password: input.password || stored?.password || '',
    folder: input.folder || stored?.folder || 'INBOX',
  }
  if (!login.host || !login.username || !login.password) return { result: 'failed', message: 'Server, Benutzer oder Passwort fehlt.' }
  try {
    const client = await connect(login)
    const count = client.count
    await client.close()
    return { result: 'ok', message: `Verbunden – Ordner „${login.folder}“ mit ${count} Nachricht${count === 1 ? '' : 'en'}.` }
  } catch (error) {
    return { result: 'failed', message: mailError(error) }
  }
}

/** Understandable reason without echoing what was sent. */
function mailError(error: unknown): string {
  const e = error as { authenticationFailed?: boolean; code?: string; responseText?: string; message?: string }
  if (e?.authenticationFailed) return 'Anmeldung abgelehnt – Benutzer oder Passwort stimmt nicht.'
  if (e?.code === 'ENOTFOUND') return 'Server nicht gefunden – Adresse prüfen.'
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT') return 'Server nicht erreichbar – Adresse und Port prüfen.'
  if (e?.responseText) return `Server: ${e.responseText}`
  return e?.message || 'Verbindung fehlgeschlagen.'
}

export async function listMailboxMessages(ctx: ServiceContext, limit = 30): Promise<{ items: MailboxMessage[] }> {
  requireAdmin(ctx, 'Datanorm-Postfach ansehen')
  const rows = await ctx.db
    .select({ m: mailboxMessages, supplierName: suppliers.name })
    .from(mailboxMessages)
    .leftJoin(suppliers, eq(suppliers.id, mailboxMessages.supplierId))
    .orderBy(desc(mailboxMessages.processedAt), desc(mailboxMessages.receivedAt))
    .limit(limit)
  return {
    items: rows.map(({ m, supplierName }) => ({
      id: m.id,
      sender: m.sender,
      subject: m.subject,
      receivedAt: m.receivedAt?.toISOString() ?? null,
      supplierId: m.supplierId,
      supplierName: supplierName ?? null,
      action: m.action,
      note: m.note,
      files: m.files,
      processedAt: m.processedAt.toISOString(),
    })),
  }
}

let checking: Promise<MailboxSettings> | null = null

/**
 * Reads new mails and acts on them. Runs one at a time; a second call while one runs waits for it. Answers with the
 * mailbox state (last check, message).
 */
export async function checkMailbox(
  ctx: ServiceContext,
  options: { trigger: 'schedule' | 'manual'; connect?: MailboxConnector; fetch?: typeof fetch },
): Promise<MailboxSettings> {
  if (options.trigger === 'manual') requireAdmin(ctx, 'Datanorm-Postfach prüfen')
  if (checking) return checking
  checking = runCheck({ ...ctx, actor: SYSTEM_ACTOR }, options).finally(() => {
    checking = null
  })
  return checking
}

async function runCheck(ctx: ServiceContext, options: { connect?: MailboxConnector; fetch?: typeof fetch }): Promise<MailboxSettings> {
  const finish = async (status: 'done' | 'failed', message: string) => {
    const [r] = await ctx.db
      .update(datanormMailbox)
      .set({ lastCheckAt: nowOf(ctx), lastCheckStatus: status, lastCheckMessage: message })
      .where(eq(datanormMailbox.id, ID))
      .returning()
    return toSettings(r!)
  }
  const login = await storedLogin(ctx).catch((error: Error) => error)
  if (login === null) throw new ServiceError('validation_error', 'Kein Datanorm-Postfach eingestellt.')
  if (login instanceof Error) return finish('failed', login.message)

  let client: MailboxClient
  try {
    client = await (options.connect ?? connectImap)(login)
  } catch (error) {
    return finish('failed', mailError(error))
  }
  const counts = { imported: 0, fetches: 0, ignored: 0, unrecognized: 0, failed: 0 }
  try {
    const all = await ctx.db
      .select({ id: suppliers.id, name: suppliers.name, mailSenders: suppliers.mailSenders, source: suppliers.source })
      .from(suppliers)
      .where(ne(suppliers.mailSenders, ''))
    const done = new Set((await ctx.db.select({ id: mailboxMessages.messageId }).from(mailboxMessages)).map((r) => r.id))
    const since = new Date(nowOf(ctx).getTime() - LOOKBACK_DAYS * 86_400_000)
    let handled = 0
    for await (const { messageId, raw } of client.messages(since, (id) => done.has(id))) {
      if (handled++ >= MAX_PER_CHECK) break
      const result = await handleMail(ctx, messageId, raw, all, options.fetch)
      counts[result]++
      done.add(messageId)
    }
  } catch (error) {
    await client.close()
    return finish('failed', mailError(error))
  }
  await client.close()
  const parts = [
    counts.imported && `${counts.imported} mit Dateien eingelesen`,
    counts.fetches && `${counts.fetches} Abruf${counts.fetches === 1 ? '' : 'e'} ausgelöst`,
    counts.ignored && `${counts.ignored} übergangen`,
    counts.unrecognized && `${counts.unrecognized} nicht erkannt`,
    counts.failed && `${counts.failed} fehlgeschlagen`,
  ].filter(Boolean)
  return finish(counts.failed ? 'failed' : 'done', parts.length ? `Neue Mails: ${parts.join(', ')}` : 'keine neuen Mails')
}

async function handleMail(
  ctx: ServiceContext,
  messageId: string,
  raw: Uint8Array,
  all: Parameters<typeof decide>[1],
  fetcher: typeof fetch | undefined,
): Promise<'imported' | 'fetches' | 'ignored' | 'unrecognized' | 'failed'> {
  const mail = await parseMail(raw)
  const decision = decide(mail, all)
  const base = {
    id: randomId(),
    messageId,
    sender: decision.sender,
    subject: mail.subject.slice(0, 300),
    receivedAt: mail.date,
    supplierId: decision.supplier?.id ?? null,
    processedAt: nowOf(ctx),
  }
  if (decision.kind === 'unrecognized') {
    await ctx.db
      .insert(mailboxMessages)
      .values({ ...base, action: 'unrecognized', note: decision.reason })
      .onConflictDoNothing()
    console.warn(`[mailbox] Mail von ${decision.supplier.name} nicht erkannt: ${decision.reason}`)
    return 'unrecognized'
  }
  if (decision.kind === 'ignored') {
    await ctx.db
      .insert(mailboxMessages)
      .values({ ...base, action: 'ignored', note: decision.reason })
      .onConflictDoNothing()
    return 'ignored'
  }
  if (decision.kind === 'fetch') {
    const run = await startSupplierFetch(
      ctx,
      decision.supplier.id,
      { trigger: 'mail', ...(fetcher ? { fetch: fetcher } : {}) },
      { wait: true },
    ).catch((error: Error) => error)
    const failed = run instanceof Error || run.status === 'failed'
    const note = run instanceof Error ? run.message : `Abruf: ${run.message}`
    await ctx.db
      .insert(mailboxMessages)
      .values({ ...base, action: failed ? 'failed' : 'fetch', note })
      .onConflictDoNothing()
    return failed ? 'failed' : 'fetches'
  }
  const files: { name: string; importId: string | null; status: string }[] = []
  for (const file of decision.files) {
    const imported = await startCatalogImport(
      ctx,
      { supplierId: decision.supplier.id, fileName: file.filename, data: file.content },
      { wait: true },
    ).catch((error: Error) => error)
    if (imported instanceof Error) files.push({ name: file.filename, importId: null, status: imported.message })
    else
      files.push({
        name: file.filename,
        importId: imported.id,
        status: imported.status === 'done' ? 'eingelesen' : (imported.errors[0] ?? 'fehlgeschlagen'),
      })
  }
  const ok = files.every((f) => f.status === 'eingelesen')
  await ctx.db
    .insert(mailboxMessages)
    .values({ ...base, action: ok ? 'imported' : 'failed', note: ok ? '' : 'Nicht alle Anhänge eingelesen', files })
    .onConflictDoNothing()
  return ok ? 'imported' : 'failed'
}

/** For the schedule: is the mailbox switched on and the last check older than `everyMs`? */
export async function mailboxDue(ctx: ServiceContext, everyMs: number): Promise<boolean> {
  const r = await row(ctx)
  if (!r?.enabled) return false
  return !r.lastCheckAt || nowOf(ctx).getTime() - r.lastCheckAt.getTime() >= everyMs
}
