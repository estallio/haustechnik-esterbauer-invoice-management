// The app's mail account (settings, test, real SMTP client) and documents by e-mail.
import { eq } from 'drizzle-orm'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import company from '../../pdf/templates/company.example.json' with { type: 'json' }
import { documentMails, mailAccount } from '../src/db/schema/index.ts'
import { createCustomer } from '../src/services/customers.ts'
import type { ServiceContext } from '../src/services/context.ts'
import { documentMailDraft, listDocumentMails, sendDocumentMail } from '../src/services/documentMail.ts'
import { createDocument, updateDocument } from '../src/services/documents.ts'
import { issueDocument } from '../src/services/issue.ts'
import { connectSmtp, getMailAccount, loginCodeMail, setMailAccount, testMailAccount } from '../src/services/mail.ts'
import type { OutgoingMail, SmtpLogin } from '../src/services/mail.ts'
import { updateCompanySettings } from '../src/services/settings.ts'
import { api, createTestApp, json, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

const account = { username: 'app@example.at', password: 'pw-mail', smtpHost: 'mail.example.at', imapHost: 'mail.example.at', replyTo: 'office@example.at' }

const sent: { login: SmtpLogin; mail: OutgoingMail }[] = []
const logins: string[] = []
let smtpFailure: Error | null = null
let refused: string[] = []
let gate: Promise<void> | null = null

async function start(): Promise<T> {
  return createTestApp({
    mail: {
      smtp: (login) => ({
        async verify() {
          logins.push(`smtp ${login.host}:${login.port}`)
          if (smtpFailure) throw smtpFailure
        },
        async send(mail) {
          await gate
          if (smtpFailure) throw smtpFailure
          sent.push({ login, mail })
          return { refused }
        },
      }),
      imap: async (login) => {
        logins.push(`imap ${login.host}:${login.port} ${login.secure}`)
        return { count: 2, async *messages() {}, async close() {} }
      },
    },
  })
}

beforeEach(() => {
  sent.length = 0
  logins.length = 0
  smtpFailure = null
  refused = []
  gate = null
})

describe('mail account', () => {
  let t: T
  let ctx: ServiceContext
  beforeAll(async () => {
    t = await start()
    ctx = t.ctx
  })
  afterAll(() => t.close())

  it('stores the password encrypted, never returns it, admins only', async () => {
    const admin = api(t.app, await signIn(t, 'admin@example.com'))
    const user = api(t.app, await signIn(t, 'user@example.com'))
    expect(await (await admin('GET', '/api/mail-account')).json()).toBeNull()
    expect((await admin('PUT', '/api/mail-account', { ...account, password: undefined })).status).toBe(422)
    const saved = await admin('PUT', '/api/mail-account', account)
    expect(saved.status).toBe(200)
    const body = await saved.text()
    expect(JSON.parse(body)).toMatchObject({ smtpPort: 587, imapPort: 993, fromAddress: 'app@example.at', replyTo: 'office@example.at' })
    expect(body).not.toContain('pw-mail')
    expect(await (await admin('GET', '/api/mail-account')).text()).not.toContain('pw-mail')
    expect(JSON.stringify(await ctx.db.select().from(mailAccount))).not.toContain('pw-mail')
    for (const [method, path] of [['GET', ''], ['PUT', ''], ['DELETE', ''], ['POST', '/test'], ['POST', '/test-mail']] as const)
      expect((await user(method, `/api/mail-account${path}`, method === 'GET' || method === 'DELETE' ? undefined : account)).status, `${method} ${path}`).toBe(403)
  })

  it('asks for the password again when servers, ports or user change', async () => {
    const { password: _, ...same } = account
    for (const change of [{ smtpHost: 'mail.evil.example' }, { imapHost: 'mail.evil.example' }, { smtpPort: 465 }, { imapPort: 143 }, { username: 'x@example.at' }]) {
      const expected = { code: 'validation_error', message: expect.stringContaining('Passwort neu eingeben') }
      await expect(setMailAccount(ctx, { ...same, ...change })).rejects.toMatchObject(expected)
      await expect(testMailAccount(ctx, { ...same, ...change })).rejects.toMatchObject(expected)
    }
    expect(logins).toEqual([])
    expect(await setMailAccount(ctx, { ...same, replyTo: '' })).toMatchObject({ replyTo: '' })
    await setMailAccount(ctx, same)
    await expect(setMailAccount(ctx, { ...account, username: 'web1234p1' })).rejects.toThrow('Absenderadresse')
  })

  it('tests sending and receiving separately, and sends a test mail to the admin', async () => {
    const { password: _, ...same } = account
    expect(await testMailAccount(ctx, same)).toEqual({
      smtp: { ok: true, message: 'Anmeldung erfolgreich.' },
      imap: { ok: true, message: 'Anmeldung erfolgreich, 2 Nachrichten im Posteingang.' },
    })
    expect(logins.sort()).toEqual(['imap mail.example.at:993 true', 'smtp mail.example.at:587'])
    smtpFailure = Object.assign(new Error('535 wrong pw-mail'), { code: 'EAUTH' })
    expect(await testMailAccount(ctx, same)).toMatchObject({ smtp: { ok: false, message: expect.stringContaining('Anmeldung abgelehnt') }, imap: { ok: true } })
    smtpFailure = null
    const admin = api(t.app, await signIn(t, 'admin@example.com'))
    expect(await (await admin('POST', '/api/mail-account/test-mail')).json()).toEqual({ sentTo: 'admin@example.com' })
    expect(sent[0]).toMatchObject({ login: { password: 'pw-mail' }, mail: { to: ['admin@example.com'], from: { address: 'app@example.at' } } })
  })

  it('sign-in codes go out over the account', async () => {
    expect((await t.app.request('/api/auth/email-otp/send-verification-otp', json({ email: 'user@example.com', type: 'sign-in' }))).status).toBe(200)
    await expect.poll(() => sent.length).toBe(1)
    const { mail } = sent[0]!
    expect(mail).toMatchObject({ to: ['user@example.com'], automatic: true, subject: expect.stringMatching(/^Anmeldecode: \d{6}$/) })
    expect(mail.text).toContain('app.example.com')
    const otp = /\d{6}/.exec(mail.subject)![0]
    expect((await t.app.request('/api/auth/sign-in/email-otp', json({ email: 'user@example.com', otp }))).status).toBe(200)
  })

  it('agents never see the account', async () => {
    await expect(getMailAccount({ ...ctx, actor: { kind: 'agent', role: 'admin' } })).rejects.toMatchObject({ code: 'forbidden' })
  })
})

describe('documents by e-mail', () => {
  let t: T
  let ctx: ServiceContext
  let customerId: string
  const items = [{ type: 'POSITION' as const, title: 'Arbeit', quantity: 2, unit: 'HOURS' as const, unitPriceCents: 10_000 }]
  const create = async (type: 'OFFER' | 'INVOICE') =>
    (await createDocument(ctx, { type, customerId, subject: 'Badsanierung', items } as never)).document
  const input = (version: number, extra = {}) => ({ recipients: ['kunde@example.at'], subject: 'Rechnung', text: 'Anbei.', version, ...extra })

  beforeAll(async () => {
    t = await start()
    ctx = t.ctx
    await updateCompanySettings(ctx, company)
    customerId = (await createCustomer(ctx, { name: 'Maria Brenner', address: 'Weg 1\n4020 Linz', email: 'kunde@example.at' })).id
  })
  afterAll(() => t.close())

  it('suggests recipient, subject and text; without an account nothing can be sent', async () => {
    const offer = await create('OFFER')
    expect(await documentMailDraft(ctx, offer.id)).toMatchObject({ configured: false, state: 'not_issued', recipients: ['kunde@example.at'], filename: null })
    await expect(sendDocumentMail(ctx, offer.id, input(offer.version))).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('E-Mail-Konto') })
    await setMailAccount(ctx, account)
    await expect(sendDocumentMail(ctx, offer.id, input(offer.version))).rejects.toThrow('noch nicht ausgestellt')
    expect(sent).toEqual([])
    const invoice = await issueDocument(ctx, (await create('INVOICE')).id)
    const draft = await documentMailDraft(ctx, invoice.document.id)
    expect(draft).toMatchObject({ configured: true, state: 'ready', office: 'office@example.at', filename: invoice.file.filename })
    expect(draft.subject).toBe(`Rechnung ${invoice.document.number} – Badsanierung`)
    expect(draft.text).toContain('240,00')
    expect(draft.text).toContain(company.name)
  })

  it('sends the frozen PDF, answers and copy to the office, and logs it', async () => {
    const { document, file, pdf } = await issueDocument(ctx, (await create('INVOICE')).id)
    const mail = await sendDocumentMail(ctx, document.id, input(document.version))
    expect(mail).toMatchObject({ status: 'sent', recipients: ['kunde@example.at'], note: '', filePath: file.downloadPath })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.mail).toMatchObject({ to: ['kunde@example.at'], bcc: ['office@example.at'], replyTo: 'office@example.at', from: { address: 'app@example.at' } })
    expect(Buffer.from(sent[0]!.mail.attachments![0]!.content)).toEqual(Buffer.from(pdf.pdf))
    refused = ['tippfehler@example.at']
    expect(await sendDocumentMail(ctx, document.id, input(document.version, { copyToOffice: false }))).toMatchObject({ status: 'sent', note: expect.stringContaining('tippfehler@example.at') })
    expect(sent[1]!.mail.bcc).toBeUndefined()
    expect((await listDocumentMails(ctx, document.id)).items).toHaveLength(2)
  })

  it('not when the content changed after the issue, until it is issued again', async () => {
    const { document } = await issueDocument(ctx, (await create('OFFER')).id)
    const changed = (await updateDocument(ctx, document.id, { subject: 'Neu', version: document.version })).document
    expect((await documentMailDraft(ctx, document.id)).state).toBe('outdated')
    await expect(sendDocumentMail(ctx, document.id, input(document.version))).rejects.toMatchObject({ code: 'version_conflict' })
    await expect(sendDocumentMail(ctx, document.id, input(changed.version))).rejects.toThrow('erneut ausstellen')
    const again = await issueDocument(ctx, document.id)
    expect(await sendDocumentMail(ctx, document.id, input(again.document.version))).toMatchObject({ status: 'sent' })
    // A new status is no change of the content.
    await updateDocument(ctx, document.id, { status: 'ACCEPTED' } as never).catch(() => {})
    expect((await documentMailDraft(ctx, document.id)).state).toBe('ready')
  })

  it('a double click sends once; a failed mail is logged and can be tried again', async () => {
    const { document } = await issueDocument(ctx, (await create('INVOICE')).id)
    let open = () => {}
    gate = new Promise((resolve) => (open = resolve))
    const first = sendDocumentMail(ctx, document.id, input(document.version))
    await expect.poll(async () => (await listDocumentMails(ctx, document.id)).items.length).toBe(1)
    await expect(sendDocumentMail(ctx, document.id, input(document.version))).rejects.toThrow('gerade gesendet')
    open()
    expect((await first).status).toBe('sent')
    smtpFailure = Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
    await expect(sendDocumentMail(ctx, document.id, input(document.version))).rejects.toMatchObject({ code: 'mail_error' })
    expect((await listDocumentMails(ctx, document.id)).items[0]).toMatchObject({ status: 'failed', note: expect.stringContaining('nicht erreichbar') })
    smtpFailure = null
    expect(await sendDocumentMail(ctx, document.id, input(document.version))).toMatchObject({ status: 'sent' })
    // Cut off by a restart: does not block for good.
    await ctx.db.update(documentMails).set({ status: 'sending' }).where(eq(documentMails.documentId, document.id))
    const later = { ...ctx, now: () => new Date(Date.now() + 3 * 60_000) }
    expect(await sendDocumentMail(later, document.id, input(document.version))).toMatchObject({ status: 'sent' })
  })

  it('people may send, agents may not; invalid addresses are refused', async () => {
    const { document } = await issueDocument(ctx, (await create('INVOICE')).id)
    await signIn(t, 'admin@example.com')
    const user = api(t.app, await signIn(t, 'user@example.com'))
    const path = `/api/documents/${document.id}`
    expect((await user('POST', `${path}/mails`, input(document.version, { recipients: ['a@b.at\r\nBcc: x@y.at'] }))).status).toBe(422)
    expect((await user('POST', `${path}/mails`, input(document.version))).status).toBe(201)
    expect(((await (await user('GET', `${path}/mails`)).json()) as { items: { sentBy: string }[] }).items[0]!.sentBy).toBe('Test')
    const { key } = (await (await user('POST', '/api/auth/api-key/create', { name: 'Claude' })).json()) as { key: string }
    const agent = await t.app.request(`${path}/mails`, { ...json(input(document.version)), headers: { 'content-type': 'application/json', 'x-api-key': key } })
    expect(agent.status).toBe(403)
    expect(sent).toHaveLength(1)
  })
})

