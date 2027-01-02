// The Datanorm mails in the app's mail account (`mail.ts`): settings (admins only) and the check that reads new mails,
// imports Datanorm attachments and starts a supplier's fetch on a notice (rules: `datanormMail.ts`). The mailbox is
// opened read-only – nothing is moved, flagged or deleted; which mails were handled is kept in `mailbox_messages`.
import { randomId } from '@hte/shared'
import { desc, eq, ne } from 'drizzle-orm'
import { datanormMailbox, mailboxMessages, suppliers } from '../db/schema/index.ts'
import { recheckUnknownSenders, startCatalogImport } from './catalog.ts'
import { MailboxSettingsInputSchema } from './catalogSchemas.ts'
import type { MailboxMessage, MailboxSettings, MailboxSettingsInput } from './catalogSchemas.ts'
import { SYSTEM_ACTOR, nowOf } from './context.ts'
import type { ServiceContext } from './context.ts'
import { decide, parseMail } from './datanormMail.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { connectImap, mailAccountRow, mailError, storedMailLogin } from './mail.ts'
import type { MailboxClient, MailboxConnector } from './mail.ts'
import { requireAdmin } from './permissions.ts'
import { startSupplierFetch } from './supplierFetch.ts'
import { storable } from './text.ts'

const ID = 'default'
/** How far back a check looks (mails older than that are left alone). */
const LOOKBACK_DAYS = 30
/** New mails handled per check at most (the rest follows next time). */
const MAX_PER_CHECK = 50

type Row = typeof datanormMailbox.$inferSelect

const DEFAULTS = { folder: 'INBOX', forwarders: '', enabled: false } as const

const toSettings = (r: Row | undefined, account: string | null): MailboxSettings => ({
  account,
  folder: r?.folder ?? DEFAULTS.folder,
  forwarders: r?.forwarders ?? DEFAULTS.forwarders,
  enabled: r?.enabled ?? DEFAULTS.enabled,
  lastCheckAt: r?.lastCheckAt?.toISOString() ?? null,
  lastCheckStatus: r?.lastCheckStatus ?? null,
  lastCheckMessage: r?.lastCheckMessage ?? '',
})

async function row(ctx: ServiceContext): Promise<Row | undefined> {
  const [r] = await ctx.db.select().from(datanormMailbox).where(eq(datanormMailbox.id, ID))
  return r
}

const accountAddress = async (ctx: ServiceContext) => (await mailAccountRow(ctx))?.fromAddress ?? null

export async function getMailboxSettings(ctx: ServiceContext): Promise<MailboxSettings> {
  requireAdmin(ctx, 'Datanorm-Postfach ansehen')
  return toSettings(await row(ctx), await accountAddress(ctx))
}

export async function setMailboxSettings(ctx: ServiceContext, input: MailboxSettingsInput): Promise<MailboxSettings> {
  requireAdmin(ctx, 'Datanorm-Postfach einstellen')
  const data = parseOrThrow(MailboxSettingsInputSchema, input, 'Postfach')
  const existing = await row(ctx)
  const values = {
    folder: data.folder ?? existing?.folder ?? DEFAULTS.folder,
    forwarders: data.forwarders ?? existing?.forwarders ?? DEFAULTS.forwarders,
    enabled: data.enabled ?? existing?.enabled ?? DEFAULTS.enabled,
    updatedBy: ctx.userId,
    updatedAt: nowOf(ctx),
  }
  const [saved] = await ctx.db
    .insert(datanormMailbox)
    .values({ id: ID, ...values })
    .onConflictDoUpdate({ target: datanormMailbox.id, set: values })
    .returning()
  if (values.forwarders !== (existing?.forwarders ?? '')) await recheckUnknownSenders(ctx)
  return toSettings(saved, await accountAddress(ctx))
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
    const values = { lastCheckAt: nowOf(ctx), lastCheckStatus: status, lastCheckMessage: storable(message).slice(0, 500) }
    const [r] = await ctx.db
      .insert(datanormMailbox)
      .values({ id: ID, ...values })
      .onConflictDoUpdate({ target: datanormMailbox.id, set: values })
      .returning()
    return toSettings(r, await accountAddress(ctx))
  }
  const login = await storedMailLogin(ctx).catch((error: Error) => error)
  if (login === null) throw new ServiceError('validation_error', 'Noch kein E-Mail-Konto eingerichtet (Einstellungen → E-Mail).')
  const { folder, forwarders } = (await row(ctx)) ?? DEFAULTS
  if (login instanceof Error) return finish('failed', login.message)

  let client: MailboxClient
  try {
    client = await (options.connect ?? ctx.mail?.imap ?? connectImap)({ ...login.imap, folder })
  } catch (error) {
    return finish('failed', mailError(error))
  }
  const counts = { imported: 0, fetches: 0, ignored: 0, unrecognized: 0, failed: 0, postponed: 0 }
  try {
    const all = await ctx.db
      .select({ id: suppliers.id, name: suppliers.name, mailSenders: suppliers.mailSenders, source: suppliers.source })
      .from(suppliers)
      .where(ne(suppliers.mailSenders, ''))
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
  if (!r?.enabled || !(await mailAccountRow(ctx))) return false
  return !r.lastCheckAt || nowOf(ctx).getTime() - r.lastCheckAt.getTime() >= everyMs
}
