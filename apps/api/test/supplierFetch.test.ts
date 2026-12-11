import { zipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createSupplier, getArticle, getSupplier, updateSupplier } from '../src/services/catalog.ts'
import type { ServiceContext } from '../src/services/context.ts'
import { setSupplierAccount, testSupplierLogin } from '../src/services/supplierAccounts.ts'
import { listFetchRuns, startFetchSchedule, startSupplierFetch } from '../src/services/supplierFetch.ts'
import { api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

const header = (info: string) => `V 011226${info.padEnd(115)}04EUR`
const ascii = (text: string) => Uint8Array.from([...text].map((ch) => ch.charCodeAt(0)))

const FULL = [
  header('Artikelstamm per 01.12.2026'),
  'A;N;H-1;00;Kugelhahn;;1;0;Stk;2490;R10;S18; ;',
  'A;N;H-2;00;Rohrschelle;;1;0;Stk;300;R10;S18; ;',
  'A;N;H-3;00;Thermostat;;1;0;Stk;3990;R20;S18; ;',
].join('\r\n')
const MAINT = [header('Wartung per 01.12.2026'), 'A;A;H-1;00;Kugelhahn;;1;0;Stk;2590;R10;S18; ;'].join('\r\n')
const PRICES = [header('Preise per 01.12.2026'), `P;A;H-2;1;350;${';'.repeat(24)}`].join('\r\n')

/** A small web server in memory: path → body (+ ETag), counts the downloads. */
function fakeWeb(files: Record<string, { body: Uint8Array | string; etag?: string }>) {
  const downloads: string[] = []
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const file = files[url]
    if (!file) return new Response('nicht da', { status: 404 })
    const body = typeof file.body === 'string' ? file.body : new Blob([file.body as Uint8Array<ArrayBuffer>])
    const headers: Record<string, string> = { 'content-length': String(typeof body === 'string' ? body.length : body.size) }
    if (file.etag) headers.etag = file.etag
    if (init?.method === 'HEAD') return new Response(null, { status: 200, headers })
    downloads.push(url)
    return new Response(body, { status: 200, headers })
  }) as typeof fetch
  return { fetcher, downloads }
}

const H = 'https://online.holter.at/HO/PREIWA'

