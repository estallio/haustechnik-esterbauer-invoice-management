// Supplier catalogs: Datanorm import (ZIP and single file, full and changes), search, long texts, discount groups,
// purchase prices and the price comparison across suppliers.
import { zipSync } from 'fflate'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDocument } from '../src/services/documents.ts'
import {
  articlePosition,
  comparePrices,
  createSupplier,
  deleteSupplier,
  getArticle,
  getSupplier,
  listCatalogImports,
  parseDiscountGroupsText,
  searchArticles,
  setDiscountGroups,
  startCatalogImport,
  updateSupplier,
  waitForCatalogImport,
} from '../src/services/catalog.ts'
import { catalogImports } from '../src/db/schema/index.ts'
import { articleLine } from '../src/mcp/tools/catalog.ts'
import { ServiceError } from '../src/services/errors.ts'
import { failInterrupted } from '../src/services/supplierFetch.ts'
import { TEST_ORIGIN, api, createTestApp, signIn } from './helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

async function serviceError(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(ServiceError)
  return error as ServiceError
}

/** Datanorm files are CP850: encode the few umlauts the tests use. */
function cp850(text: string): Uint8Array {
  const map: Record<string, number> = { ä: 0x84, ö: 0x94, ü: 0x81, Ä: 0x8e, Ö: 0x99, Ü: 0x9a, ß: 0xe1 }
  return Uint8Array.from([...text].map((ch) => map[ch] ?? ch.charCodeAt(0)))
}

const header = (info: string) => `V 171126${info.padEnd(115)}04EUR`

const FULL = [
  header('Artikelstamm per 17.11.2026'),
  'A;N;A-100;00;Kugelhahn 1/2" Messing;mit Flügelgriff;1;0;Stk;2490;R10;S18; ;',
  'B;N;A-100;KUGELHAHN; ; ;0;0;0;4001234567890; ;70;0;0; ; ;',
  'A;N;A-200;40;Thermostatkopf;weiß;1;0;Stk;3990;R20;H10;T1;',
  'B;N;A-200;THERMO; ; ;0;0;0;4001234567891; ;320;0;0; ; ;',
  'T;N;T1;;1;;Thermostatkopf mit Nullstellung;2;;Fühler eingebaut;',
  'A;N;A-300;00;Rohrschelle 1";;1;2;Stk;12345;R10;S18; ;',
  'B;N;A-300;; ; ;0;0;0; ; ;70;0;0; ; ;',
  'Z;N;A-300;1;1;3;Aktionspreis;2;9900;01.06.26;31.12.26;',
  'A;N;A-400;00;Nettoartikel;;2;0;Stk;1000;R99;S18; ;',
  'B;N;A-400;; ; ;0;0;0; ; ;70;0;0; ; ;',
].join('\r\n')

const GROUPS = ['S;;S18;Installation;;;', 'S;;S18;;70;Armaturen;', 'S;;H10;;320;Thermostate;'].join('\r\n')

const CHANGES = [
  header('Aenderungen per 24.11.2026'),
  'A;A;A-100;00;Kugelhahn 1/2" Messing;mit Flügelgriff;1;0;Stk;2590;R10;S18; ;',
  'B;A;A-100;KUGELHAHN; ; ;0;0;0;4001234567890; ;70;0;0; ; ;',
  'A;L;A-400;;;;;;;;;;;',
  'A;N;A-500;00;Neu im Sortiment;;1;0;Stk;500;R10;S18; ;',
  'B;N;A-500;; ; ;0;0;0; ; ;70;0;0; ; ;',
  'Z;L;A-300;1;1;3;Aktionspreis;2;0;;;',
].join('\r\n')

const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, cp850(text)])))

