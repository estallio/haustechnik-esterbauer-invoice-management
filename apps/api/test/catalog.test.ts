// Supplier catalogs: Datanorm import (ZIP and single file, full and changes), search, long texts, discount groups,
// purchase prices and the price comparison across suppliers.
import { zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDocument } from '../src/services/documents.ts';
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
} from '../src/services/catalog.ts';
import { ServiceError } from '../src/services/errors.ts';
import { TEST_ORIGIN, api, createTestApp, signIn } from './helpers.ts';

type T = Awaited<ReturnType<typeof createTestApp>>;

async function serviceError(promise: Promise<unknown>): Promise<ServiceError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ServiceError);
  return error as ServiceError;
}

/** Datanorm files are CP850: encode the few umlauts the tests use. */
function cp850(text: string): Uint8Array {
  const map: Record<string, number> = {
    ä: 0x84,
    ö: 0x94,
    ü: 0x81,
    Ä: 0x8e,
    Ö: 0x99,
    Ü: 0x9a,
    ß: 0xe1,
  };
  return Uint8Array.from([...text].map((ch) => map[ch] ?? ch.charCodeAt(0)));
}

const header = (info: string) => `V 171126${info.padEnd(115)}04EUR`;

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
].join('\r\n');

const GROUPS = [
  'S;;S18;Installation;;;',
  'S;;S18;;70;Armaturen;',
  'S;;H10;;320;Thermostate;',
].join('\r\n');

const CHANGES = [
  header('Aenderungen per 24.11.2026'),
  'A;A;A-100;00;Kugelhahn 1/2" Messing;mit Flügelgriff;1;0;Stk;2590;R10;S18; ;',
  'B;A;A-100;KUGELHAHN; ; ;0;0;0;4001234567890; ;70;0;0; ; ;',
  'A;L;A-400;;;;;;;;;;;',
  'A;N;A-500;00;Neu im Sortiment;;1;0;Stk;500;R10;S18; ;',
  'B;N;A-500;; ; ;0;0;0; ; ;70;0;0; ; ;',
  'Z;L;A-300;1;1;3;Aktionspreis;2;0;;;',
].join('\r\n');

const zip = (files: Record<string, string>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, cp850(text)]),
    ),
  );

