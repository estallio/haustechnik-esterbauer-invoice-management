import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSupplier, getArticle, getSupplier, listDiscountGroups, updateSupplier } from '../src/services/catalog.ts'
import type { ServiceContext } from '../src/services/context.ts'
import { decide, parseMail } from '../src/services/datanormMail.ts'
import {
  checkMailbox,
  getMailboxSettings,
  listMailboxMessages,
  mailboxDue,
  setMailboxSettings,
  testMailbox,
} from '../src/services/datanormMailbox.ts'
import type { MailboxConnector } from '../src/services/datanormMailbox.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

/** A small RFC 822 mail; attachments as base64 parts, `forward` attaches another mail as message/rfc822. */
function eml({
  id,
  from,
  subject,
  text = 'Hallo',
  files = {},
  forward,
}: {
  id: string
  from: string
  subject: string
  text?: string
  files?: Record<string, string>
  forward?: string
}): string {
  const parts = [`Content-Type: text/plain; charset=utf-8\r\n\r\n${text}`]
  for (const [name, content] of Object.entries(files)) {
    parts.push(
      `Content-Type: application/octet-stream; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\n` +
        `Content-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content, 'latin1').toString('base64')}`,
    )
  }
  if (forward)
    parts.push(`Content-Type: message/rfc822\r\nContent-Disposition: attachment; filename="weitergeleitet.eml"\r\n\r\n${forward}`)
  return (
    `Message-ID: <${id}>\r\nFrom: ${from}\r\nTo: datanorm@example.at\r\nSubject: ${subject}\r\nDate: Thu, 10 Dec 2026 08:00:00 +0100\r\n` +
    `MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n` +
    parts.map((p) => `--b\r\n${p}\r\n`).join('') +
    '--b--\r\n'
  )
}

const header = (info: string) => `V 101226${info.padEnd(115)}04EUR`
const RAB = [header('Rabatte per 10.12.2026'), 'R;;R10;1;3000;Armaturen;', 'R;;R20;1;4250;Heizung;'].join('\r\n')
const PRICES = [header('Nettopreise per 10.12.2026'), `P;A;A-1;2;1500;${';'.repeat(24)}`].join('\r\n')
const ARTICLES = [
  header('Artikelstamm per 10.12.2026'),
  'A;N;A-1;00;Kugelhahn;;1;0;Stk;2490;R10;S1; ;',
  'A;N;A-2;00;Ventil;;1;0;Stk;990;R20;S1; ;',
].join('\r\n')

/** Fake IMAP: serves the given mails, remembers which were fetched. */
function fakeMailbox(mails: string[], options: { fail?: Error } = {}) {
  const fetched: string[] = []
  const connect: MailboxConnector = async () => {
    if (options.fail) throw options.fail
    return {
      count: mails.length,
      async *messages(_since, skip) {
        for (const raw of mails) {
          const id = /Message-ID: <([^>]+)>/.exec(raw)![1]!
          if (skip(`<${id}>`)) continue
          fetched.push(id)
          yield { messageId: `<${id}>`, raw: Buffer.from(raw) }
        }
      },
      async close() {},
    }
  }
  return { connect, fetched }
}