describe('Kataloge', () => {
  let t: T
  let impex: string
  let holter: string

  beforeAll(async () => {
    t = await createTestApp()
    t.ctx.now = () => new Date('2026-12-02T10:00:00Z')
    impex = (await createSupplier(t.ctx, { name: 'IMPEX' })).id
    holter = (await createSupplier(t.ctx, { name: 'Holter' })).id
  })
  afterAll(() => t.close())

  it('legt Lieferanten an (Name eindeutig)', async () => {
    expect((await serviceError(createSupplier(t.ctx, { name: 'IMPEX' }))).code).toBe('conflict')
    expect((await updateSupplier(t.ctx, impex, { notes: 'Steyr' })).notes).toBe('Steyr')
  })

  it('importiert einen Artikelstamm als ZIP (Datanorm + Warengruppen)', async () => {
    const started = await startCatalogImport(t.ctx, {
      supplierId: impex,
      fileName: 'Artikelstamm-per-17.11.2026.zip',
      data: zip({ 'Datanorm.001': FULL, 'datanorm.wrg': GROUPS }),
    })
    expect(started.status).toBe('running')
    const done = await waitForCatalogImport(t.ctx, started.id)
    expect(done).toMatchObject({
      status: 'done',
      mode: 'full',
      catalogDate: '2026-11-17',
      info: 'Artikelstamm per 17.11.2026',
      stats: { articles: 4, deleted: 0, texts: 1, promos: 1, groups: 3, errors: 0 },
      errors: [],
    })
    const supplier = await getSupplier(t.ctx, impex)
    expect(supplier.articleCount).toBe(4)
    expect(supplier.lastImport?.id).toBe(done.id)
  })

  it('sucht über Text, Artikelnummer und EAN (alle Wörter)', async () => {
    const byText = await searchArticles(t.ctx, { q: 'kugelhahn messing' })
    expect(byText.items.map((a) => a.articleNo)).toEqual(['A-100'])
    expect(byText.items[0]).toMatchObject({
      supplierName: 'IMPEX',
      shortText2: 'mit Flügelgriff',
      unit: 'PIECES',
      catalogPriceCents: 2490,
      listPriceCents: 2490,
      discountPercent: null,
      purchasePriceCents: null,
      groupName: 'Armaturen',
    })
    expect((await searchArticles(t.ctx, { q: '4001234567891' })).items.map((a) => a.articleNo)).toEqual(['A-200'])
    expect((await searchArticles(t.ctx, { q: 'a-3' })).items.map((a) => a.articleNo)).toEqual(['A-300'])
    expect((await searchArticles(t.ctx, { q: 'kugelhahn', supplierId: holter })).items).toEqual([])
    const page = await searchArticles(t.ctx, { q: 'a-', limit: 2 })
    expect(page.items).toHaveLength(2)
    expect(page.hasMore).toBe(true)
  })

  it('liefert Langtext, Preiseinheit und Aktionspreis', async () => {
    const thermo = await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' })
    expect(thermo.longText).toBe('Thermostatkopf mit Nullstellung\nFühler eingebaut')
    expect(thermo.groupName).toBe('Thermostate')
    const clamp = await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-300' })
    // 123,45 € für 100 Stück → 1,23 € je Stück; Aktion 99,00 € je 100 → 0,99 €
    expect(clamp).toMatchObject({ catalogPriceCents: 123, promo: { priceCents: 99, active: true, validTo: '2026-12-31' } })
    const net = await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-400' })
    expect(net).toMatchObject({ priceKind: 'net', listPriceCents: null, purchasePriceCents: 1000 })
    expect((await serviceError(getArticle(t.ctx, { supplierId: impex, articleNo: 'X' }))).code).toBe('not_found')
  })

  it('rechnet mit den Rabattgruppen den Einkaufspreis', async () => {
    const groups = await setDiscountGroups(t.ctx, impex, { text: 'Rabattgruppe;Rabatt;Bezeichnung\nR10;35,5;Armaturen\nR20\t40 %' })
    expect(groups.items).toEqual([
      { discountGroup: 'R10', percent: 35.5, label: 'Armaturen' },
      { discountGroup: 'R20', percent: 40, label: '' },
    ])
    const article = await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' })
    expect(article).toMatchObject({ discountPercent: 35.5, purchasePriceCents: 1606 }) // 24,90 € − 35,5 %
    expect((await getSupplier(t.ctx, impex)).discountGroupCount).toBe(2)

    const replaced = await setDiscountGroups(t.ctx, impex, { groups: [{ discountGroup: 'R10', percent: 30 }], replace: true })
    expect(replaced.items.map((g) => g.discountGroup)).toEqual(['R10'])
    await setDiscountGroups(t.ctx, impex, { groups: [{ discountGroup: 'R20', percent: 40 }] })
  })

  it('meldet unlesbare Rabattzeilen', () => {
    expect(() => parseDiscountGroupsText('R10;35\nR20;viel')).toThrow('Zeile 2')
    expect(() => parseDiscountGroupsText('R10;135')).toThrow('ungültig')
    expect(parseDiscountGroupsText('R10 12.5')).toEqual([{ discountGroup: 'R10', percent: 12.5, label: '' }])
  })

  it('vergleicht Preise über die EAN und markiert den günstigsten Händler', async () => {
    const holterFile = [
      header('Artikelstamm per 20.11.2026'),
      'A;N;H-1;00;Kugelhahn 1/2 Zoll;;1;0;Stk;2600;K1;A;  ;',
      'B;N;H-1;; ; ;0;0;0;4001234567890; ;1;0;0; ; ;',
    ].join('\n')
    const done = await startCatalogImport(t.ctx, { supplierId: holter, fileName: 'holter.001', data: cp850(holterFile) }, { wait: true })
    expect(done.status).toBe('done')
    await setDiscountGroups(t.ctx, holter, { groups: [{ discountGroup: 'K1', percent: 40 }] })

    const comparison = await comparePrices(t.ctx, { supplierId: impex, articleNo: 'A-100' })
    expect(comparison.ean).toBe('4001234567890')
    expect(comparison.offers.map((o) => [o.supplierName, o.purchasePriceCents])).toEqual([
      ['Holter', 1560], // 26,00 € − 40 %
      ['IMPEX', 1743], // 24,90 € − 30 %
    ])
    expect(comparison.cheapestIndex).toBe(0)

    const single = await comparePrices(t.ctx, { supplierId: impex, articleNo: 'A-300' })
    expect(single).toMatchObject({ ean: null, cheapestIndex: 0 })
    expect(single.offers).toHaveLength(1)
  })

  it('baut Positionen aus Katalogartikeln (Preisarten, Preisherkunft, Marge) und speichert sie im Beleg', async () => {
    // A-100: Liste 24,90 €, Rabattgruppe R10 = 30 % → EK 17,43 €
    const list = await articlePosition(t.ctx, { supplierId: impex, articleNo: 'A-100' })
    expect(list.position).toMatchObject({
      title: 'Kugelhahn 1/2" Messing',
      text: 'mit Flügelgriff',
      quantity: 1,
      unit: 'PIECES',
      unitPriceCents: 2490,
      discountPercent: 0,
      priceSource: {
        supplierName: 'IMPEX',
        articleNo: 'A-100',
        listPriceCents: 2490,
        purchasePriceCents: 1743,
        origin: 'catalog',
        date: '2026-11-17',
      },
    })
    expect(list.margin).toMatchObject({ marginCents: 747, marginPercent: 30 })
    const visible = await articlePosition(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
      quantity: 3,
      pricing: { mode: 'visibleDiscount', percent: 10 },
    })
    expect(visible.position).toMatchObject({ quantity: 3, unitPriceCents: 2490, discountPercent: 10 })
    const markup = await articlePosition(t.ctx, { supplierId: impex, articleNo: 'A-100', pricing: { mode: 'markup', percent: 20 } })
    expect(markup.position.unitPriceCents).toBe(2092)
    const net = await serviceError(articlePosition(t.ctx, { supplierId: impex, articleNo: 'A-400', pricing: { mode: 'list' } }))
    expect(net.message).toContain('keinen Listenpreis')

    const cheap = await articlePosition(t.ctx, { supplierId: impex, articleNo: 'A-100', pricing: { mode: 'custom', unitPriceCents: 1500 } })
    const offer = await createDocument(t.ctx, {
      type: 'OFFER',
      customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
      items: [list.position, cheap.position],
    })
    expect(offer.document.items[0]).toMatchObject({ priceSource: { purchasePriceCents: 1743 } })
    expect(offer.checks.filter((c) => c.code === 'BELOW_PURCHASE_PRICE').map((c) => c.path)).toEqual([['items', 1, 'unitPriceCents']])
  })

  it('importiert eine Änderungsdatei (ändern, löschen, neu, Aktion entfernt)', async () => {
    const done = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'Aenderungen-per-24.11.2026.zip', data: zip({ 'Datanorm.001': CHANGES }) },
      { wait: true },
    )
    expect(done).toMatchObject({ status: 'done', mode: 'changes', stats: { articles: 2, deleted: 1, promos: 1 } })
    expect((await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' })).catalogPriceCents).toBe(2590)
    expect((await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-400' })).deleted).toBe(true)
    expect((await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-300' })).promo).toBeNull()
    expect((await searchArticles(t.ctx, { q: 'nettoartikel' })).items).toEqual([])
    expect((await getSupplier(t.ctx, impex)).articleCount).toBe(4) // A-100, A-200, A-300, A-500
  })

  it('markiert beim Vollimport fehlende Artikel als gelöscht – nicht bei offensichtlich unvollständigen Dateien', async () => {
    const tooSmall = [header('Artikelstamm per 01.12.2026'), 'A;N;A-100;00;Kugelhahn;;1;0;Stk;2590;R10;S18; ;'].join('\n')
    const guarded = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'stamm.001', data: cp850(tooSmall), mode: 'full' },
      { wait: true },
    )
    expect(guarded.stats?.deleted).toBe(0)
    expect(guarded.errors[0]).toContain('NICHT als gelöscht markiert')

    const complete = [
      header('Artikelstamm per 01.12.2026'),
      'A;N;A-100;00;Kugelhahn;;1;0;Stk;2590;R10;S18; ;',
      'A;N;A-200;00;Thermostatkopf;;1;0;Stk;3990;R20;H10; ;',
      'A;N;A-500;00;Neu im Sortiment;;1;0;Stk;500;R10;S18; ;',
    ].join('\n')
    const full = await startCatalogImport(t.ctx, { supplierId: impex, fileName: 'stamm.001', data: cp850(complete) }, { wait: true })
    expect(full).toMatchObject({ status: 'done', mode: 'full', stats: { articles: 3, deleted: 1 } })
    expect((await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-300' })).deleted).toBe(true)
  })

  it('importiert Rabatt- und Preisdateien (R- und P-Sätze) als Konditionen', async () => {
    const before = (await getSupplier(t.ctx, impex)).articleCount
    // Rabattliste wie `Datanorm.rab`: vollständige Liste → ersetzt die bisherigen Gruppen (R20 fällt weg)
    const rab = [header('Rabattliste per 02.12.2026'), 'R;;R10;1;2000;Armaturen;', 'R;;R30;1;1000;Werkzeug;', '\u001a'].join('\r\n')
    const discounts = await startCatalogImport(t.ctx, { supplierId: impex, fileName: 'Datanorm.rab', data: cp850(rab) }, { wait: true })
    expect(discounts).toMatchObject({ status: 'done', mode: 'full', stats: { articles: 0, deleted: 0, discountGroups: 2 }, errors: [] })
    const supplier = await getSupplier(t.ctx, impex)
    expect(supplier).toMatchObject({ articleCount: before, discountGroupCount: 2 })
    expect(await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' })).toMatchObject({
      discountPercent: 20,
      netPriceCents: null,
      purchasePriceCents: 2072,
    })
    expect(await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' })).toMatchObject({
      discountPercent: null,
      purchasePriceCents: null,
    })

    // Nettopreise wie `Datpreis.001`: gehen vor dem Rabatt; auch für Artikel, die (noch) nicht im Katalog sind
    const net = [
      header('Nettopreise per 02.12.2026'),
      `P;A;A-100;2;1800;${';'.repeat(24)}`,
      `P;A;X-999;2;500;;;;;;;A-500;2;450;;;;;;;${';'.repeat(9)}`,
    ].join('\r\n')
    const netImport = await startCatalogImport(t.ctx, { supplierId: impex, fileName: 'Datpreis.001', data: cp850(net) }, { wait: true })
    expect(netImport).toMatchObject({ status: 'done', stats: { netPrices: 3, articles: 0, deleted: 0 }, errors: [] })
    expect(await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' })).toMatchObject({
      discountPercent: 20,
      netPriceCents: 1800,
      purchasePriceCents: 1800,
    })

    // Listenpreise (Preiskennzeichen 1) ändern den Katalogpreis vorhandener Artikel
    const list = [
      header('Preisaenderung per 02.12.2026'),
      `P;A;A-200;1;4200;0;R10;${';'.repeat(22)}`,
      `P;A;GIBTSNICHT;1;100;${';'.repeat(24)}`,
    ].join('\r\n')
    const listImport = await startCatalogImport(t.ctx, { supplierId: impex, fileName: 'DATPREIS.002', data: cp850(list) }, { wait: true })
    expect(listImport).toMatchObject({ status: 'done', stats: { listPrices: 1, netPrices: 0 } })
    expect(await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' })).toMatchObject({
      catalogPriceCents: 4200,
      listPriceCents: 4200,
      discountGroup: 'R10',
    })

    // Neue Nettopreisliste ersetzt die alte – außer sie ist offensichtlich nur ein Teil
    const partial = [header('Nettopreise per 03.12.2026'), `P;A;A-500;2;440;${';'.repeat(24)}`].join('\r\n')
    const guarded = await startCatalogImport(t.ctx, { supplierId: impex, fileName: 'Datpreis.001', data: cp850(partial) }, { wait: true })
    expect(guarded.errors[0]).toContain('NICHT entfernt')
    expect((await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' })).netPriceCents).toBe(1800)
    const next = [header('Nettopreise per 04.12.2026'), `P;A;A-500;2;430;${';'.repeat(24)}`, `P;A;A-200;2;3000;${';'.repeat(24)}`].join(
      '\r\n',
    )
    await startCatalogImport(t.ctx, { supplierId: impex, fileName: 'Datpreis.001', data: cp850(next) }, { wait: true })
    expect(await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' })).toMatchObject({
      netPriceCents: null,
      purchasePriceCents: 2072,
    })
    expect(await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' })).toMatchObject({
      netPriceCents: 3000,
      purchasePriceCents: 3000,
    })
  })

  it('zeigt je Lieferant den Datenstand (Artikelstamm, Änderungen, Rabatte, Nettopreise)', async () => {
    const status = (await getSupplier(t.ctx, impex)).dataStatus
    expect(status.catalog).toMatchObject({ count: expect.any(Number), catalogDate: expect.any(String), importId: expect.any(String) })
    expect(status.discounts).toMatchObject({ fileName: expect.stringMatching(/\.rab$/i), importId: expect.any(String) })
    expect(status.netPrices).toMatchObject({ fileName: 'Datpreis.001', count: 2 })
    expect(status.netPriceCount).toBe(2)
    const empty = await createSupplier(t.ctx, { name: 'Ohne Daten' })
    expect(empty.dataStatus).toEqual({ catalog: null, changes: null, discounts: null, netPrices: null, netPriceCount: 0 })

    // Rabattgruppen später von Hand geändert: das ist dann der Stand
    await setDiscountGroups({ ...t.ctx, now: () => new Date('2026-12-05T08:00:00Z') }, impex, { text: 'R10;25' })
    expect((await getSupplier(t.ctx, impex)).dataStatus.discounts).toMatchObject({
      importId: null,
      fileName: null,
      importedAt: '2026-12-05T08:00:00.000Z',
    })
  })

  it('protokolliert fehlerhafte Dateien', async () => {
    const failed = await startCatalogImport(t.ctx, { supplierId: holter, fileName: 'leer.txt', data: cp850('nichts\n') }, { wait: true })
    expect(failed.status).toBe('failed')
    expect(failed.errors[0]).toContain('Keine Datanorm-Daten')
    const dn5 = await startCatalogImport(
      t.ctx,
      { supplierId: holter, fileName: 'x.001', data: cp850(`V 171126${'x'.padEnd(115)}05EUR\n`) },
      { wait: true },
    )
    expect(dn5.errors[0]).toContain('Datanorm-Version 05')
    const imports = await listCatalogImports(t.ctx, holter)
    expect(imports.items.map((i) => i.status)).toEqual(['failed', 'failed', 'done'])
  })

  it('erlaubt Agents nur das Lesen', async () => {
    const agent = { ...t.ctx, actor: { kind: 'agent' as const, role: 'user' as const } }
    expect((await serviceError(startCatalogImport(agent, { supplierId: impex, fileName: 'x', data: cp850(FULL) }))).code).toBe('forbidden')
    expect((await serviceError(setDiscountGroups(agent, impex, { groups: [] }))).code).toBe('forbidden')
    expect((await serviceError(createSupplier(agent, { name: 'X' }))).code).toBe('forbidden')
    expect((await searchArticles(agent, { q: 'kugelhahn' })).items.length).toBeGreaterThan(0)
  })

  it('löscht einen Lieferanten mit seinem Katalog', async () => {
    await deleteSupplier(t.ctx, holter)
    expect((await serviceError(getSupplier(t.ctx, holter))).code).toBe('not_found')
    const comparison = await comparePrices(t.ctx, { supplierId: impex, articleNo: 'A-100' })
    expect(comparison.offers.map((o) => o.supplierName)).toEqual(['IMPEX'])
  })
})

