// Rules of the Datanorm mailbox (docs/lieferanten.md „Postfach“): which supplier a mail is from, which attachments
// are Datanorm files, and what to do – import the attachments, start the supplier's fetch on a notice, or ignore it.
// The mail's own From decides. Mails are often forwarded: then the supplier is searched among the original senders
// (Resent-From, Reply-To, the forwarded message, attached or quoted „Von: …“) – but only when From is a configured
// forwarder, since anyone can write these. What the receiving server found out about From (Authentication-Results)
// can stop an import.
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
  /** Address of the mail's own From, lower case ('' when missing). */
  from: string
  /** Original senders named in a forwarded mail – free text anyone can write. */
  forwardedFrom: string[]
  authentication: SenderAuthentication
  attachments: MailAttachment[]
}

/** What the receiving server found out about the From domain (topmost Authentication-Results header). */
export interface SenderAuthentication {
  /** `unchecked`: no header, or nothing in it that is about this domain. */
  result: 'passed' | 'failed' | 'unchecked'
  /** The failed checks, e.g. `SPF fail, DMARC fail`. */
  reason: string
}

export interface MailSupplier {
  id: string
  name: string
  mailSenders: string
  source: string | null
}

export type MailDecision =
  | { kind: 'import'; supplier: MailSupplier; sender: string; files: MailAttachment[]; note: string }
  | { kind: 'fetch'; supplier: MailSupplier; sender: string; note: string }
  | { kind: 'ignored'; supplier: MailSupplier | null; sender: string; reason: string }
  /** The receiving server says the sender is forged: nothing is imported or fetched. */
  | { kind: 'rejected'; supplier: MailSupplier; sender: string; reason: string }
  /** From a known supplier, but no rule fits – maybe the supplier changed the way; shown as a warning. */
  | { kind: 'unrecognized'; supplier: MailSupplier; sender: string; reason: string; senderUnknown?: boolean }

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

/** Addresses and domains of a setting like `impex.at, info@holter.at`. */
function addressEntries(setting: string): string[] {
  return setting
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
      if (addressEntries(supplier.mailSenders).some((entry) => matches(sender, entry))) return { supplier, sender }
    }
  }
  return null
}