describe('Mail-Regeln', () => {
  const suppliers = [
    { id: 'impex', name: 'IMPEX', mailSenders: 'impex.at', source: 'impex' },
    { id: 'heinze', name: 'Heinze', mailSenders: 'datanorm@sanitaer-heinze.com', source: null },
  ]

  it('ordnet Absender, Weiterleitungen und Anhänge zu', async () => {
    const direct = await parseMail(
      Buffer.from(
        eml({
          id: '1',
          from: 'IMPEX <impex_webshop@impex.at>',
          subject: 'Datanorm',
          files: { 'Datpreis.001': PRICES, 'Datanorm.rab': RAB },
        }),
      ),
    )
    const d1 = decide(direct, suppliers)
    expect(d1).toMatchObject({ kind: 'import', supplier: { id: 'impex' }, sender: 'impex_webshop@impex.at' })
    // Rabatte nach den Preisen
    expect(d1.kind === 'import' && d1.files.map((f) => f.filename)).toEqual(['Datpreis.001', 'Datanorm.rab'])

    // Weitergeleitet (zitiert): der Lieferant steht im Text
    const quoted = await parseMail(
      Buffer.from(
        eml({
          id: '2',
          from: 'Chef <chef@firma.at>',
          subject: 'WG: Datanorm per 03.12.2026',
          text: 'Von: IMPEX <info@impex.at>\r\nGesendet: …',
        }),
      ),
    )
    expect(decide(quoted, suppliers)).toMatchObject({ kind: 'fetch', supplier: { id: 'impex' }, sender: 'info@impex.at' })

    // Als Anhang weitergeleitet: Absender und Anhänge der inneren Mail
    const inner = eml({ id: 'i', from: 'datanorm@sanitaer-heinze.com', subject: 'Ihre Rabatte', files: { 'datanorm.rab': RAB } })
    const attached = await parseMail(Buffer.from(eml({ id: '3', from: 'chef@firma.at', subject: 'Fwd', forward: inner })))
    expect(decide(attached, suppliers)).toMatchObject({ kind: 'import', supplier: { id: 'heinze' } })

    // Nur die genaue Adresse, nicht die ganze Domain
    const other = await parseMail(Buffer.from(eml({ id: '4', from: 'werbung@sanitaer-heinze.com', subject: 'Angebote' })))
    expect(decide(other, suppliers)).toMatchObject({ kind: 'ignored', reason: 'Absender keinem Lieferanten zugeordnet' })
    // Bekannter Absender ohne Datei und ohne Hinweis
    const chat = await parseMail(Buffer.from(eml({ id: '5', from: 'info@impex.at', subject: 'Weihnachtsgrüße' })))
    expect(decide(chat, suppliers)).toMatchObject({ kind: 'unrecognized', supplier: { id: 'impex' } })
    // Bekannter Absender, Anhang in neuem Format: als Warnung, nicht still übergangen
    const changed = await parseMail(
      Buffer.from(eml({ id: '6', from: 'datanorm@sanitaer-heinze.com', subject: 'Ihre Konditionen', files: { 'Rabatte.xlsx': 'x' } })),
    )
    expect(decide(changed, suppliers)).toMatchObject({ kind: 'unrecognized', reason: 'Anhang nicht als Datanorm erkannt (Rabatte.xlsx)' })
    // Hinweis bei einem Lieferanten ohne Abruf-Quelle: bewusst übergangen
    const notice = await parseMail(Buffer.from(eml({ id: '7', from: 'datanorm@sanitaer-heinze.com', subject: 'Neue Datanorm verfügbar' })))
    expect(decide(notice, suppliers)).toMatchObject({ kind: 'ignored', supplier: { id: 'heinze' } })
  })
})