describe('Automatischer Abruf', () => {
  let t: T
  let ctx: ServiceContext

  beforeAll(async () => {
    t = await createTestApp()
    ctx = { ...t.ctx, now: () => new Date('2026-12-11T06:00:00Z') }
  })
  afterAll(() => t.close())

  it('Holter: beim ersten Mal der Artikelstamm, danach nur neue Wartungsdateien', async () => {
    const holter = await createSupplier(ctx, { name: 'Holter' })
    await updateSupplier(ctx, holter.id, { source: 'holter', autoFetch: true })
    const web = {
      [`${H}/ONLINE/PL3/V40/DATANORM.001`]: { body: ascii(FULL), etag: '"full-1"' },
      [`${H}/W261201/PL3/V40/DATANORM.001`]: { body: ascii(MAINT), etag: '"w1"' },
      [`${H}/W261201/PL3/V40/DATPREIS.002`]: { body: ascii(PRICES), etag: '"p1"' },
    }
    const first = fakeWeb(web)
    const run = await startSupplierFetch(ctx, holter.id, { trigger: 'manual', fetch: first.fetcher }, { wait: true })
    expect(run).toMatchObject({ status: 'done', message: '1 Datei eingelesen' })
    expect(run.files.map((f) => f.note ?? 'eingelesen')).toEqual(['eingelesen', 'im Artikelstamm enthalten', 'im Artikelstamm enthalten'])
    expect(first.downloads).toEqual([`${H}/ONLINE/PL3/V40/DATANORM.001`])
    expect((await getSupplier(ctx, holter.id)).dataStatus.catalog).toMatchObject({ count: 3 })

    // Nichts Neues: nichts wird geladen
    const again = fakeWeb(web)
    expect(await startSupplierFetch(ctx, holter.id, { trigger: 'manual', fetch: again.fetcher }, { wait: true })).toMatchObject({
      message: 'nichts Neues',
    })
    expect(again.downloads).toEqual([])

    // Neue Wartung (neue Version): nur die Wartung, nicht der Artikelstamm (auch wenn der neu ist)
    const next = fakeWeb({
      ...web,
      [`${H}/ONLINE/PL3/V40/DATANORM.001`]: { body: ascii(FULL), etag: '"full-2"' },
      [`${H}/W261201/PL3/V40/DATANORM.001`]: { body: ascii(MAINT), etag: '"w2"' },
      [`${H}/W261201/PL3/V40/DATPREIS.002`]: { body: ascii(PRICES), etag: '"p2"' },
    })
    const update = await startSupplierFetch(ctx, holter.id, { trigger: 'manual', fetch: next.fetcher }, { wait: true })
    expect(update).toMatchObject({ status: 'done', message: '2 Dateien eingelesen' })
    expect(next.downloads).toEqual([`${H}/W261201/PL3/V40/DATANORM.001`, `${H}/W261201/PL3/V40/DATPREIS.002`])
    expect(await getArticle(ctx, { supplierId: holter.id, articleNo: 'H-1' })).toMatchObject({ catalogPriceCents: 2590 })
    expect(await getArticle(ctx, { supplierId: holter.id, articleNo: 'H-2' })).toMatchObject({ catalogPriceCents: 350 })
    // Änderungsdatei nimmt keine Artikel weg
    expect((await getSupplier(ctx, holter.id)).articleCount).toBe(3)

    const supplier = await getSupplier(ctx, holter.id)
    expect(supplier.lastFetch).toMatchObject({ status: 'done', message: '2 Dateien eingelesen', trigger: 'manual' })
    expect((await listFetchRuns(ctx, holter.id)).items).toHaveLength(3)
  })

  it('IMPEX: findet die Dateien auf der Download-Seite', async () => {
    const impex = await createSupplier(ctx, { name: 'IMPEX' })
    await updateSupplier(ctx, impex.id, { source: 'impex' })
    const base = 'https://www.impex.at/wp-content/uploads/2026/12'
    const zip = (text: string) => zipSync({ 'DATANORM.001': ascii(text) })
    const web = fakeWeb({
      'https://www.impex.at/downloads/': {
        body: `<a href="${base}/Aenderungen-per-03.12.2026.zip">Änderungen</a> <a href="${base}/Artikelstamm-per-03.12.2026.zip">Stamm</a>`,
      },
      [`${base}/Artikelstamm-per-03.12.2026.zip`]: { body: zip(FULL), etag: '"a"' },
      [`${base}/Aenderungen-per-03.12.2026.zip`]: { body: zip(MAINT), etag: '"b"' },
    })
    const run = await startSupplierFetch(ctx, impex.id, { trigger: 'manual', fetch: web.fetcher }, { wait: true })
    expect(run).toMatchObject({ status: 'done', message: '1 Datei eingelesen' })
    expect(run.files[0]!.name).toBe('IMPEX Artikelstamm-per-03.12.2026.zip')
  })

  it('Hargassner: Geräte als Artikelstamm, Ersatzteile dazu', async () => {
    const harg = await createSupplier(ctx, { name: 'Hargassner' })
    await updateSupplier(ctx, harg.id, { source: 'hargassner' })
    const base = 'https://downloads.hargassner.at/preisliste-2026'
    const vk = [header('Preisliste 2026'), 'A;N;VK-1;00;Kessel;;1;0;Stk;990000;R1;S1; ;'].join('\r\n')
    const et = [header('Ersatzteile 2026'), 'A;N;ET-1;00;Dichtung;;1;0;Stk;990;R2;S1; ;'].join('\r\n')
    const web = fakeWeb({
      [`${base}/VK-DATANORM_2026.zip`]: { body: zipSync({ 'VK.001': ascii(vk) }), etag: '"vk"' },
      [`${base}/ET-DATANORM_2026.zip`]: { body: zipSync({ 'ET.001': ascii(et) }), etag: '"et"' },
    })
    expect(await startSupplierFetch(ctx, harg.id, { trigger: 'manual', fetch: web.fetcher }, { wait: true })).toMatchObject({
      status: 'done',
      message: '2 Dateien eingelesen',
    })
    expect((await getSupplier(ctx, harg.id)).articleCount).toBe(2)
  })

  it('meldet Fehler verständlich und versucht es beim nächsten Mal wieder', async () => {
    const s = await createSupplier(ctx, { name: 'IMPEX kaputt' })
    await updateSupplier(ctx, s.id, { source: 'impex' })
    const run = await startSupplierFetch(ctx, s.id, { trigger: 'manual', fetch: fakeWeb({}).fetcher }, { wait: true })
    expect(run).toMatchObject({ status: 'failed', message: expect.stringContaining('404') })
  })

  it('prüft die Einstellungen: täglich nur mit Quelle, nur Administratoren', async () => {
    const s = await createSupplier(ctx, { name: 'Ohne Quelle' })
    await expect(updateSupplier(ctx, s.id, { autoFetch: true })).rejects.toMatchObject({ code: 'validation_error' })
    await expect(startSupplierFetch(ctx, s.id, { trigger: 'manual' })).rejects.toMatchObject({ code: 'validation_error' })
    const agent = { ...ctx, actor: { kind: 'agent' as const, role: 'admin' as const } }
    await expect(updateSupplier(agent, s.id, { source: 'impex' })).rejects.toMatchObject({ code: 'forbidden' })
    const user = { ...ctx, actor: { kind: 'user' as const, role: 'user' as const } }
    await expect(updateSupplier(user, s.id, { source: 'impex' })).rejects.toMatchObject({ code: 'forbidden' })
    // Quelle weg → täglich aus
    await updateSupplier(ctx, s.id, { source: 'impex', autoFetch: true })
    expect(await updateSupplier(ctx, s.id, { source: null })).toMatchObject({ source: null, autoFetch: false })
  })

  it('Login-Test: sagt ehrlich, wenn es (noch) nichts zu testen gibt', async () => {
    const gc = await createSupplier(ctx, { name: 'GC Test' })
    await setSupplierAccount(ctx, gc.id, { username: 'u', password: 'p' })
    expect(await testSupplierLogin(ctx, gc.id, {})).toMatchObject({
      result: 'unsupported',
      message: expect.stringContaining('Portal-Adapter'),
    })
    await updateSupplier(ctx, gc.id, { source: 'impex' })
    expect(await testSupplierLogin(ctx, gc.id, {})).toMatchObject({
      result: 'unsupported',
      message: expect.stringContaining('keinen Login'),
    })
  })

  it('täglicher Lauf: ab der eingestellten Stunde einmal pro Tag', async () => {
    const t2 = await createTestApp()
    let now = new Date('2026-12-12T03:00:00Z') // 04:00 Wien
    const c: ServiceContext = { ...t2.ctx, now: () => now }
    const s = await createSupplier(c, { name: 'Hargassner' })
    await updateSupplier(c, s.id, { source: 'hargassner', autoFetch: true })
    const base = 'https://downloads.hargassner.at/preisliste-2026'
    const vk = [header('Preisliste 2026'), 'A;N;VK-1;00;Kessel;;1;0;Stk;990000;R1;S1; ;'].join('\r\n')
    const web = fakeWeb({ [`${base}/VK-DATANORM_2026.zip`]: { body: zipSync({ 'VK.001': ascii(vk) }), etag: '"vk"' } })
    const schedule = startFetchSchedule(c, { hour: 5, intervalMs: 3_600_000, fetch: web.fetcher })
    try {
      await schedule.tick()
      expect((await listFetchRuns(c, s.id)).items).toHaveLength(0)
      now = new Date('2026-12-12T05:00:00Z') // 06:00 Wien
      await schedule.tick()
      await schedule.tick()
      const runs = (await listFetchRuns(c, s.id)).items
      expect(runs).toHaveLength(1)
      expect(runs[0]).toMatchObject({ trigger: 'schedule', status: 'done', message: '1 Datei eingelesen' })
    } finally {
      schedule.stop()
      await t2.close()
    }
  })

  it('über REST: Quellen, Abruf starten, Login-Test', async () => {
    const admin = api(t.app, await signIn(t, 'admin@example.com', 'admin'))
    const sources = (await (await admin('GET', '/api/supplier-sources')).json()) as { items: { id: string }[] }
    expect(sources.items.map((s) => s.id)).toEqual(['holter', 'impex', 'hargassner', 'weinmann-schanz'])
    const s = (await (await admin('POST', '/api/suppliers', { name: 'REST' })).json()) as { id: string }
    expect((await admin('PATCH', `/api/suppliers/${s.id}`, { source: 'nope' })).status).toBe(422)
    expect((await admin('POST', `/api/suppliers/${s.id}/fetch`)).status).toBe(422)
    expect((await admin('POST', `/api/suppliers/${s.id}/account/test`, {})).status).toBe(200)
    expect((await admin('GET', `/api/suppliers/${s.id}/fetch-runs`)).status).toBe(200)
  })
})