describe('Kataloge', () => {
  let t: T;
  let impex: string;
  let holter: string;

  beforeAll(async () => {
    t = await createTestApp();
    t.ctx.now = () => new Date('2026-12-02T10:00:00Z');
    impex = (await createSupplier(t.ctx, { name: 'IMPEX' })).id;
    holter = (await createSupplier(t.ctx, { name: 'Holter' })).id;
  });
  afterAll(() => t.close());

  it('legt Lieferanten an (Name eindeutig)', async () => {
    expect(
      (await serviceError(createSupplier(t.ctx, { name: 'IMPEX' }))).code,
    ).toBe('conflict');
    expect((await updateSupplier(t.ctx, impex, { notes: 'Steyr' })).notes).toBe(
      'Steyr',
    );
  });

  it('importiert einen Artikelstamm als ZIP (Datanorm + Warengruppen)', async () => {
    const started = await startCatalogImport(t.ctx, {
      supplierId: impex,
      fileName: 'Artikelstamm-per-17.11.2026.zip',
      data: zip({ 'Datanorm.001': FULL, 'datanorm.wrg': GROUPS }),
    });
    expect(started.status).toBe('running');
    const done = await waitForCatalogImport(t.ctx, started.id);
    expect(done).toMatchObject({
      status: 'done',
      mode: 'full',
      catalogDate: '2026-11-17',
      info: 'Artikelstamm per 17.11.2026',
      stats: {
        articles: 4,
        deleted: 0,
        texts: 1,
        promos: 1,
        groups: 3,
        errors: 0,
      },
      errors: [],
    });
    const supplier = await getSupplier(t.ctx, impex);
    expect(supplier.articleCount).toBe(4);
    expect(supplier.lastImport?.id).toBe(done.id);
  });

  it('sucht über Text, Artikelnummer und EAN (alle Wörter)', async () => {
    const byText = await searchArticles(t.ctx, { q: 'kugelhahn messing' });
    expect(byText.items.map((a) => a.articleNo)).toEqual(['A-100']);
    expect(byText.items[0]).toMatchObject({
      supplierName: 'IMPEX',
      shortText2: 'mit Flügelgriff',
      unit: 'PIECES',
      catalogPriceCents: 2490,
      listPriceCents: 2490,
      discountPercent: null,
      purchasePriceCents: null,
      groupName: 'Armaturen',
    });
    expect(
      (await searchArticles(t.ctx, { q: '4001234567891' })).items.map(
        (a) => a.articleNo,
      ),
    ).toEqual(['A-200']);
    expect(
      (await searchArticles(t.ctx, { q: 'a-3' })).items.map((a) => a.articleNo),
    ).toEqual(['A-300']);
    expect(
      (await searchArticles(t.ctx, { q: 'kugelhahn', supplierId: holter }))
        .items,
    ).toEqual([]);
    const page = await searchArticles(t.ctx, { q: 'a-', limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.hasMore).toBe(true);
  });

  it('liefert Langtext, Preiseinheit und Aktionspreis', async () => {
    const thermo = await getArticle(t.ctx, {
      supplierId: impex,
      articleNo: 'A-200',
    });
    expect(thermo.longText).toBe(
      'Thermostatkopf mit Nullstellung\nFühler eingebaut',
    );
    expect(thermo.groupName).toBe('Thermostate');
    const clamp = await getArticle(t.ctx, {
      supplierId: impex,
      articleNo: 'A-300',
    });
    // 123,45 € für 100 Stück → 1,23 € je Stück; Aktion 99,00 € je 100 → 0,99 €
    expect(clamp).toMatchObject({
      catalogPriceCents: 123,
      promo: { priceCents: 99, active: true, validTo: '2026-12-31' },
    });
    const net = await getArticle(t.ctx, {
      supplierId: impex,
      articleNo: 'A-400',
    });
    expect(net).toMatchObject({
      priceKind: 'net',
      listPriceCents: null,
      purchasePriceCents: 1000,
    });
    expect(
      (
        await serviceError(
          getArticle(t.ctx, { supplierId: impex, articleNo: 'X' }),
        )
      ).code,
    ).toBe('not_found');
  });

  it('rechnet mit den Rabattgruppen den Einkaufspreis', async () => {
    const groups = await setDiscountGroups(t.ctx, impex, {
      text: 'Rabattgruppe;Rabatt;Bezeichnung\nR10;35,5;Armaturen\nR20\t40 %',
    });
    expect(groups.items).toEqual([
      { discountGroup: 'R10', percent: 35.5, label: 'Armaturen' },
      { discountGroup: 'R20', percent: 40, label: '' },
    ]);
    const article = await getArticle(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
    });
    expect(article).toMatchObject({
      discountPercent: 35.5,
      purchasePriceCents: 1606,
    }); // 24,90 € − 35,5 %
    expect((await getSupplier(t.ctx, impex)).discountGroupCount).toBe(2);

    const replaced = await setDiscountGroups(t.ctx, impex, {
      groups: [{ discountGroup: 'R10', percent: 30 }],
      replace: true,
    });
    expect(replaced.items.map((g) => g.discountGroup)).toEqual(['R10']);
    await setDiscountGroups(t.ctx, impex, {
      groups: [{ discountGroup: 'R20', percent: 40 }],
    });
  });

  it('meldet unlesbare Rabattzeilen', () => {
    expect(() => parseDiscountGroupsText('R10;35\nR20;viel')).toThrow(
      'Zeile 2',
    );
    expect(() => parseDiscountGroupsText('R10;135')).toThrow('ungültig');
    expect(parseDiscountGroupsText('R10 12.5')).toEqual([
      { discountGroup: 'R10', percent: 12.5, label: '' },
    ]);
  });

  it('vergleicht Preise über die EAN und markiert den günstigsten Händler', async () => {
    const holterFile = [
      header('Artikelstamm per 20.11.2026'),
      'A;N;H-1;00;Kugelhahn 1/2 Zoll;;1;0;Stk;2600;K1;A;  ;',
      'B;N;H-1;; ; ;0;0;0;4001234567890; ;1;0;0; ; ;',
    ].join('\n');
    const done = await startCatalogImport(
      t.ctx,
      { supplierId: holter, fileName: 'holter.001', data: cp850(holterFile) },
      { wait: true },
    );
    expect(done.status).toBe('done');
    await setDiscountGroups(t.ctx, holter, {
      groups: [{ discountGroup: 'K1', percent: 40 }],
    });

    const comparison = await comparePrices(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
    });
    expect(comparison.ean).toBe('4001234567890');
    expect(
      comparison.offers.map((o) => [o.supplierName, o.purchasePriceCents]),
    ).toEqual([
      ['Holter', 1560], // 26,00 € − 40 %
      ['IMPEX', 1743], // 24,90 € − 30 %
    ]);
    expect(comparison.cheapestIndex).toBe(0);

    const single = await comparePrices(t.ctx, {
      supplierId: impex,
      articleNo: 'A-300',
    });
    expect(single).toMatchObject({ ean: null, cheapestIndex: 0 });
    expect(single.offers).toHaveLength(1);
  });

  it('baut Positionen aus Katalogartikeln (Preisarten, Preisherkunft, Marge) und speichert sie im Beleg', async () => {
    // A-100: Liste 24,90 €, Rabattgruppe R10 = 30 % → EK 17,43 €
    const list = await articlePosition(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
    });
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
    });
    expect(list.margin).toMatchObject({ marginCents: 747, marginPercent: 30 });
    const visible = await articlePosition(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
      quantity: 3,
      pricing: { mode: 'visibleDiscount', percent: 10 },
    });
    expect(visible.position).toMatchObject({
      quantity: 3,
      unitPriceCents: 2490,
      discountPercent: 10,
    });
    const markup = await articlePosition(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
      pricing: { mode: 'markup', percent: 20 },
    });
    expect(markup.position.unitPriceCents).toBe(2092);
    const net = await serviceError(
      articlePosition(t.ctx, {
        supplierId: impex,
        articleNo: 'A-400',
        pricing: { mode: 'list' },
      }),
    );
    expect(net.message).toContain('keinen Listenpreis');

    const cheap = await articlePosition(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
      pricing: { mode: 'custom', unitPriceCents: 1500 },
    });
    const offer = await createDocument(t.ctx, {
      type: 'OFFER',
      customer: { name: 'Max Muster', address: 'Weg 1\n4020 Linz' },
      items: [list.position, cheap.position],
    });
    expect(offer.document.items[0]).toMatchObject({
      priceSource: { purchasePriceCents: 1743 },
    });
    expect(
      offer.checks
        .filter((c) => c.code === 'BELOW_PURCHASE_PRICE')
        .map((c) => c.path),
    ).toEqual([['items', 1, 'unitPriceCents']]);
  });

  it('importiert eine Änderungsdatei (ändern, löschen, neu, Aktion entfernt)', async () => {
    const done = await startCatalogImport(
      t.ctx,
      {
        supplierId: impex,
        fileName: 'Aenderungen-per-24.11.2026.zip',
        data: zip({ 'Datanorm.001': CHANGES }),
      },
      { wait: true },
    );
    expect(done).toMatchObject({
      status: 'done',
      mode: 'changes',
      stats: { articles: 2, deleted: 1, promos: 1 },
    });
    expect(
      (await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' }))
        .catalogPriceCents,
    ).toBe(2590);
    expect(
      (await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-400' }))
        .deleted,
    ).toBe(true);
    expect(
      (await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-300' }))
        .promo,
    ).toBeNull();
    expect((await searchArticles(t.ctx, { q: 'nettoartikel' })).items).toEqual(
      [],
    );
    expect((await getSupplier(t.ctx, impex)).articleCount).toBe(4); // A-100, A-200, A-300, A-500
  });

  it('markiert beim Vollimport fehlende Artikel als gelöscht – nicht bei offensichtlich unvollständigen Dateien', async () => {
    const tooSmall = [
      header('Artikelstamm per 01.12.2026'),
      'A;N;A-100;00;Kugelhahn;;1;0;Stk;2590;R10;S18; ;',
    ].join('\n');
    const guarded = await startCatalogImport(
      t.ctx,
      {
        supplierId: impex,
        fileName: 'stamm.001',
        data: cp850(tooSmall),
        mode: 'full',
      },
      { wait: true },
    );
    expect(guarded.stats?.deleted).toBe(0);
    expect(guarded.errors[0]).toContain('NICHT als gelöscht markiert');

    const complete = [
      header('Artikelstamm per 01.12.2026'),
      'A;N;A-100;00;Kugelhahn;;1;0;Stk;2590;R10;S18; ;',
      'A;N;A-200;00;Thermostatkopf;;1;0;Stk;3990;R20;H10; ;',
      'A;N;A-500;00;Neu im Sortiment;;1;0;Stk;500;R10;S18; ;',
    ].join('\n');
    const full = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'stamm.001', data: cp850(complete) },
      { wait: true },
    );
    expect(full).toMatchObject({
      status: 'done',
      mode: 'full',
      stats: { articles: 3, deleted: 1 },
    });
    expect(
      (await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-300' }))
        .deleted,
    ).toBe(true);
  });

  it('importiert Rabatt- und Preisdateien (R- und P-Sätze) als Konditionen', async () => {
    const before = (await getSupplier(t.ctx, impex)).articleCount;
    // Rabattliste wie `Datanorm.rab`: vollständige Liste → ersetzt die bisherigen Gruppen (R20 fällt weg)
    const rab = [
      header('Rabattliste per 02.12.2026'),
      'R;;R10;1;2000;Armaturen;',
      'R;;R30;1;1000;Werkzeug;',
      '\u001a',
    ].join('\r\n');
    const discounts = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'Datanorm.rab', data: cp850(rab) },
      { wait: true },
    );
    expect(discounts).toMatchObject({
      status: 'done',
      mode: 'full',
      stats: { articles: 0, deleted: 0, discountGroups: 2 },
      errors: [],
    });
    const supplier = await getSupplier(t.ctx, impex);
    expect(supplier).toMatchObject({
      articleCount: before,
      discountGroupCount: 2,
    });
    expect(
      await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' }),
    ).toMatchObject({
      discountPercent: 20,
      netPriceCents: null,
      purchasePriceCents: 2072,
    });
    expect(
      await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' }),
    ).toMatchObject({ discountPercent: null, purchasePriceCents: null });

    // Nettopreise wie `Datpreis.001`: gehen vor dem Rabatt; auch für Artikel, die (noch) nicht im Katalog sind
    const net = [
      header('Nettopreise per 02.12.2026'),
      `P;A;A-100;2;1800;${';'.repeat(24)}`,
      `P;A;X-999;2;500;;;;;;;A-500;2;450;;;;;;;${';'.repeat(9)}`,
    ].join('\r\n');
    const netImport = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'Datpreis.001', data: cp850(net) },
      { wait: true },
    );
    expect(netImport).toMatchObject({
      status: 'done',
      stats: { netPrices: 3, articles: 0, deleted: 0 },
      errors: [],
    });
    expect(
      await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' }),
    ).toMatchObject({
      discountPercent: 20,
      netPriceCents: 1800,
      purchasePriceCents: 1800,
    });

    // Listenpreise (Preiskennzeichen 1) ändern den Katalogpreis vorhandener Artikel
    const list = [
      header('Preisaenderung per 02.12.2026'),
      `P;A;A-200;1;4200;${';'.repeat(24)}`,
      `P;A;GIBTSNICHT;1;100;${';'.repeat(24)}`,
    ].join('\r\n');
    const listImport = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'DATPREIS.002', data: cp850(list) },
      { wait: true },
    );
    expect(listImport).toMatchObject({
      status: 'done',
      stats: { listPrices: 1, netPrices: 0 },
    });
    expect(
      await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' }),
    ).toMatchObject({ catalogPriceCents: 4200, listPriceCents: 4200 });

    // Neue Nettopreisliste ersetzt die alte – außer sie ist offensichtlich nur ein Teil
    const partial = [
      header('Nettopreise per 03.12.2026'),
      `P;A;A-500;2;440;${';'.repeat(24)}`,
    ].join('\r\n');
    const guarded = await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'Datpreis.001', data: cp850(partial) },
      { wait: true },
    );
    expect(guarded.errors[0]).toContain('NICHT entfernt');
    expect(
      (await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' }))
        .netPriceCents,
    ).toBe(1800);
    const next = [
      header('Nettopreise per 04.12.2026'),
      `P;A;A-500;2;430;${';'.repeat(24)}`,
      `P;A;A-200;2;3000;${';'.repeat(24)}`,
    ].join('\r\n');
    await startCatalogImport(
      t.ctx,
      { supplierId: impex, fileName: 'Datpreis.001', data: cp850(next) },
      { wait: true },
    );
    expect(
      await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-100' }),
    ).toMatchObject({ netPriceCents: null, purchasePriceCents: 2072 });
    expect(
      await getArticle(t.ctx, { supplierId: impex, articleNo: 'A-200' }),
    ).toMatchObject({ netPriceCents: 3000, purchasePriceCents: 3000 });
  });

  it('protokolliert fehlerhafte Dateien', async () => {
    const failed = await startCatalogImport(
      t.ctx,
      { supplierId: holter, fileName: 'leer.txt', data: cp850('nichts\n') },
      { wait: true },
    );
    expect(failed.status).toBe('failed');
    expect(failed.errors[0]).toContain('Keine Datanorm-Daten');
    const dn5 = await startCatalogImport(
      t.ctx,
      {
        supplierId: holter,
        fileName: 'x.001',
        data: cp850(`V 171126${'x'.padEnd(115)}05EUR\n`),
      },
      { wait: true },
    );
    expect(dn5.errors[0]).toContain('Datanorm-Version 05');
    const imports = await listCatalogImports(t.ctx, holter);
    expect(imports.items.map((i) => i.status)).toEqual([
      'failed',
      'failed',
      'done',
    ]);
  });

  it('erlaubt Agents nur das Lesen', async () => {
    const agent = {
      ...t.ctx,
      actor: { kind: 'agent' as const, role: 'user' as const },
    };
    expect(
      (
        await serviceError(
          startCatalogImport(agent, {
            supplierId: impex,
            fileName: 'x',
            data: cp850(FULL),
          }),
        )
      ).code,
    ).toBe('forbidden');
    expect(
      (await serviceError(setDiscountGroups(agent, impex, { groups: [] })))
        .code,
    ).toBe('forbidden');
    expect(
      (await serviceError(createSupplier(agent, { name: 'X' }))).code,
    ).toBe('forbidden');
    expect(
      (await searchArticles(agent, { q: 'kugelhahn' })).items.length,
    ).toBeGreaterThan(0);
  });

  it('löscht einen Lieferanten mit seinem Katalog', async () => {
    await deleteSupplier(t.ctx, holter);
    expect((await serviceError(getSupplier(t.ctx, holter))).code).toBe(
      'not_found',
    );
    const comparison = await comparePrices(t.ctx, {
      supplierId: impex,
      articleNo: 'A-100',
    });
    expect(comparison.offers.map((o) => o.supplierName)).toEqual(['IMPEX']);
  });
});