describe('Datanorm-Postfach', () => {
  let t: T
  let ctx: ServiceContext

  beforeAll(async () => {
    t = await createTestApp()
    ctx = { ...t.ctx, now: () => new Date('2026-12-11T07:00:00Z') }
  })
  afterAll(() => t.close())

  it('speichert die Einstellungen ohne Passwort in der Antwort, nur für Administratoren', async () => {
    expect(await getMailboxSettings(ctx)).toBeNull()
    await expect(setMailboxSettings(ctx, { host: 'imap.example.at', username: 'datanorm' })).rejects.toMatchObject({
      code: 'validation_error',
    })
    const saved = await setMailboxSettings(ctx, { host: 'imap.example.at', username: 'datanorm@example.at', password: 'pw-postfach' })
    expect(saved).toMatchObject({ host: 'imap.example.at', port: 993, secure: true, folder: 'INBOX', enabled: false, hasPassword: true })
    expect(JSON.stringify(saved)).not.toContain('pw-postfach')
    const agent = { ...ctx, actor: { kind: 'agent' as const, role: 'admin' as const } }
    await expect(getMailboxSettings(agent)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('testet die Verbindung verständlich', async () => {
    const ok = fakeMailbox([eml({ id: 'x', from: 'a@b.at', subject: 'x' })])
    expect(await testMailbox(ctx, {}, ok.connect)).toEqual({ result: 'ok', message: 'Verbunden – Ordner „INBOX“ mit 1 Nachricht.' })
    const denied = fakeMailbox([], { fail: Object.assign(new Error('Command failed'), { authenticationFailed: true }) })
    expect(await testMailbox(ctx, { password: 'falsch' }, denied.connect)).toMatchObject({
      result: 'failed',
      message: expect.stringContaining('Anmeldung abgelehnt'),
    })
  })

  it('liest Anhänge ein, löst Abrufe aus, übergeht den Rest – und jede Mail nur einmal', async () => {
    const impex = await createSupplier(ctx, { name: 'IMPEX' })
    await updateSupplier(ctx, impex.id, { mailSenders: 'impex.at' })
    const holter = await createSupplier(ctx, { name: 'Holter' })
    await updateSupplier(ctx, holter.id, { mailSenders: 'holter.at', source: 'holter' })

    const mails = [
      eml({ id: 'stamm', from: 'impex_webshop@impex.at', subject: 'Datanorm', files: { 'DATANORM.001': ARTICLES } }),
      eml({ id: 'kond', from: 'impex_webshop@impex.at', subject: 'Datanorm', files: { 'Datanorm.rab': RAB, 'Datpreis.001': PRICES } }),
      eml({ id: 'hinweis', from: 'Chef <chef@firma.at>', subject: 'WG: Neue Datanorm-Wartung', text: 'From: Holter <datanorm@holter.at>' }),
      eml({ id: 'werbung', from: 'news@irgendwer.at', subject: 'Datanorm-Seminar' }),
    ]
    const box = fakeMailbox(mails)
    // Holter-Abruf über einen leeren Fake-Server: schlägt verständlich fehl, ohne echtes Netz
    const noWeb = (async () => new Response('nicht da', { status: 404 })) as typeof fetch
    const state = await checkMailbox(ctx, { trigger: 'manual', connect: box.connect, fetch: noWeb })
    expect(state.lastCheckMessage).toBe('Neue Mails: 2 mit Dateien eingelesen, 1 übergangen, 1 fehlgeschlagen')
    expect(state.lastCheckStatus).toBe('failed')

    expect((await getSupplier(ctx, impex.id)).articleCount).toBe(2)
    expect((await listDiscountGroups(ctx, impex.id)).items.map((g) => [g.discountGroup, g.percent])).toEqual([
      ['R10', 30],
      ['R20', 42.5],
    ])
    expect(await getArticle(ctx, { supplierId: impex.id, articleNo: 'A-1' })).toMatchObject({
      netPriceCents: 1500,
      purchasePriceCents: 1500,
    })

    const log = (await listMailboxMessages(ctx)).items
    expect(log.map((m) => [m.action, m.supplierName]).sort()).toEqual([
      ['failed', 'Holter'],
      ['ignored', null],
      ['imported', 'IMPEX'],
      ['imported', 'IMPEX'],
    ])
    expect(log.find((m) => m.supplierName === 'Holter')).toMatchObject({
      sender: 'datanorm@holter.at',
      note: expect.stringContaining('Abruf'),
    })
    expect((await getSupplier(ctx, holter.id)).lastFetch).toMatchObject({ trigger: 'mail', status: 'failed' })

    // Zweiter Lauf: nichts mehr zu tun, keine Mail wird erneut geladen
    const again = fakeMailbox(mails)
    expect((await checkMailbox(ctx, { trigger: 'manual', connect: again.connect })).lastCheckMessage).toBe('keine neuen Mails')
    expect(again.fetched).toEqual([])
  })

  it('wird im Zeitplan nur geprüft, wenn eingeschaltet und fällig', async () => {
    expect(await mailboxDue(ctx, 3_600_000)).toBe(false) // aus
    await setMailboxSettings(ctx, { host: 'imap.example.at', username: 'datanorm@example.at', enabled: true })
    expect(await mailboxDue(ctx, 3_600_000)).toBe(false) // gerade eben geprüft
    expect(await mailboxDue({ ...ctx, now: () => new Date('2026-12-11T09:00:00Z') }, 3_600_000)).toBe(true)
  })

  it('über REST: nur Administratoren', async () => {
    const admin = api(t.app, await signIn(t, 'admin@example.com', 'admin'))
    const res = await admin('GET', '/api/datanorm-mailbox')
    expect(res.status).toBe(200)
    expect(await res.text()).not.toContain('pw-postfach')
    expect((await admin('GET', '/api/datanorm-mailbox/messages')).status).toBe(200)
    const user = api(t.app, await signIn(t, 'user@example.com', 'user'))
    expect((await user('GET', '/api/datanorm-mailbox')).status).toBe(403)
  })
})
