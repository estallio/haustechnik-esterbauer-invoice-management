// The Datanorm mailbox (IMAP): settings (admins only, password encrypted), connection test and the check that reads new
// mails, imports Datanorm attachments and starts a supplier's fetch on a notice (rules: `datanormMail.ts`). The mailbox
// is opened read-only – nothing is moved, flagged or deleted; which mails were handled is kept in `mailbox_messages`.
import { randomId } from '@hte/shared'
import { desc, eq, ne } from 'drizzle-orm'
import { ImapFlow } from 'imapflow'
import type { ImapFlowOptions } from 'imapflow'
import { datanormMailbox, mailboxMessages, suppliers } from '../db/schema/index.ts'
import { recheckUnknownSenders, startCatalogImport } from './catalog.ts'
import { LoginTestInputSchema, MailboxSettingsInputSchema } from './catalogSchemas.ts'
import type { LoginTestInput, LoginTestResult, MailboxMessage, MailboxSettings, MailboxSettingsInput } from './catalogSchemas.ts'
import { SYSTEM_ACTOR, nowOf } from './context.ts'
import type { ServiceContext } from './context.ts'
import { decide, parseMail } from './datanormMail.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { requireAdmin } from './permissions.ts'
import { startSupplierFetch } from './supplierFetch.ts'
import { storable } from './text.ts'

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

/** Longest wait for the server's goodbye. */
const LOGOUT_TIMEOUT_MS = 5_000

/** The parts of `ImapFlow` used here (tests pass a stand-in). */
type ImapClient = Pick<ImapFlow, 'connect' | 'mailboxOpen' | 'search' | 'fetch' | 'fetchOne' | 'logout' | 'close' | 'on'>

/** Real IMAP connection, folder opened read-only (EXAMINE). */
export const imapConnector =
  (create: (options: ImapFlowOptions) => ImapClient): MailboxConnector =>
  async (login) => {
    const client = create({
      host: login.host,
      port: login.port,
      secure: login.secure,
      // Without TLS from the start STARTTLS is required: the password never goes over an open connection.
      ...(login.secure ? {} : { doSTARTTLS: true }),
      auth: { user: login.username, pass: login.password },
      logger: false,
      connectionTimeout: 20_000,
      greetingTimeout: 20_000,
    })
    // A lost connection is an 'error' event; without a listener it would end the whole process. Every step below races
    // against it, so a check never waits for an answer that cannot come any more.
    const lost = new Promise<never>((_, reject) => {
      client.on('error', (error: Error) => reject(error))
      client.on('close', () => reject(new Error('Verbindung zum Postfach unterbrochen.')))
    })
    lost.catch(() => {})
    const step = <R>(answer: Promise<R>): Promise<R> => Promise.race([answer, lost])
    try {
      await step(client.connect())
      const box = await step(client.mailboxOpen(login.folder, { readOnly: true }))
      return {
        count: box.exists,
        async *messages(since, skip) {
          const uids = await step(client.search({ since }, { uid: true }))
          if (!uids) throw new Error('Das Postfach lässt sich nicht durchsuchen.')
          if (!uids.length) return
          const wanted: number[] = []
          const list = client.fetch(uids, { uid: true, envelope: true }, { uid: true })[Symbol.asyncIterator]()
          for (let next = await step(list.next()); !next.done; next = await step(list.next())) {
            const msg = next.value
            const id = msg.envelope?.messageId || `uid:${box.uidValidity}:${msg.uid}`
            if (!skip(id)) wanted.push(msg.uid)
          }
          for (const uid of wanted) {
            const msg = await step(client.fetchOne(String(uid), { uid: true, envelope: true, source: true }, { uid: true }))
            if (msg && msg.source) yield { messageId: msg.envelope?.messageId || `uid:${box.uidValidity}:${uid}`, raw: msg.source }
          }
        },
        async close() {
          const timeout = new Promise((resolve) => setTimeout(resolve, LOGOUT_TIMEOUT_MS).unref())
          await Promise.race([client.logout(), lost, timeout]).catch(() => {})
          client.close()
        },
      }
    } catch (error) {
      client.close()
      throw error
    }
  }

export const connectImap: MailboxConnector = imapConnector((options) => new ImapFlow(options))

type Row = typeof datanormMailbox.$inferSelect

