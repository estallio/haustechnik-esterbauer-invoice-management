import { zipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { supplierFetchRuns, supplierFetchedFiles } from '../src/db/schema/index.ts'
import { createSupplier, getArticle, getSupplier, updateSupplier } from '../src/services/catalog.ts'
import type { ServiceContext } from '../src/services/context.ts'
import { setSupplierAccount, testSupplierLogin } from '../src/services/supplierAccounts.ts'
import { startSupplierFetch } from '../src/services/supplierFetch.ts'
import { createTestApp } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

const header = (info: string) => `V 011226${info.padEnd(115)}04EUR`
const zip = (name: string, text: string) => zipSync({ [name]: Uint8Array.from([...text].map((c) => c.charCodeAt(0))) })

const BASE = [
  header('Grundversion 12/2026'),
  'A;N;WS-1;00;Pressfitting;;1;0;Stk;1290;W10;S1; ;',
  'A;N;WS-2;00;Muffe;;1;0;Stk;450;W10;S1; ;',
].join('\r\n')
const CHANGES = [header('Aenderungen 01/2027'), 'A;A;WS-1;00;Pressfitting;;1;0;Stk;1350;W10;S1; ;'].join('\r\n')

const WS = 'https://www.weinmann-schanz.de'
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.geheim.signatur'

/** Fake W&S shop: GraphQL login + file list, downloads only with the session token. */
function fakePortal(month: string, { password = 'richtig', withChanges = true } = {}) {
  const downloads: string[] = []
  const logins: RequestInit[] = []
  const id = (path: string) => `${WS}/de/de/datanorm/download/index/id/${Buffer.from(path).toString('base64').replace(/=/g, '~')}/`
  const files = [
    {
      name: `Datanorm4_WS_Grund_${month}.zip`,
      size: '1 KB',
      url: id(`current/base/version_4/Datanorm4_WS_Grund_${month}.zip`),
      version: '4.0',
      file_type: 'BASE',
      body: zip('DATANORM.001', BASE),
    },
    {
      name: `Datanorm5_WS_Grund_${month}.zip`,
      size: '1 KB',
      url: id(`current/base/version_5/x.zip`),
      version: '5.0',
      file_type: 'BASE',
      body: zip('x', 'x'),
    },
    ...(withChanges
      ? [
          {
            name: `Datanorm4_WS_Aenderungen_${month}.zip`,
            size: '1 KB',
            url: id(`current/changes/version_4/Datanorm4_WS_Aenderungen_${month}.zip`),
            version: '4.0',
            file_type: 'CHANGES',
            body: zip('DATANORM.001', CHANGES),
          },
        ]
      : []),
    {
      name: 'WS_Artikelstammdaten.csv',
      size: '9 MB',
      url: id('current/article/WS_Artikelstammdaten.csv'),
      version: null,
      file_type: 'ARTICLE',
      body: zip('x', 'x'),
    },
  ]
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.href === `${WS}/api/graphql`) {
      logins.push(init!)
      const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, string> }
      if (query.includes('generateCustomerToken')) {
        if (variables.email === 'kunde@example.at' && variables.password === password) {
          return Response.json({ data: { generateCustomerToken: { token: TOKEN } } })
        }
        return Response.json({
          errors: [{ message: 'Zugangsdaten nicht bekannt.', extensions: { category: 'graphql-authentication' } }],
          data: { generateCustomerToken: null },
        })
      }
      if (query.includes('currentDatanormFiles')) {
        if (new Headers(init?.headers).get('authorization') !== `Bearer ${TOKEN}`) {
          return Response.json({
            errors: [{ message: 'nicht autorisiert', extensions: { category: 'graphql-authorization' } }],
            data: null,
          })
        }
        return Response.json({ data: { currentDatanormFiles: { items: files.map(({ body: _, ...f }) => f) } } })
      }
    }
    const file = files.find((f) => f.url === `${url.origin}${url.pathname}`)
    if (!file || url.searchParams.get('token') !== TOKEN) return new Response('nein', { status: 403 })
    downloads.push(file.name)
    return new Response(new Blob([file.body as Uint8Array<ArrayBuffer>]), { status: 200 })
  }) as typeof fetch
  return { fetcher, downloads, logins }
}