describe('Kataloge über REST', () => {
  let t: T;
  let cookie: string;

  beforeAll(async () => {
    t = await createTestApp({ bodyLimits: { catalog: 64 * 1024 } });
    cookie = await signIn(t);
  });
  afterAll(() => t.close());

  it('Lieferant anlegen, Katalog hochladen, suchen, vergleichen', async () => {
    const call = api(t.app, cookie);
    const created = await call('POST', '/api/suppliers', { name: 'GC-Gruppe' });
    expect(created.status).toBe(201);
    const supplier = (await created.json()) as { id: string };

    const form = new FormData();
    form.append(
      'file',
      new File(
        [zip({ 'Datanorm.001': FULL, 'datanorm.wrg': GROUPS })],
        'gc.zip',
        { type: 'application/zip' },
      ),
    );
    const upload = await t.app.request(
      `/api/suppliers/${supplier.id}/catalog-imports`,
      { method: 'POST', headers: { cookie, origin: TEST_ORIGIN }, body: form },
    );
    expect(upload.status).toBe(202);
    const started = (await upload.json()) as { id: string; status: string };
    expect(started.status).toBe('running');
    expect((await waitForCatalogImport(t.ctx, started.id)).status).toBe('done');
    const status = (await (
      await call('GET', `/api/catalog/imports/${started.id}`)
    ).json()) as { stats: { articles: number } };
    expect(status.stats.articles).toBe(4);

    const groups = await call(
      'PUT',
      `/api/suppliers/${supplier.id}/discount-groups`,
      { text: 'R10;20' },
    );
    expect(groups.status).toBe(200);

    const search = (await (
      await call('GET', '/api/catalog/articles?q=kugelhahn')
    ).json()) as { items: { articleNo: string; purchasePriceCents: number }[] };
    expect(search.items).toEqual([
      expect.objectContaining({ articleNo: 'A-100', purchasePriceCents: 1992 }),
    ]);
    const article = (await (
      await call(
        'GET',
        `/api/catalog/article?supplierId=${supplier.id}&articleNo=A-200`,
      )
    ).json()) as { longText: string };
    expect(article.longText).toContain('Nullstellung');
    const compare = await call(
      'GET',
      `/api/catalog/compare?supplierId=${supplier.id}&articleNo=A-100`,
    );
    expect(compare.status).toBe(200);
    expect((await call('GET', '/api/catalog/articles?q=x')).status).toBe(422);
    const list = (await (await call('GET', '/api/suppliers')).json()) as {
      items: { articleCount: number }[];
    };
    expect(list.items[0]!.articleCount).toBe(4);
  });

  it('weist zu große Katalogdateien ab', async () => {
    const created = (await (
      await api(t.app, cookie)('POST', '/api/suppliers', { name: 'Groß' })
    ).json()) as { id: string };
    const form = new FormData();
    form.append('file', new File([new Uint8Array(600 * 1024)], 'gross.001'));
    const res = await t.app.request(
      `/api/suppliers/${created.id}/catalog-imports`,
      { method: 'POST', headers: { cookie, origin: TEST_ORIGIN }, body: form },
    );
    expect(res.status).toBe(413);
  });
});