const toSettings = (row: Row): MailboxSettings => ({
  host: row.host,
  port: row.port,
  secure: row.secure,
  username: row.username,
  folder: row.folder,
  forwarders: row.forwarders,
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

/** The stored password only goes to the server and user it was entered for. */
const PASSWORD_AGAIN = 'Server, Port oder Benutzer geändert – bitte das Passwort neu eingeben.'
const loginDiffers = (stored: Pick<MailboxLogin, 'host' | 'port' | 'username'>, login: Pick<MailboxLogin, 'host' | 'port' | 'username'>) =>
  stored.host !== login.host || stored.port !== login.port || stored.username !== login.username

export async function setMailboxSettings(ctx: ServiceContext, input: MailboxSettingsInput): Promise<MailboxSettings> {
  requireAdmin(ctx, 'Datanorm-Postfach einstellen')
  const data = parseOrThrow(MailboxSettingsInputSchema, input, 'Postfach')
  const existing = await row(ctx)
  if (!existing && data.password === undefined) throw new ServiceError('validation_error', 'Das Passwort fehlt.')
  const port = data.port ?? (data.secure === false ? 143 : 993)
  if (existing && data.password === undefined && loginDiffers(existing, { ...data, port })) {
    throw new ServiceError('validation_error', PASSWORD_AGAIN)
  }
  const values = {
    host: data.host,
    port,
    secure: data.secure ?? true,
    username: data.username,
    folder: data.folder || 'INBOX',
    forwarders: data.forwarders ?? existing?.forwarders ?? '',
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
  if (values.forwarders !== (existing?.forwarders ?? '')) await recheckUnknownSenders(ctx)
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
  if (stored && !input.password && loginDiffers(stored, login)) return { result: 'failed', message: PASSWORD_AGAIN }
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
  const e = error as { authenticationFailed?: boolean; code?: string; responseText?: string; message?: string; tlsFailed?: boolean }
  if (e?.authenticationFailed) return 'Anmeldung abgelehnt – Benutzer oder Passwort stimmt nicht.'
  if (e?.code === 'ENOTFOUND') return 'Server nicht gefunden – Adresse prüfen.'
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ETIMEDOUT') return 'Server nicht erreichbar – Adresse und Port prüfen.'
  if (e?.code === 'NoConnection' || e?.code === 'ECONNRESET' || e?.code === 'EPIPE') return 'Verbindung zum Postfach unterbrochen.'
  if (e?.tlsFailed) return `Keine verschlüsselte Verbindung möglich (TLS bzw. STARTTLS): ${e.message ?? ''}`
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
      .set({ lastCheckAt: nowOf(ctx), lastCheckStatus: status, lastCheckMessage: storable(message).slice(0, 500) })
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
  const counts = { imported: 0, fetches: 0, ignored: 0, unrecognized: 0, failed: 0, postponed: 0 }
  try {
    const all = await ctx.db
      .select({ id: suppliers.id, name: suppliers.name, mailSenders: suppliers.mailSenders, source: suppliers.source })
      .from(suppliers)
      .where(ne(suppliers.mailSenders, ''))
    const { forwarders } = (await row(ctx))!
    const done = new Set((await ctx.db.select({ id: mailboxMessages.messageId }).from(mailboxMessages)).map((r) => r.id))
    const since = new Date(nowOf(ctx).getTime() - LOOKBACK_DAYS * 86_400_000)
    let handled = 0
    for await (const { messageId: rawId, raw } of client.messages(since, (id) => done.has(storable(id)))) {
      if (handled++ >= MAX_PER_CHECK) break
      const messageId = storable(rawId)
      // One bad mail must not keep the others from being read.
      const result = await handleMail(ctx, messageId, raw, all, forwarders, options.fetch).catch((error: unknown) =>
        recordFailure(ctx, messageId, error),
      )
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
    counts.postponed && `${counts.postponed} zurückgestellt (es läuft gerade ein Import oder Abruf)`,
  ].filter(Boolean)
  return finish(counts.failed ? 'failed' : 'done', parts.length ? `Neue Mails: ${parts.join(', ')}` : 'keine neuen Mails')
}

type MailResult = 'imported' | 'fetches' | 'ignored' | 'unrecognized' | 'failed' | 'postponed'

/** Remembers a mail that could not be handled at all, so it is not tried again every hour. */
async function recordFailure(ctx: ServiceContext, messageId: string, error: unknown): Promise<MailResult> {
  // The cause, not drizzle's „Failed query: …“ with all values
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error
  const reason = storable(cause instanceof Error ? cause.message : String(cause)).slice(0, 300)
  console.error(`[mailbox] Mail nicht verarbeitet: ${reason}`)
  await ctx.db
    .insert(mailboxMessages)
    .values({ id: randomId(), messageId, action: 'failed', note: `Mail nicht verarbeitet: ${reason}`, processedAt: nowOf(ctx) })
    .onConflictDoNothing()
    .catch((failure: unknown) => console.error('[mailbox] Mail nicht vermerkt', failure))
  return 'failed'
}

/** Another import or fetch of this supplier is running – not a fault of the mail. */
const isBusy = (error: unknown) => error instanceof ServiceError && error.code === 'conflict'

async function handleMail(
  ctx: ServiceContext,
  messageId: string,
  raw: Uint8Array,
  all: Parameters<typeof decide>[1],
  forwarders: string,
  fetcher: typeof fetch | undefined,
): Promise<MailResult> {
  const mail = await parseMail(raw)
  const decision = decide(mail, all, forwarders)
  const base = {
    id: randomId(),
    messageId,
    sender: storable(decision.sender),
    subject: storable(mail.subject.slice(0, 300)),
    receivedAt: mail.date,
    supplierId: decision.supplier?.id ?? null,
    processedAt: nowOf(ctx),
  }
  if (decision.kind === 'unrecognized') {
    await ctx.db
      .insert(mailboxMessages)
      .values({ ...base, action: 'unrecognized', note: storable(decision.reason), senderUnknown: decision.senderUnknown ?? false })
      .onConflictDoNothing()
    console.warn(`[mailbox] Mail von ${decision.supplier.name} nicht erkannt: ${decision.reason}`)
    return 'unrecognized'
  }
  if (decision.kind === 'ignored') {
    await ctx.db
      .insert(mailboxMessages)
      .values({ ...base, action: 'ignored', note: storable(decision.reason), senderUnknown: decision.supplier === null })
      .onConflictDoNothing()
    return 'ignored'
  }
  if (decision.kind === 'rejected') {
    await ctx.db
      .insert(mailboxMessages)
      .values({ ...base, action: 'failed', note: storable(decision.reason) })
      .onConflictDoNothing()
    console.warn(`[mailbox] ${storable(decision.reason)}`)
    return 'failed'
  }
  if (decision.kind === 'fetch') {
    const run = await startSupplierFetch(
      ctx,
      decision.supplier.id,
      { trigger: 'mail', ...(fetcher ? { fetch: fetcher } : {}) },
      { wait: true },
    ).catch((error: Error) => error)
    if (isBusy(run)) return 'postponed'
    const failed = run instanceof Error || run.status === 'failed'
    const note = storable([run instanceof Error ? run.message : `Abruf: ${run.message}`, decision.note].filter(Boolean).join(' · '))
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
    // Not recorded: the next check reads this mail again (files already read are simply read once more).
    if (isBusy(imported)) return 'postponed'
    const name = storable(file.filename)
    if (imported instanceof Error) files.push({ name, importId: null, status: storable(imported.message) })
    else
      files.push({
        name,
        importId: imported.id,
        status: imported.status === 'done' ? 'eingelesen' : (imported.errors[0] ?? 'fehlgeschlagen'),
      })
  }
  const ok = files.every((f) => f.status === 'eingelesen')
  await ctx.db
    .insert(mailboxMessages)
    .values({
      ...base,
      action: ok ? 'imported' : 'failed',
      note: [ok ? '' : 'Nicht alle Anhänge eingelesen', decision.note].filter(Boolean).join(' · '),
      files,
    })
    .onConflictDoNothing()
  return ok ? 'imported' : 'failed'
}

/** For the schedule: is the mailbox switched on and the last check older than `everyMs`? */
export async function mailboxDue(ctx: ServiceContext, everyMs: number): Promise<boolean> {
  const r = await row(ctx)
  if (!r?.enabled) return false
  return !r.lastCheckAt || nowOf(ctx).getTime() - r.lastCheckAt.getTime() >= everyMs
}
