// Offers and invoices by e-mail: the frozen PDF of the latest issue goes to the customer from the app's mail account,
// answers go to the office. Only people send (never agents). Every attempt is logged in `document_mails`.
import { formatDate, formatMoney, randomId } from '@hte/shared'
import { and, desc, eq, gt, inArray } from 'drizzle-orm'
import { z } from 'zod'
import { auditLog, customers, documentMails, user } from '../db/schema/index.ts'
import type { ServiceContext } from './context.ts'
import { nowOf } from './context.ts'
import { assertVersion, findRow } from './documents.ts'
import { ServiceError, parseOrThrow } from './errors.ts'
import { fileDownloadPath, latestIssuedPdf, readFileContent } from './files.ts'
import { mailAccountRow, sendMail } from './mail.ts'
import { DocumentMailInputSchema } from './mailSchemas.ts'
import type { DocumentMail, DocumentMailDraft, DocumentMailInput } from './mailSchemas.ts'
import { forbidAgent } from './permissions.ts'
import { getCompanySettings } from './settings.ts'
import { storable } from './text.ts'

/** A mail still „sending“ after this long was cut off (server restart); until then a second one is refused. */
const SENDING_MS = 2 * 60_000

type DocumentRow = Awaited<ReturnType<typeof findRow>>

/** Whether the frozen PDF still shows what the document says. */
async function pdfState(ctx: ServiceContext, doc: DocumentRow) {
  const pdf = await latestIssuedPdf(ctx.db, doc.id)
  if (!pdf || doc.issuedAt === null) return { state: 'not_issued' as const, pdf: null }
  const [last] = await ctx.db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(eq(auditLog.documentId, doc.id), inArray(auditLog.action, ['issue', 'edit', 'renumber'])))
    .orderBy(desc(auditLog.id))
    .limit(1)
  return { state: last && last.action !== 'issue' ? ('outdated' as const) : ('ready' as const), pdf }
}

/** Suggestion for the mail: recipient from the customer, subject and text from the document. Sends nothing. */
export async function documentMailDraft(ctx: ServiceContext, id: string): Promise<DocumentMailDraft> {
  forbidAgent(ctx, 'Belege per E-Mail senden')
  const doc = await findRow(ctx.db, id)
  const [{ state, pdf }, account, company, [customer]] = await Promise.all([
    pdfState(ctx, doc),
    mailAccountRow(ctx),
    getCompanySettings(ctx),
    doc.customerId ? ctx.db.select({ email: customers.email }).from(customers).where(eq(customers.id, doc.customerId)) : Promise.resolve([]),
  ])
  const email = customer?.email?.trim() ?? ''
  const offer = doc.type === 'OFFER'
  const name = `${offer ? 'Angebot' : 'Rechnung'}${doc.number ? ` ${doc.number}` : ''}`
  const subject = doc.subject.trim() || doc.headline.trim()
  return {
    configured: account !== null,
    state,
    recipients: z.email().safeParse(email).success ? [email] : [],
    subject: [name, subject].filter(Boolean).join(' – '),
    text: [
      'Sehr geehrte Damen und Herren,',
      '',
      offer
        ? `anbei erhalten Sie unser ${name} vom ${formatDate(doc.date)}${subject ? ` (${subject})` : ''}.`
        : `anbei erhalten Sie unsere ${name} vom ${formatDate(doc.date)} über ${formatMoney(doc.grossCents)}${subject ? ` (${subject})` : ''}.`,
      '',
      'Bei Fragen melden Sie sich bitte einfach bei uns.',
      '',
      'Mit freundlichen Grüßen',
      ...(company ? [company.name.trim(), company.tel.trim() && `Tel. ${company.tel.trim()}`].filter(Boolean) : []),
    ].join('\n'),
    office: account ? account.replyTo || account.fromAddress : '',
    filename: pdf?.filename ?? null,
    version: doc.version,
  }
}

export async function listDocumentMails(ctx: ServiceContext, id: string): Promise<{ items: DocumentMail[] }> {
  await findRow(ctx.db, id)
  const rows = await ctx.db
    .select({ mail: documentMails, sentBy: user.name })
    .from(documentMails)
    .leftJoin(user, eq(user.id, documentMails.sentBy))
    .where(eq(documentMails.documentId, id))
    .orderBy(desc(documentMails.sentAt), desc(documentMails.id))
  return { items: rows.map(({ mail, sentBy }) => toMail(mail, sentBy)) }
}

const toMail = (m: typeof documentMails.$inferSelect, sentBy: string | null): DocumentMail => ({
  id: m.id,
  recipients: m.recipients,
  subject: m.subject,
  status: m.status,
  note: m.note,
  sentAt: m.sentAt.toISOString(),
  sentBy,
  filePath: fileDownloadPath(m.fileId),
})

export async function sendDocumentMail(ctx: ServiceContext, id: string, input: DocumentMailInput): Promise<DocumentMail> {
  forbidAgent(ctx, 'Belege per E-Mail senden')
  const data = parseOrThrow(DocumentMailInputSchema, input, 'E-Mail')
  const account = await mailAccountRow(ctx)
  if (!account) throw new ServiceError('conflict', 'Es ist noch kein E-Mail-Konto eingerichtet (Einstellungen → E-Mail).')
  const recipients = [...new Set(data.recipients.map((r) => r.trim()))]
  const now = nowOf(ctx)

  // Logged before sending, under the document's lock: a double click sends once.
  const { entry, pdf } = await ctx.db.transaction(async (tx) => {
    const doc = await findRow(tx, id, { forUpdate: true })
    assertVersion(doc, data.version)
    const { state, pdf } = await pdfState({ ...ctx, db: tx as ServiceContext['db'] }, doc)
    if (state === 'not_issued' || !pdf) throw new ServiceError('conflict', 'Der Beleg ist noch nicht ausgestellt – gesendet wird nur das fixierte PDF.')
    if (state === 'outdated') throw new ServiceError('conflict', 'Der Beleg wurde nach dem Ausstellen geändert – bitte zuerst erneut ausstellen.')
    const [running] = await tx
      .select({ id: documentMails.id })
      .from(documentMails)
      .where(and(eq(documentMails.documentId, id), eq(documentMails.status, 'sending'), gt(documentMails.sentAt, new Date(now.getTime() - SENDING_MS))))
      .limit(1)
    if (running) throw new ServiceError('conflict', 'Dieser Beleg wird gerade gesendet.')
    const [entry] = await tx
      .insert(documentMails)
      .values({ id: randomId(), documentId: id, fileId: pdf.id, recipients, subject: storable(data.subject), status: 'sending', sentAt: now, sentBy: ctx.userId })
      .returning()
    return { entry: entry!, pdf }
  })

  const finish = async (status: 'sent' | 'failed', note: string) => {
    await ctx.db.update(documentMails).set({ status, note: storable(note).slice(0, 500) }).where(eq(documentMails.id, entry.id))
  }
  try {
    const { content } = await readFileContent(ctx, pdf.id)
    const office = account.replyTo || account.fromAddress
    const { refused } = await sendMail(ctx, {
      to: recipients,
      ...(data.copyToOffice ? { bcc: [office] } : {}),
      replyTo: office,
      subject: data.subject,
      text: data.text,
      attachments: [{ filename: pdf.filename, content, contentType: 'application/pdf' }],
    })
    await finish('sent', refused.length ? `Nicht angenommen: ${refused.join(', ')}` : '')
  } catch (error) {
    await finish('failed', error instanceof Error ? error.message : String(error))
    throw error
  }
  return (await listDocumentMails(ctx, id)).items.find((m) => m.id === entry.id)!
}
