// Rules of the Datanorm mailbox (docs/lieferanten.md „Postfach“): which supplier a mail is from, which attachments
// are Datanorm files, and what to do – import the attachments, start the supplier's fetch on a notice, or ignore it.
// Mails are often forwarded, so the supplier is searched among all senders: From, Resent-From, Reply-To, the
// forwarded message (attached or quoted „Von: …“).
import { simpleParser } from 'mailparser'
import type { AddressObject, ParsedMail } from 'mailparser'

export interface MailAttachment {
  filename: string
  content: Uint8Array
}

export interface IncomingMail {
  messageId: string
  date: Date | null
  subject: string
  /** Candidate sender addresses, lower case, the mail's own From first. */
  senders: string[]
  attachments: MailAttachment[]
}

export interface MailSupplier {
  id: string
  name: string
  mailSenders: string
  source: string | null
}

export type MailDecision =
  | { kind: 'import'; supplier: MailSupplier; sender: string; files: MailAttachment[] }
  | { kind: 'fetch'; supplier: MailSupplier; sender: string }
  | { kind: 'ignored'; supplier: MailSupplier | null; sender: string; reason: string }
  /** From a known supplier, but no rule fits – maybe the supplier changed the way; shown as a warning. */
  | { kind: 'unrecognized'; supplier: MailSupplier; sender: string; reason: string }

/** Datanorm files by name: Artikel/Änderungen (`.001`…, `DATANORM.*`), Preise (`DATPREIS.*`), Rabatte (`.rab`), ZIP. */
export function isDatanormFile(name: string): boolean {
  const n = name.toLowerCase()
  return /\.rab$/.test(n) || /^datpreis\./.test(n) || /^datanorm\./.test(n) || /\.zip$/.test(n) || /\.0\d\d$/.test(n) || /\.wrg$/.test(n)
}

/** Import order of the attachments of one mail: articles (full before changes), then prices, then discounts. */
function importRank(name: string): number {
  const n = name.toLowerCase()
  if (n.endsWith('.rab')) return 3
  if (n.startsWith('datpreis')) return 2
  if (n.endsWith('.wrg')) return 1
  return 0
}

/** Mentions of a new state in subject: then a supplier with a fetch source is asked for new files. */
const NOTICE = /datanorm|artikelstamm|preis(liste|daten|änderung|aenderung)|aktualisier|update|neue(r)? (stand|daten)/i

const ADDRESS = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g

function senderEntries(supplier: MailSupplier): string[] {
  return supplier.mailSenders
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean)
}

/** An entry is an address (`info@impex.at`) or a domain (`impex.at`, also matches subdomains). */
function matches(address: string, entry: string): boolean {
  if (entry.includes('@')) return address === entry
  const domain = address.slice(address.lastIndexOf('@') + 1)
  return domain === entry || domain.endsWith(`.${entry}`)
}

export function findSupplier(senders: string[], suppliers: MailSupplier[]): { supplier: MailSupplier; sender: string } | null {
  for (const sender of senders) {
    for (const supplier of suppliers) {
      if (senderEntries(supplier).some((entry) => matches(sender, entry))) return { supplier, sender }
    }
  }
  return null
}

export function decide(mail: IncomingMail, suppliers: MailSupplier[]): MailDecision {
  const found = findSupplier(mail.senders, suppliers)
  const files = mail.attachments.filter((a) => isDatanormFile(a.filename))
  if (!found) {
    return { kind: 'ignored', supplier: null, sender: mail.senders[0] ?? '', reason: 'Absender keinem Lieferanten zugeordnet' }
  }
  if (files.length) {
    const ordered = [...files].sort((a, b) => importRank(a.filename) - importRank(b.filename))
    return { kind: 'import', supplier: found.supplier, sender: found.sender, files: ordered }
  }
  const { supplier, sender } = found
  if (NOTICE.test(mail.subject)) {
    if (supplier.source) return { kind: 'fetch', supplier, sender }
    return {
      kind: 'ignored',
      supplier,
      sender,
      reason: 'Hinweis auf neue Daten – für diesen Lieferanten ist kein automatischer Abruf eingerichtet',
    }
  }
  const others = mail.attachments.map((a) => a.filename).filter((name) => !/\.(png|jpe?g|gif|ics|vcf|p7s|asc)$/i.test(name))
  return {
    kind: 'unrecognized',
    supplier,
    sender,
    reason: others.length
      ? `Anhang nicht als Datanorm erkannt (${others.slice(0, 3).join(', ')})`
      : 'Weder Datanorm-Anhang noch Hinweis auf neue Daten im Betreff',
  }
}

// ---------- Parsing ----------

function addresses(value: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value ? [value] : []
  return list.flatMap((a) => a.value.map((v) => v.address?.toLowerCase() ?? '')).filter(Boolean)
}

function headerAddresses(mail: ParsedMail, name: string): string[] {
  const value = mail.headers.get(name)
  if (!value) return []
  if (typeof value === 'string') return [...value.toLowerCase().matchAll(ADDRESS)].map((m) => m[0])
  if (typeof value === 'object' && 'value' in value) return addresses(value as AddressObject)
  return []
}

/** „Von: IMPEX <info@impex.at>“ / „From: …“ lines of a quoted forward. */
function quotedSenders(text: string | undefined): string[] {
  if (!text) return []
  const found: string[] = []
  for (const m of text.matchAll(/^[>\s]*(?:von|from)\s*:\s*(.+)$/gim)) {
    for (const a of m[1]!.toLowerCase().matchAll(ADDRESS)) found.push(a[0])
  }
  return found
}

/** Parses a raw mail (RFC 822); forwarded mails attached as `message/rfc822` are read too (senders and attachments). */
export async function parseMail(raw: Uint8Array | Buffer, depth = 0): Promise<IncomingMail> {
  const mail = await simpleParser(Buffer.from(raw), { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true })
  const senders = [
    ...addresses(mail.from),
    ...headerAddresses(mail, 'resent-from'),
    ...headerAddresses(mail, 'sender'),
    ...addresses(mail.replyTo),
    ...quotedSenders(mail.text),
  ]
  const attachments: MailAttachment[] = []
  for (const part of mail.attachments) {
    if (part.contentType === 'message/rfc822' && depth < 3) {
      const inner = await parseMail(part.content, depth + 1)
      senders.push(...inner.senders)
      attachments.push(...inner.attachments)
      continue
    }
    if (part.filename) attachments.push({ filename: part.filename, content: new Uint8Array(part.content) })
  }
  return {
    messageId: mail.messageId ?? '',
    date: mail.date ?? null,
    subject: mail.subject ?? '',
    senders: [...new Set(senders)],
    attachments,
  }
}