describe('Portal-Adapter Weinmann & Schanz', () => {
  let t: T
  let ctx: ServiceContext

  beforeAll(async () => {
    t = await createTestApp()
    ctx = { ...t.ctx, now: () => new Date('2026-12-11T06:00:00Z') }
  })
  afterAll(() => t.close())

  it('testet den Login verständlich', async () => {
    const ws = await createSupplier(ctx, { name: 'Weinmann & Schanz Test' })
    await updateSupplier(ctx, ws.id, { source: 'weinmann-schanz' })
    const portal = fakePortal('122026')
    expect(await testSupplierLogin(ctx, ws.id, { username: 'kunde@example.at', password: 'richtig' }, { fetch: portal.fetcher })).toEqual({
      result: 'ok',
      message: 'Angemeldet – Datanorm freigeschaltet (Datanorm4_WS_Grund_122026.zip, Datanorm4_WS_Aenderungen_122026.zip).',
    })
    expect(await testSupplierLogin(ctx, ws.id, { username: 'kunde@example.at', password: 'falsch' }, { fetch: portal.fetcher })).toEqual({
      result: 'failed',
      message: 'Anmeldung abgelehnt: Zugangsdaten nicht bekannt.',
    })
    expect(portal.downloads).toEqual([])
    // Never follow a redirect with the login
    expect(portal.logins.length).toBeGreaterThan(0)
    expect(portal.logins.every((init) => init.redirect === 'error')).toBe(true)
    const redirected = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    expect(await testSupplierLogin(ctx, ws.id, { username: 'kunde@example.at', password: 'richtig' }, { fetch: redirected })).toMatchObject(
      { result: 'failed', message: expect.stringContaining('leitet auf eine andere Adresse um') },
    )
  })

  it('holt erst die Grundversion, danach nur neue Aktualisierungen – ohne das Token zu speichern', async () => {
    const ws = await createSupplier(ctx, { name: 'Weinmann & Schanz' })
    await updateSupplier(ctx, ws.id, { source: 'weinmann-schanz' })
    const none = await startSupplierFetch(ctx, ws.id, { trigger: 'manual', fetch: fakePortal('122026').fetcher }, { wait: true })
    expect(none).toMatchObject({ status: 'failed', message: 'Kein Portal-Zugang hinterlegt.' })

    await setSupplierAccount(ctx, ws.id, { username: 'kunde@example.at', password: 'richtig' })
    const dec = fakePortal('122026')
    const first = await startSupplierFetch(ctx, ws.id, { trigger: 'manual', fetch: dec.fetcher }, { wait: true })
    expect(first).toMatchObject({ status: 'done', message: '1 Datei eingelesen' })
    expect(dec.downloads).toEqual(['Datanorm4_WS_Grund_122026.zip']) // nur Datanorm 4, keine CSV, Änderung im Stamm enthalten
    expect((await getSupplier(ctx, ws.id)).articleCount).toBe(2)

    const again = fakePortal('122026')
    expect(await startSupplierFetch(ctx, ws.id, { trigger: 'manual', fetch: again.fetcher }, { wait: true })).toMatchObject({
      message: 'nichts Neues',
    })
    expect(again.downloads).toEqual([])

    const jan = fakePortal('012027')
    expect(await startSupplierFetch(ctx, ws.id, { trigger: 'manual', fetch: jan.fetcher }, { wait: true })).toMatchObject({
      status: 'done',
      message: '1 Datei eingelesen',
    })
    expect(jan.downloads).toEqual(['Datanorm4_WS_Aenderungen_012027.zip'])
    expect(await getArticle(ctx, { supplierId: ws.id, articleNo: 'WS-1' })).toMatchObject({ listPriceCents: 1350 })

    const stored = JSON.stringify([await t.ctx.db.select().from(supplierFetchedFiles), await t.ctx.db.select().from(supplierFetchRuns)])
    expect(stored).not.toContain(TOKEN)
    expect(stored).not.toContain('richtig')
  })

  it('meldet einen geänderten Login und ein leeres Portal als Fehler', async () => {
    const ws = await createSupplier(ctx, { name: 'W&S Fehler' })
    await updateSupplier(ctx, ws.id, { source: 'weinmann-schanz' })
    await setSupplierAccount(ctx, ws.id, { username: 'kunde@example.at', password: 'alt' })
    expect(await startSupplierFetch(ctx, ws.id, { trigger: 'manual', fetch: fakePortal('122026').fetcher }, { wait: true })).toMatchObject({
      status: 'failed',
      message: 'Anmeldung abgelehnt: Zugangsdaten nicht bekannt.',
    })
  })
})