describe('Kataloge: Preise je 100/1000, Kodierung, Grenzen', () => {
  let t: T
  let count = 0
  const supplier = async () => (await createSupplier(t.ctx, { name: `Lieferant ${++count}` })).id
  const load = (supplierId: string, data: Uint8Array, extra: Partial<Parameters<typeof startCatalogImport>[1]> = {}) =>
    startCatalogImport(t.ctx, { supplierId, fileName: 'DATANORM.001', data, ...extra }, { wait: true })
  /** An article with EAN 4001234567890. */
  const article = (no: string, priceUnit: number, price: number, group = 'R10') => [
    `A;N;${no};00;Schraube;;1;${priceUnit};Stk;${price};${group};S18; ;`,
    `B;N;${no};; ; ;0;0;0;4001234567890; ;70;0;0; ; ;`,
  ]

  beforeAll(async () => {
    t = await createTestApp()
    t.ctx.now = () => new Date('2026-12-02T10:00:00Z')
  })
  afterAll(() => t.close())

  it('bietet Kleinteile je 1000 Stück mit dem genauen Preis an statt mit 0 Cent – überall gleich', async () => {
    const a = await supplier()
    await load(a, cp850([header('Artikelstamm'), ...article('S-1', 3, 450)].join('\n')))
    await setDiscountGroups(t.ctx, a, { text: 'R10;40' })
    const expected = { catalogUnit: '1000 Stk', unit: 'UNIT', unitQuantity: 1000, listPriceCents: 450, purchasePriceCents: 270 }
    const [found] = (await searchArticles(t.ctx, { q: 'S-1' })).items
    expect(found).toMatchObject(expected)
    expect(await getArticle(t.ctx, { supplierId: a, articleNo: 'S-1' })).toMatchObject(expected)
    expect(articleLine(found!)).toContain('je 1000 Stk')
    const { position, margin } = await articlePosition(t.ctx, {
      supplierId: a,
      articleNo: 'S-1',
      quantity: 2,
      pricing: { mode: 'markup', percent: 50 },
    })
    expect(position).toMatchObject({
      text: 'Einheit: 1000 Stk',
      unit: 'UNIT',
      quantity: 2,
      unitPriceCents: 405,
      priceSource: { unitQuantity: 1000, purchasePriceCents: 270 },
    })
    expect(margin).toMatchObject({ marginCents: 135 })
    // The unit survives saving
    const offer = await createDocument(t.ctx, { type: 'OFFER', customer: { name: 'Max', address: 'Linz' }, items: [position] })
    expect(offer.document.items[0]).toMatchObject({ priceSource: { unitQuantity: 1000 } })
  })

  it('vergleicht genau je Stück, auch zwischen Preisen je 1, 100 und 1000', async () => {
    const [a, b, c] = [await supplier(), await supplier(), await supplier()]
    await load(a, cp850([header('Artikelstamm'), ...article('V-1', 0, 1)].join('\n').replaceAll('4001234567890', '4001234567000')))
    await load(b, cp850([header('Artikelstamm'), ...article('V-2', 2, 96)].join('\n').replaceAll('4001234567890', '4001234567000')))
    await load(c, cp850([header('Artikelstamm'), ...article('V-3', 3, 955)].join('\n').replaceAll('4001234567890', '4001234567000')))
    for (const id of [a, b, c]) await setDiscountGroups(t.ctx, id, { text: 'R10;0' })
    const { offers, cheapestIndex } = await comparePrices(t.ctx, { supplierId: a, articleNo: 'V-1' })
    // 0,955 ct, 0,96 ct, 1 ct je Stück
    expect(offers.map((o) => [o.articleNo, o.purchasePriceCents, o.catalogUnit])).toEqual([
      ['V-3', 955, '1000 Stk'],
      ['V-2', 96, '100 Stk'],
      ['V-1', 1, 'Stk'],
    ])
    expect(cheapestIndex).toBe(0)
  })

  it('behandelt einen Listenpreis von 0 als unbekannt, nicht als günstigsten', async () => {
    const [a, b] = [await supplier(), await supplier()]
    const swap = (text: string) => text.replaceAll('4001234567890', '4001234567001')
    await load(a, cp850(swap([header('Artikelstamm'), ...article('N-1', 0, 0)].join('\n'))))
    await load(b, cp850(swap([header('Artikelstamm'), ...article('N-2', 0, 900)].join('\n'))))
    for (const id of [a, b]) await setDiscountGroups(t.ctx, id, { text: 'R10;10' })
    const { offers, cheapestIndex } = await comparePrices(t.ctx, { supplierId: a, articleNo: 'N-1' })
    expect(offers.map((o) => [o.articleNo, o.listPriceCents, o.purchasePriceCents])).toEqual([
      ['N-2', 900, 810],
      ['N-1', null, null],
    ])
    expect(cheapestIndex).toBe(0)
    expect(articleLine(offers[1]!)).toContain('Preis unbekannt')
    expect((await serviceError(articlePosition(t.ctx, { supplierId: a, articleNo: 'N-1' }))).message).toContain('kein Preis bekannt')
  })

  it('erkennt die Kodierung auch, wenn der erste Umlaut weit hinten steht', async () => {
    const plain = Array.from({ length: 3000 }, (_, i) => `A;N;K-${i};00;Rohr;;1;0;Stk;100;R10;S18; ;`)
    const text = [header('Artikelstamm'), ...plain, 'A;N;K-X;00;Kühlgerät groß;;1;0;Stk;100;R10;S18; ;'].join('\n')
    const latin1 = Uint8Array.from([...text].map((ch) => ch.charCodeAt(0)))
    const first = latin1.findIndex((byte) => byte >= 0x80)
    expect(first).toBeGreaterThan(100_000)
    async function* split(bytes: Uint8Array, at: number) {
      yield bytes.subarray(0, at)
      yield bytes.subarray(at)
    }
    const sources = [
      latin1,
      split(latin1, first + 1),
      new TextEncoder().encode(text),
      split(new TextEncoder().encode(text), first + 1),
      cp850(text),
    ]
    for (const data of sources) {
      const id = await supplier()
      expect(await startCatalogImport(t.ctx, { supplierId: id, fileName: 'k.001', data }, { wait: true })).toMatchObject({ status: 'done' })
      expect((await getArticle(t.ctx, { supplierId: id, articleNo: 'K-X' })).shortText1).toBe('Kühlgerät groß')
    }
  })

  it('bricht eine ZIP-Bombe ab, ohne den Server anzuhalten', async () => {
    const id = await supplier()
    // 30 MB of articles in about 100 KB
    const line = 'A;N;Z-1;00;Bombe;;1;0;Stk;100;R10;S18; ;\n'
    const bomb = zipSync({ 'DATANORM.001': cp850(line.repeat((30 * 1024 ** 2) / line.length)) })
    expect(bomb.length).toBeLessThan(500_000)
    let turns = 0
    const timer = setInterval(() => turns++, 1)
    const failed = await load(id, bomb, { maxInflatedBytes: 20 * 1024 ** 2 })
    clearInterval(timer)
    expect(failed).toMatchObject({ status: 'failed', errors: [expect.stringContaining('entpackt zu groß (über 20 MB)')] })
    expect(turns).toBeGreaterThan(3)
    expect((await getSupplier(t.ctx, id)).articleCount).toBe(0)

    // One endless line: skipped, the rest of the ZIP is read; other files in the ZIP do not matter
    const endless = zipSync({
      'preisliste.pdf': cp850(`%PDF${'x'.repeat(200_000)}`),
      'DATANORM.001': cp850([header('Artikelstamm'), `A;N;L-1;00;${'x'.repeat(5 * 1024 ** 2)}`, ...article('L-2', 0, 100)].join('\n')),
    })
    expect(await load(id, endless)).toMatchObject({ status: 'done', stats: { articles: 1, errors: 1 } })
  })

  it('liest Dateien mit NUL-Zeichen und winzigem ersten Stück', async () => {
    const id = await supplier()
    const data = zip({ 'DATANORM.001': [header('Artikelstamm'), 'A;N;NUL-1;00;Rohr\u0000;;1;0;Stk;100;R10;S18; ;'].join('\n') })
    async function* tiny() {
      yield data.subarray(0, 1)
      yield data.subarray(1, 3)
      yield data.subarray(3)
    }
    expect(await startCatalogImport(t.ctx, { supplierId: id, fileName: 'a\u0000.zip', data: tiny() }, { wait: true })).toMatchObject({
      status: 'done',
      fileName: 'a.zip',
    })
    expect((await getArticle(t.ctx, { supplierId: id, articleNo: 'NUL-1' })).shortText1).toBe('Rohr')
  })

  it('lässt von zwei gleichzeitigen Importen nur einen zu', async () => {
    const id = await supplier()
    const data = cp850([header('Artikelstamm'), ...article('G-1', 0, 100)].join('\n'))
    const results = await Promise.allSettled([load(id, data), load(id, data)])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(rejected.reason).toMatchObject({ code: 'conflict', message: 'Für diesen Lieferanten läuft bereits ein Import.' })
  })

  it('setzt beim Serverstart abgebrochene Importe auf fehlgeschlagen', async () => {
    const id = await supplier()
    await t.ctx.db.insert(catalogImports).values({ id: 'haengt', supplierId: id, fileName: 'x.001', startedAt: t.ctx.now!() })
    expect((await serviceError(load(id, cp850(FULL)))).code).toBe('conflict')
    await failInterrupted(t.ctx)
    expect((await getSupplier(t.ctx, id)).lastImport).toMatchObject({ status: 'failed', errors: [expect.stringContaining('Abgebrochen')] })
    expect(await load(id, cp850(FULL))).toMatchObject({ status: 'done' })
  })

  it('meldet, wie viele Rabattgruppen, Nettopreise und Artikel weggefallen sind', async () => {
    const id = await supplier()
    const net = (...nos: string[]) => cp850([header('Nettopreise'), ...nos.map((no) => `P;A;${no};2;100;${';'.repeat(24)}`)].join('\n'))
    const rab = (...groups: string[]) => cp850([header('Rabatte'), ...groups.map((g) => `R;;${g};1;2000;;`)].join('\n'))
    const stock = (...nos: string[]) => cp850([header('Artikelstamm'), ...nos.flatMap((no) => article(no, 0, 100))].join('\n'))
    expect((await load(id, net('1', '2', '3', '4'))).stats).toMatchObject({ netPrices: 4, netPricesRemoved: 0 })
    expect((await load(id, net('1', '2'))).stats).toMatchObject({ netPrices: 2, netPricesRemoved: 2 })
    await load(id, rab('A', 'B', 'C'))
    expect((await load(id, rab('A', 'B'))).stats).toMatchObject({ discountGroups: 2, discountGroupsRemoved: 1 })
    await load(id, stock('1', '2', '3'))
    expect((await load(id, stock('1', '2'))).stats).toMatchObject({ articles: 2, deleted: 1 })
  })
})

