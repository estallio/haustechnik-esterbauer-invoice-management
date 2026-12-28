import { eq } from 'drizzle-orm'
import type { ImapFlowOptions } from 'imapflow'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { catalogImports } from '../src/db/schema/index.ts'
import { createSupplier, getArticle, getSupplier, listDiscountGroups, updateSupplier } from '../src/services/catalog.ts'
import type { ServiceContext } from '../src/services/context.ts'
import { decide, parseMail } from '../src/services/datanormMail.ts'
import {
  checkMailbox,
  connectImap,
  getMailboxSettings,
  imapConnector,
  listMailboxMessages,
  mailboxDue,
  setMailboxSettings,
  testMailbox,
} from '../src/services/datanormMailbox.ts'
import type { MailboxClient, MailboxConnector } from '../src/services/datanormMailbox.ts'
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
  headers = '',
}: {
  id: string
  from: string
  subject: string
  text?: string
  files?: Record<string, string>
  forward?: string
  /** Further header lines, on top. */
  headers?: string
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
    `${headers}Message-ID: <${id}>\r\nFrom: ${from}\r\nTo: datanorm@example.at\r\nSubject: ${subject}\r\nDate: Thu, 10 Dec 2026 08:00:00 +0100\r\n` +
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

const NOW = new Date('2026-12-11T07:00:00Z')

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
    expect(decide(quoted, suppliers, 'chef@firma.at')).toMatchObject({ kind: 'fetch', supplier: { id: 'impex' }, sender: 'info@impex.at' })
    // … aber nur, wenn die Mail von einem eingetragenen Weiterleiter kommt: den Text kann jeder schreiben
    expect(decide(quoted, suppliers)).toMatchObject({
      kind: 'unrecognized',
      sender: 'chef@firma.at',
      reason: expect.stringContaining('„Weitergeleitet von“'),
    })
    expect(decide(quoted, suppliers, 'andere@firma.at, example.com')).toMatchObject({ kind: 'unrecognized' })

    // Als Anhang weitergeleitet: Absender und Anhänge der inneren Mail
    const inner = eml({ id: 'i', from: 'datanorm@sanitaer-heinze.com', subject: 'Ihre Rabatte', files: { 'datanorm.rab': RAB } })
    const attached = await parseMail(Buffer.from(eml({ id: '3', from: 'chef@firma.at', subject: 'Fwd', forward: inner })))
    expect(decide(attached, suppliers, 'firma.at')).toMatchObject({ kind: 'import', supplier: { id: 'heinze' } })
    expect(decide(attached, suppliers)).toMatchObject({ kind: 'unrecognized', senderUnknown: true })
    // Auch Reply-To und weitere From-Adressen zählen nicht
    for (const forged of [
      eml({ id: 'r', from: 'x@evil.at', subject: 'Datanorm', files: { 'a.rab': RAB }, headers: 'Reply-To: info@impex.at\r\n' }),
      eml({ id: 'f', from: 'x@evil.at, info@impex.at', subject: 'Datanorm', files: { 'a.rab': RAB } }),
    ])
      expect(decide(await parseMail(Buffer.from(forged)), suppliers)).toMatchObject({ kind: 'unrecognized', sender: 'x@evil.at' })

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

describe('Prüfung des Absenders (Authentication-Results)', () => {
  const suppliers = [{ id: 'impex', name: 'IMPEX', mailSenders: 'impex.at', source: 'impex' }]
  const check = async (...headers: string[]) =>
    decide(
      await parseMail(
        Buffer.from(
          eml({
            id: 'a',
            from: 'info@impex.at',
            subject: 'Datanorm',
            files: { 'Datanorm.rab': RAB },
            headers: headers.map((h) => `Authentication-Results: ${h}\r\n`).join(''),
          }),
        ),
      ),
      suppliers,
    )

  it('liest bei ausdrücklichem Fehler nichts ein', async () => {
    for (const header of [
      'mx.example.at; dmarc=fail (p=NONE) header.from=impex.at',
      'mx.example.at;\r\n spf=softfail (mx: transitioning; sender) smtp.mailfrom=info@impex.at;\r\n dkim=none',
      'mx.example.at; dkim=fail (bad signature) header.d=impex.at; spf=pass smtp.mailfrom=impex.at',
      'mx.example.at; spf=fail smtp.mailfrom=bounce@mail.impex.at',
    ])
      expect(await check(header), header).toMatchObject({ kind: 'rejected', reason: expect.stringContaining('vermutlich gefälscht') })
  })

  it('liest geprüfte Mails ein; ohne Prüfung mit Vermerk', async () => {
    expect(
      await check('mx.example.at; dkim=pass header.i=@impex.at; spf=pass smtp.mailfrom=info@impex.at; dmarc=pass header.from=impex.at'),
    ).toMatchObject({ kind: 'import', note: '' })
    // Two signatures, one valid; a failure of another domain does not concern the sender
    expect(
      await check('mx.example.at; dkim=fail header.d=impex.at; dkim=pass header.d=impex.at; spf=fail smtp.mailfrom=x@newsletter.example'),
    ).toMatchObject({ kind: 'import', note: '' })
    expect(await check()).toMatchObject({ kind: 'import', note: 'Absender nicht geprüft' })
    expect(await check('mx.example.at; spf=none; dkim=none')).toMatchObject({ kind: 'import', note: 'Absender nicht geprüft' })
  })

  it('beachtet nur den obersten Eintrag', async () => {
    expect(
      await check('mx.example.at; dmarc=fail header.from=impex.at', 'gefaelscht.example; dmarc=pass header.from=impex.at'),
    ).toMatchObject({ kind: 'rejected' })
    expect(await check('mx.example.at; dmarc=pass header.from=impex.at', 'alt.example; dmarc=fail header.from=impex.at')).toMatchObject({
      kind: 'import',
      note: '',
    })
  })
})

describe('IMAP-Verbindung', () => {
  const login = { host: '127.0.0.1', port: 143, secure: false, username: 'u', password: 'geheim', folder: 'INBOX' }

  /** Stand-in for ImapFlow; `overrides` replace single steps. */
  function fakeClient(overrides: Partial<Record<'connect' | 'mailboxOpen' | 'search' | 'fetchOne', () => Promise<unknown>>> = {}) {
    const client = Object.assign(new EventEmitter(), {
      closed: 0,
      connect: async () => {},
      mailboxOpen: async () => ({ exists: 1, uidValidity: 1n }),
      search: async () => [1],
      async *fetch() {
        yield { uid: 1, envelope: { messageId: '<1>' } }
      },
      fetchOne: async () => false,
      logout: async () => {},
      close() {
        client.closed++
      },
      ...overrides,
    })
    let options: ImapFlowOptions | undefined
    const connect = imapConnector((o) => {
      options = o
      return client as never
    })
    return { client, connect, options: () => options! }
  }
  const hang = () => new Promise(() => {})
  const drain = async (client: MailboxClient) => {
    for await (const _ of client.messages(new Date(0), () => false));
  }

  it('beendet die Prüfung mit einem Fehler, wenn die Verbindung abbricht', async () => {
    const { client, connect } = fakeClient({ fetchOne: hang })
    const box = await connect(login)
    const reading = drain(box)
    setTimeout(() => client.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), 5)
    await expect(reading).rejects.toThrow('ECONNRESET')
    await box.close()
    expect(client.closed).toBeGreaterThan(0)

    const silent = fakeClient({ search: hang })
    const other = drain(await silent.connect(login))
    setTimeout(() => silent.client.emit('close'), 5)
    await expect(other).rejects.toThrow('unterbrochen')
  })

  it('schließt die Verbindung auch, wenn der Ordner fehlt', async () => {
    const { client, connect } = fakeClient({ mailboxOpen: async () => Promise.reject(new Error('Mailbox does not exist')) })
    await expect(connect(login)).rejects.toThrow('does not exist')
    expect(client.closed).toBe(1)
    client.emit('error', new Error('zu spät')) // a late error is harmless, too
  })

  it('verlangt ohne TLS von Beginn an STARTTLS und schickt sonst kein Passwort', async () => {
    const plain = fakeClient()
    await plain.connect(login)
    expect(plain.options()).toMatchObject({ secure: false, doSTARTTLS: true })
    const tls = fakeClient()
    await tls.connect({ ...login, port: 993, secure: true })
    expect(tls.options().doSTARTTLS).toBeUndefined()

    // The real client against a local server without STARTTLS
    let received = ''
    const server = createServer((socket) => {
      socket.on('error', () => {})
      socket.write('* OK bereit\r\n')
      socket.on('data', (data) => {
        received += data
        for (const [, tag, command] of String(data).matchAll(/^(\S+) (\S+)/gm)) {
          if (command === 'CAPABILITY') socket.write('* CAPABILITY IMAP4rev1 AUTH=PLAIN\r\n')
          socket.write(`${tag} OK\r\n`)
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      await expect(connectImap({ ...login, port: (server.address() as AddressInfo).port })).rejects.toThrow('STARTTLS')
      expect(received).toContain('CAPABILITY')
      expect(received).not.toMatch(/LOGIN|AUTHENTICATE|geheim/)
    } finally {
      server.close()
    }
  })
})

describe('Datanorm-Postfach', () => {
  let t: T
  let ctx: ServiceContext

  beforeAll(async () => {
    t = await createTestApp()
    ctx = { ...t.ctx, now: () => NOW }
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

  it('verlangt das Passwort neu, wenn Server, Port oder Benutzer geändert sind', async () => {
    const same = { host: 'imap.example.at', port: 993, username: 'datanorm@example.at' }
    const box = fakeMailbox([])
    let connected = 0
    const connect: MailboxConnector = (login) => (connected++, box.connect(login))
    for (const change of [{ host: 'imap.evil.example' }, { port: 1993 }, { username: 'wer@anders.at' }]) {
      await expect(setMailboxSettings(ctx, { ...same, ...change })).rejects.toMatchObject({
        code: 'validation_error',
        message: expect.stringContaining('Passwort neu eingeben'),
      })
      expect(await testMailbox(ctx, { ...same, ...change }, connect)).toMatchObject({
        result: 'failed',
        message: expect.stringContaining('Passwort neu eingeben'),
      })
    }
    expect(connected).toBe(0)
    expect(await testMailbox(ctx, { ...same, host: 'imap.neu.example', password: 'neu' }, connect)).toMatchObject({ result: 'ok' })
    expect(await setMailboxSettings(ctx, { ...same, folder: 'INBOX' })).toMatchObject({ hasPassword: true })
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
    await setMailboxSettings(ctx, { host: 'imap.example.at', username: 'datanorm@example.at', forwarders: 'chef@firma.at' })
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

  const stamm = (id: string, no: string, from = 'info@robust.at', subject = 'Datanorm', extra = {}) =>
    eml({
      id,
      from,
      subject,
      files: { 'DATANORM.001': [header('Artikelstamm'), `A;N;${no};00;Rohr;;1;0;Stk;100;R1;S1; ;`].join('\r\n') },
      ...extra,
    })
  const check = (mails: string[]) => checkMailbox(ctx, { trigger: 'manual', connect: fakeMailbox(mails).connect })
  const entry = async (sender: string) => (await listMailboxMessages(ctx, 200)).items.filter((m) => m.sender === sender)

  it('eine kaputte Mail hält die anderen nicht auf', async () => {
    const { id } = await createSupplier(ctx, { name: 'Robust' })
    await updateSupplier(ctx, id, { mailSenders: 'robust.at' })
    const nul = stamm('nul', 'R-1', 'info@robust.at', '=?utf-8?Q?Datanorm=00_neu?=')
    const bad: MailboxConnector = async () => ({
      count: 3,
      async *messages(_since, skip) {
        // No mail at all: parsing throws
        if (!skip('<kaputt\u0000>')) yield { messageId: '<kaputt\u0000>', raw: null as unknown as Uint8Array }
        for (const [messageId, raw] of [
          ['<nul\u0000>', nul],
          ['<gut>', stamm('gut', 'R-2')],
        ] as const)
          if (!skip(messageId)) yield { messageId, raw: Buffer.from(raw) }
      },
      async close() {},
    })
    expect(await checkMailbox(ctx, { trigger: 'manual', connect: bad })).toMatchObject({
      lastCheckStatus: 'failed',
      lastCheckMessage: 'Neue Mails: 2 mit Dateien eingelesen, 1 fehlgeschlagen',
    })
    expect((await getSupplier(ctx, id)).articleCount).toBe(1) // the second full file replaced the first
    expect((await entry('info@robust.at')).map((m) => m.subject).sort()).toEqual(['Datanorm', 'Datanorm neu'])
    expect((await entry(''))[0]).toMatchObject({ action: 'failed', note: expect.stringContaining('nicht verarbeitet') })
    expect((await checkMailbox(ctx, { trigger: 'manual', connect: bad })).lastCheckMessage).toBe('keine neuen Mails')
    // The reason of a failed connection is stored, too
    const nulError = fakeMailbox([], { fail: new Error('kaputt\u0000') })
    expect(await checkMailbox(ctx, { trigger: 'manual', connect: nulError.connect })).toMatchObject({ lastCheckMessage: 'kaputt' })
  })

  it('stellt eine Mail zurück, solange ein Import läuft, und liest sie beim nächsten Mal', async () => {
    const { id } = await createSupplier(ctx, { name: 'Beschäftigt' })
    await updateSupplier(ctx, id, { mailSenders: 'busy.at' })
    await ctx.db.insert(catalogImports).values({ id: 'laeuft', supplierId: id, fileName: 'x.001', startedAt: NOW })
    const mails = [stamm('busy', 'B-1', 'info@busy.at')]
    expect(await check(mails)).toMatchObject({ lastCheckStatus: 'done', lastCheckMessage: expect.stringContaining('1 zurückgestellt') })
    expect(await entry('info@busy.at')).toEqual([])
    await ctx.db.delete(catalogImports).where(eq(catalogImports.id, 'laeuft'))
    expect((await check(mails)).lastCheckMessage).toBe('Neue Mails: 1 mit Dateien eingelesen')
  })

  it('weist gefälschte Absender ab und vermerkt ungeprüfte', async () => {
    const { id } = await createSupplier(ctx, { name: 'Echt' })
    await updateSupplier(ctx, id, { mailSenders: 'echt.at' })
    const forged = stamm('forged', 'E-1', 'info@echt.at', 'Datanorm', {
      headers: 'Authentication-Results: mx.example.at; spf=fail smtp.mailfrom=info@echt.at\r\n',
    })
    expect((await check([forged])).lastCheckMessage).toBe('Neue Mails: 1 fehlgeschlagen')
    expect(await entry('info@echt.at')).toEqual([
      expect.objectContaining({ action: 'failed', note: expect.stringContaining('SPF fail'), files: [] }),
    ])
    expect((await getSupplier(ctx, id)).articleCount).toBe(0)
    await check([stamm('unchecked', 'E-1', 'info@echt.at')])
    expect((await entry('info@echt.at')).map((m) => m.note)).toContain('Absender nicht geprüft')
  })

  it('sieht Mails unbekannter Absender nach geänderten Absendern oder Weiterleitern noch einmal an', async () => {
    const { id } = await createSupplier(ctx, { name: 'Später' })
    const direct = stamm('spaeter-1', 'S-1', 'info@spaeter.at')
    const forwarded = stamm('spaeter-2', 'S-2', 'kollege@firma.at', 'WG: Datanorm', { text: 'Von: Später <info@spaeter.at>' })
    expect((await check([direct, forwarded])).lastCheckMessage).toBe('Neue Mails: 2 übergangen')
    expect((await check([direct, forwarded])).lastCheckMessage).toBe('keine neuen Mails')
    await updateSupplier(ctx, id, { mailSenders: 'spaeter.at' })
    expect((await check([direct, forwarded])).lastCheckMessage).toBe('Neue Mails: 1 mit Dateien eingelesen, 1 nicht erkannt')
    await setMailboxSettings(ctx, {
      host: 'imap.example.at',
      username: 'datanorm@example.at',
      forwarders: 'chef@firma.at, kollege@firma.at',
    })
    expect((await check([direct, forwarded])).lastCheckMessage).toBe('Neue Mails: 1 mit Dateien eingelesen')
  })

  it('wird im Zeitplan nur geprüft, wenn eingeschaltet und fällig', async () => {
    expect(await mailboxDue(ctx, 3_600_000)).toBe(false) // aus
    await setMailboxSettings(ctx, { host: 'imap.example.at', username: 'datanorm@example.at', enabled: true })
    expect((await getMailboxSettings(ctx))!.forwarders).toContain('chef@firma.at') // weggelassen = unverändert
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