export function decide(mail: IncomingMail, suppliers: MailSupplier[], forwarders = ''): MailDecision {
  const isForwarder = addressEntries(forwarders).some((entry) => matches(mail.from, entry))
  const direct = findSupplier([mail.from], suppliers)
  const original = direct ? null : findSupplier(mail.forwardedFrom, suppliers)
  if (original && !isForwarder) {
    return {
      kind: 'unrecognized',
      ...original,
      sender: mail.from,
      reason: `Nennt ${original.supplier.name} als Absender, kommt aber von ${mail.from || 'unbekannt'} – Adresse unter „Weitergeleitet von“ eintragen, wenn sie dazugehört`,
      senderUnknown: true,
    }
  }
  const found = direct ?? original
  if (!found) {
    return { kind: 'ignored', supplier: null, sender: mail.from, reason: 'Absender keinem Lieferanten zugeordnet' }
  }
  const files = mail.attachments.filter((a) => isDatanormFile(a.filename))
  const { supplier, sender } = found
  const isNotice = !files.length && NOTICE.test(mail.subject)
  if (mail.authentication.result === 'failed' && (files.length || (isNotice && supplier.source))) {
    return {
      kind: 'rejected',
      supplier,
      sender,
      reason: `Absender ${mail.from} vermutlich gefälscht (${mail.authentication.reason}) – nichts eingelesen`,
    }
  }
  const note = mail.authentication.result === 'unchecked' ? 'Absender nicht geprüft' : ''
  if (files.length) {
    const ordered = [...files].sort((a, b) => importRank(a.filename) - importRank(b.filename))
    return { kind: 'import', supplier, sender, files: ordered, note }
  }
  if (isNotice) {
    if (supplier.source) return { kind: 'fetch', supplier, sender, note }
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

/** Raw value of the first header with this name, unfolded. */
function topmostHeader(mail: ParsedMail, name: string): string | undefined {
  const line = mail.headerLines.find((h) => h.key === name)?.line
  return line?.slice(line.indexOf(':') + 1).replace(/\r?\n\s*/g, ' ')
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

/** Same domain, or one is a subdomain of the other (`mail.impex.at` for `impex.at`). */
const sameOrganisation = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)

/**
 * Reads the topmost Authentication-Results header (RFC 8601) – the receiving server puts its own on top, everything
 * below may come from the sender. Only results about the From domain count; a result without a domain counts, too.
 */
export function senderAuthentication(header: string | undefined, from: string): SenderAuthentication {
  const domain = from.slice(from.lastIndexOf('@') + 1)
  let text = (header ?? '').slice(0, 8192)
  // Comments in parentheses (also nested) may contain anything
  for (let before = ''; before !== text;) {
    before = text
    text = text.replace(/\([^()]*\)/g, ' ')
  }
  const passed = new Set<string>()
  const failed = new Map<string, string>()
  for (const part of text.toLowerCase().split(';')) {
    const result = /^\s*(dkim|spf|dmarc)\s*=\s*([a-z]+)/.exec(part)
    if (!result) continue
    const [, method, value] = result as unknown as [string, string, string]
    const about = {
      dkim: /header\.[di]\s*=\s*"?([^\s"]+)/,
      spf: /smtp\.(?:mailfrom|helo)\s*=\s*"?([^\s"]+)/,
      dmarc: /header\.from\s*=\s*"?([^\s"]+)/,
    }[method as 'dkim' | 'spf' | 'dmarc'].exec(part)?.[1]
    const subject = about?.replace(/[<>]/g, '').replace(/^.*@/, '')
    if (subject && !sameOrganisation(subject, domain)) continue
    if (value === 'pass' && subject) passed.add(method)
    if (value === 'fail' || value === 'hardfail' || value === 'softfail') failed.set(method, value)
  }
  // Mails often carry two DKIM signatures: one valid signature is enough
  if (passed.has('dkim')) failed.delete('dkim')
  if (failed.size) {
    return { result: 'failed', reason: [...failed].map(([method, value]) => `${method.toUpperCase()} ${value}`).join(', ') }
  }
  return { result: passed.size ? 'passed' : 'unchecked', reason: '' }
}

/** Parses a raw mail (RFC 822); forwarded mails attached as `message/rfc822` are read too (senders and attachments). */
export async function parseMail(raw: Uint8Array | Buffer, depth = 0): Promise<IncomingMail> {
  const mail = await simpleParser(Buffer.from(raw), { skipHtmlToText: false, skipTextToHtml: true, skipImageLinks: true })
  // Several addresses in From are not usual: only the first counts, the others are as good as quoted ones.
  const [from = '', ...others] = addresses(mail.from)
  const forwardedFrom = [
    ...others,
    ...headerAddresses(mail, 'resent-from'),
    ...headerAddresses(mail, 'sender'),
    ...addresses(mail.replyTo),
    ...quotedSenders(mail.text),
  ]
  const attachments: MailAttachment[] = []
  for (const part of mail.attachments) {
    if (part.contentType === 'message/rfc822' && depth < 3) {
      const inner = await parseMail(part.content, depth + 1)
      forwardedFrom.push(inner.from, ...inner.forwardedFrom)
      attachments.push(...inner.attachments)
      continue
    }
    if (part.filename) attachments.push({ filename: part.filename, content: new Uint8Array(part.content) })
  }
  return {
    messageId: mail.messageId ?? '',
    date: mail.date && !Number.isNaN(mail.date.getTime()) ? mail.date : null,
    subject: mail.subject ?? '',
    from,
    forwardedFrom: [...new Set(forwardedFrom)].filter(Boolean),
    authentication: senderAuthentication(topmostHeader(mail, 'authentication-results'), from),
    attachments,
  }
}