describe('SMTP client', () => {
  async function server(run: (port: number, lines: string[]) => Promise<void>) {
    const lines: string[] = []
    const smtp = createServer((socket) => {
      let data = false
      socket.on('error', () => {})
      socket.write('220 test ESMTP\r\n')
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n').filter((l, i, all) => l || i < all.length - 1)) {
          lines.push(line)
          if (data) {
            if (line !== '.') continue
            data = false
            socket.write('250 OK\r\n')
          } else if (line === 'DATA') {
            data = true
            socket.write('354 go\r\n')
          } else if (line === 'QUIT') socket.end('221 bye\r\n')
          else if (line.includes('weg@')) socket.write('550 unknown user\r\n')
          else socket.write('250 OK\r\n')
        }
      })
    })
    await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve))
    try {
      await run((smtp.address() as AddressInfo).port, lines)
    } finally {
      smtp.close()
    }
  }
  const mail: OutgoingMail = {
    from: { name: 'Esterbauer, Haustechnik', address: 'app@example.at' },
    to: ['anna@example.com', 'weg@example.com'],
    bcc: ['office@example.at'],
    replyTo: 'office@example.at',
    ...loginCodeMail('012345', 'https://app.example.com'),
  }

  it('sends, keeps the blind copy out of the headers and reports refused recipients', () =>
    server(async (port, lines) => {
      expect(await connectSmtp({ host: '127.0.0.1', port, username: '', password: '' }).send(mail)).toEqual({ refused: ['weg@example.com'] })
      expect(lines).toContain('RCPT TO:<anna@example.com>')
      expect(lines).toContain('RCPT TO:<office@example.at>')
      expect(lines).toContain('Subject: Anmeldecode: 012345')
      expect(lines.filter((l) => /^bcc:/i.test(l))).toEqual([])
    }))

  it('never talks to another host without encryption', () =>
    server(async (port, lines) => {
      await expect(connectSmtp({ host: '127.1', port, username: 'u', password: 'geheim' }).send(mail)).rejects.toThrow()
      expect(lines.some((l) => /^(MAIL FROM|AUTH)/.test(l) || l.includes('012345'))).toBe(false)
    }))
})