describe('Kataloge über REST', () => {
  let t: T
  let cookie: string

  beforeAll(async () => {
    t = await createTestApp({ bodyLimits: { catalog: 64 * 1024 } })
    cookie = await signIn(t)
  })
  afterAll(() => t.close())

  it('Lieferant anlegen, Katalog hochladen, suchen, vergleichen', async () => {
    const call = api(t.app, cookie)
    const created = await call('POST', '/api/suppliers', { name: 'GC-Gruppe' })
    expect(created.status).toBe(201)
    const supplier = (await created.json()) as { id: string }

    const form = new FormData()
    form.append('file', new File([zip({ 'Datanorm.001': FULL, 'datanorm.wrg': GROUPS })], 'gc.zip', { type: 'application/zip' }))
    const upload = await t.app.request(`/api/suppliers/${supplier.id}/catalog-imports`, {
      method: 'POST',
      headers: { cookie, origin: TEST_ORIGIN },
      body: form,
    })
    expect(upload.status).toBe(202)
    const started = (await upload.json()) as { id: string; status: string }
    expect(started.status).toBe('running')
    expect((await waitForCatalogImport(t.ctx, started.id)).status).toBe('done')
    const status = (await (await call('GET', `/api/catalog/imports/${started.id}`)).json()) as { stats: { articles: number } }
    expect(status.stats.articles).toBe(4)

    const groups = await call('PUT', `/api/suppliers/${supplier.id}/discount-groups`, { text: 'R10;20' })
    expect(groups.status).toBe(200)

    const search = (await (await call('GET', '/api/catalog/articles?q=kugelhahn')).json()) as {
      items: { articleNo: string; purchasePriceCents: number }[]
    }
    expect(search.items).toEqual([expect.objectContaining({ articleNo: 'A-100', purchasePriceCents: 1992 })])
    const article = (await (await call('GET', `/api/catalog/article?supplierId=${supplier.id}&articleNo=A-200`)).json()) as {
      longText: string
    }
    expect(article.longText).toContain('Nullstellung')
    const compare = await call('GET', `/api/catalog/compare?supplierId=${supplier.id}&articleNo=A-100`)
    expect(compare.status).toBe(200)
    expect((await call('GET', '/api/catalog/articles?q=x')).status).toBe(422)
    const list = (await (await call('GET', '/api/suppliers')).json()) as { items: { articleCount: number }[] }
    expect(list.items[0]!.articleCount).toBe(4)
  })

  it('weist zu große Katalogdateien ab', async () => {
    const created = (await (await api(t.app, cookie)('POST', '/api/suppliers', { name: 'Groß' })).json()) as { id: string }
    const form = new FormData()
    form.append('file', new File([new Uint8Array(600 * 1024)], 'gross.001'))
    const res = await t.app.request(`/api/suppliers/${created.id}/catalog-imports`, {
      method: 'POST',
      headers: { cookie, origin: TEST_ORIGIN },
      body: form,
    })
    expect(res.status).toBe(413)
  })
})
