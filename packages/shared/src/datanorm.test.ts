import { describe, expect, it } from 'vitest'

import {
  MAX_DATANORM_LINE,
  catalogPrices,
  compareExactCents,
  convertUnitPrice,
  DatanormReader,
  createDatanormDecoder,
  datanormDate,
  datanormUnit,
  decodeCp850,
  detectDatanormEncoding,
  joinTextLines,
  offeredUnit,
  parseDatanormLine,
  promoActive,
} from './datanorm.ts'
import type { DatanormArticle, DatanormGroupRecord, DatanormHeader, DatanormLongText } from './datanorm.ts'

// Aufbau wie die echten Händlerdateien (Datanorm 4.0), Inhalte erfunden.
const HEADER = `V 171126Artikelstamm per 17.11.2026${' '.repeat(87)}04EUR`
const FILE = [
  HEADER,
  'A;N;1000001;00;Testhersteller Schraube M4;für Rosette 4 Stück chrom;1;0;Stk;3375;1161;E01; ;',
  'B;N;1000001;1000001; ; ;0;0;0;4005176000034;A;100;0;0; ; ;',
  'A;N;1000002;40;WC-Anschluss-Set;Universal-Abgang;1;0;Stk;10100;650;S04;900001;',
  'B;N;1000002;1000002; ; ;0;0;0; ; ;NH;0;0; ; ;',
  'T;N;900001;;1;;Anschluss-Set Universal;2;;200x400x240mm;',
  'T;N;900001;;3;;zweite Zeile;;;;',
  'A;N;1000003;50;Sauerstoffsperre;;1;2;lfm;123456;3709;DA; ;',
  'B;N;1000003;1000003; ; ;0;0;0;0000000000000; ;NH;0;0; ; ;',
  "D;N;1000003;1;F;;barriera all'ossigeno 1200 x 2000 mm;2;F;;;",
  'D;N;1000003;3;F;;;;;;;',
  'Z;N;1000003;1;1;3;Aktionspreis;2;61500;01.06.26;31.12.26;',
  'A;L;1000004;00;gelöscht;;1;0;Stk;0;1;E01; ;',
].join('\r\n')

function read(text: string, chunkSize = text.length) {
  const articles: DatanormArticle[] = []
  const texts: DatanormLongText[] = []
  const groups: DatanormGroupRecord[] = []
  let header: DatanormHeader | null = null
  const reader = new DatanormReader({
    header: (h) => (header = h),
    article: (a) => articles.push(a),
    longText: (t) => texts.push(t),
    group: (g) => groups.push(g),
  })
  for (let i = 0; i < text.length; i += chunkSize) reader.push(text.slice(i, i + chunkSize))
  reader.end()
  return { articles, texts, groups, header: header as DatanormHeader | null, reader }
}

describe('Zeichensatz', () => {
  it('dekodiert CP850-Umlaute', () => {
    expect(decodeCp850(new Uint8Array([0x66, 0x81, 0x72, 0x20, 0x84, 0x94, 0x8e, 0x99, 0x9a, 0xe1]))).toBe('für äöÄÖÜß')
  })

  it('erkennt CP850, Windows-1252 und UTF-8', () => {
    expect(detectDatanormEncoding(new Uint8Array([0x66, 0x81, 0x72, 0x84]))).toBe('cp850')
    expect(detectDatanormEncoding(new Uint8Array([0x66, 0xfc, 0x72, 0xe4]))).toBe('windows-1252')
    expect(detectDatanormEncoding(new TextEncoder().encode('für Größe'))).toBe('utf-8')
    // abgeschnittene UTF-8-Folge am Ende der Stichprobe
    expect(detectDatanormEncoding(new TextEncoder().encode('für Größe').subarray(0, 9))).toBe('utf-8')
    expect(detectDatanormEncoding(new TextEncoder().encode('nur ASCII'))).toBe('cp850')
  })

  it('dekodiert UTF-8 auch über Stückgrenzen hinweg', () => {
    const bytes = new TextEncoder().encode('Größe')
    const decoder = createDatanormDecoder('utf-8')
    expect(decoder.decode(bytes.subarray(0, 3)) + decoder.decode(bytes.subarray(3)) + decoder.decode()).toBe('Größe')
  })
})

describe('parseDatanormLine', () => {
  it('liest den Kopfsatz', () => {
    expect(parseDatanormLine(HEADER)).toEqual({
      kind: 'header',
      date: '2026-11-17',
      info: 'Artikelstamm per 17.11.2026',
      version: '04',
      currency: 'EUR',
    })
  })

  it('liest einen A-Satz', () => {
    expect(parseDatanormLine('A;N;1000003;50;Sauerstoffsperre;;1;2;lfm;123456;3709;DA; ;')).toEqual({
      kind: 'article',
      action: 'new',
      articleNo: '1000003',
      textFlag: '50',
      shortText1: 'Sauerstoffsperre',
      shortText2: '',
      priceKind: 'list',
      priceUnit: 100,
      unit: 'lfm',
      priceCents: 123456,
      discountGroup: '3709',
      mainGroup: 'DA',
      longTextKey: '',
    })
  })

  it('liest Warengruppen', () => {
    expect(parseDatanormLine('S;;D01;Diverse Artikel;;;')).toEqual({ kind: 'group', mainGroup: 'D01', group: '', name: 'Diverse Artikel' })
    expect(parseDatanormLine('S;;D01;;200;Verbrauchsartikel;')).toEqual({
      kind: 'group',
      mainGroup: 'D01',
      group: '200',
      name: 'Verbrauchsartikel',
    })
  })

  it('meldet kaputte Zeilen mit Zeilennummer und überspringt unbekannte Satzarten', () => {
    expect(() => parseDatanormLine('A;N;1;00;x;;1;0;Stk;12,50;1;E01; ;', 7)).toThrow('Zeile 7: Preis „12,50“ ist keine Zahl')
    expect(() => parseDatanormLine('A;N;;00;x;;1;0;Stk;1;1;E01; ;')).toThrow('ohne Artikelnummer')
    expect(() => parseDatanormLine('A;N;1;00;x;;1;9;Stk;1;1;E01; ;')).toThrow('Preiseinheit')
    expect(parseDatanormLine('X;irgendwas')).toBeNull()
    expect(parseDatanormLine('   ')).toBeNull()
  })

  it('liest Datumsangaben', () => {
    expect(datanormDate('171126')).toBe('2026-11-17')
    expect(datanormDate('31.12.26')).toBe('2026-12-31')
    expect(datanormDate('01.01.1999')).toBe('1999-01-01')
    expect(datanormDate('31.02.26')).toBeNull()
    expect(datanormDate('')).toBeNull()
  })
})

describe('DatanormReader', () => {
  it('überspringt überlange Zeilen, ohne sie zu sammeln', () => {
    const long = `A;N;X;00;${'x'.repeat(3 * MAX_DATANORM_LINE)}`
    for (const chunkSize of [1000, 10_000_000]) {
      const { articles, reader } = read(
        [HEADER, long, '%PDF' + 'y'.repeat(2 * MAX_DATANORM_LINE), 'A;N;Y;00;Muffe;;1;0;Stk;100;;; ;'].join('\n'),
        chunkSize,
      )
      expect(articles.map((a) => a.articleNo)).toEqual(['Y'])
      expect(reader.errors).toEqual([expect.stringContaining('Zeile 2: zu lang')])
    }
  })

  it('setzt Artikel aus A, B, D und Z zusammen', () => {
    const { articles, texts, header, reader } = read(FILE)
    expect(header?.date).toBe('2026-11-17')
    expect(reader.errorCount).toBe(0)
    expect(articles.map((a) => [a.articleNo, a.action])).toEqual([
      ['1000001', 'new'],
      ['1000002', 'new'],
      ['1000003', 'new'],
      ['1000004', 'delete'],
    ])
    expect(articles[0]).toMatchObject({
      shortText2: 'für Rosette 4 Stück chrom',
      ean: '4005176000034',
      productGroup: '100',
      priceCents: 3375,
    })
    expect(articles[1]).toMatchObject({ longTextKey: '900001', ean: null })
    expect(articles[2]).toMatchObject({
      priceUnit: 100,
      ean: null, // nur Nullen
      extraText: "barriera all'ossigeno 1200 x 2000 mm",
      promo: { label: 'Aktionspreis', priceKind: 'net', priceCents: 61500, validFrom: '2026-06-01', validTo: '2026-12-31' },
    })
    expect(texts).toEqual([
      {
        key: '900001',
        action: 'new',
        lines: [
          { no: 1, text: 'Anschluss-Set Universal' },
          { no: 2, text: '200x400x240mm' },
          { no: 3, text: 'zweite Zeile' },
        ],
      },
    ])
    expect(joinTextLines(texts[0]!.lines)).toBe('Anschluss-Set Universal\n200x400x240mm\nzweite Zeile')
  })

  it('liefert dasselbe Ergebnis bei beliebig kleinen Stücken', () => {
    const whole = read(FILE)
    for (const size of [1, 7, 64]) {
      const parts = read(FILE, size)
      expect(parts.articles).toEqual(whole.articles)
      expect(parts.texts).toEqual(whole.texts)
    }
  })

  it('zählt kaputte Zeilen und liest weiter', () => {
    const { articles, reader } = read(['A;N;1;00;a;;1;0;Stk;x;1;E01; ;', 'A;N;2;00;b;;1;0;Stk;100;1;E01; ;', '\u001a'].join('\n'))
    expect(articles.map((a) => a.articleNo)).toEqual(['2'])
    expect(reader.errorCount).toBe(1)
    expect(reader.errors[0]).toContain('Zeile 1')
  })

  it('meldet Aktionspreise ohne eigenen Artikelsatz getrennt', () => {
    const promos: unknown[] = []
    const reader = new DatanormReader({ article: () => {}, promo: (p) => promos.push(p) })
    reader.push(
      ['A;N;1;00;a;;1;0;Stk;100;1;E01; ;', 'Z;A;7;1;1;3;Aktionspreis;2;500;01.06.26;31.12.26;', 'Z;L;8;1;1;3;Aktionspreis;2;0;;;'].join(
        '\n',
      ),
    )
    reader.end()
    expect(promos).toEqual([
      {
        articleNo: '7',
        promo: { label: 'Aktionspreis', priceKind: 'net', priceCents: 500, validFrom: '2026-06-01', validTo: '2026-12-31' },
      },
      { articleNo: '8', promo: null },
    ])
  })

  it('liest die Warengruppen-Datei', () => {
    const { groups } = read(['S;;H10;Lüftung;;;', 'S;;H10;;320;Lüfter;'].join('\r\n'))
    expect(groups).toEqual([
      { kind: 'group', mainGroup: 'H10', group: '', name: 'Lüftung' },
      { kind: 'group', mainGroup: 'H10', group: '320', name: 'Lüfter' },
    ])
  })
})

describe('Preise und Einheiten', () => {
  const list = (priceCents: number, priceUnit: number, discountPercent: number | null = null) =>
    catalogPrices({ priceCents, priceUnit, priceKind: 'list', discountPercent })

  it('rechnet auf eine Mengeneinheit um, wenn der Preis in Cent darstellbar ist', () => {
    expect(list(123456, 100)).toMatchObject({ unitQuantity: 1, catalogPriceCents: 1235, purchasePriceCents: null })
    expect(list(3375, 1)).toMatchObject({ unitQuantity: 1, catalogPriceCents: 3375 })
  })

  it('bleibt bei der Preiseinheit der Datei, wenn ein Stück nicht in Cent darstellbar ist', () => {
    // 4,50 € je 1000 = 0,45 ct je Stück
    expect(list(450, 1000, 40)).toMatchObject({ unitQuantity: 1000, catalogPriceCents: 450, purchasePriceCents: 270 })
    // Liste 5,00 € je 100 = 5 ct, aber der Einkauf (−35 %) wäre 3,25 ct
    expect(list(500, 100, 35)).toMatchObject({ unitQuantity: 100, catalogPriceCents: 500, purchasePriceCents: 325 })
    expect(list(1, 1, 35)).toMatchObject({ unitQuantity: 1, purchasePriceCents: 1 })
    expect(offeredUnit('Stk', 100)).toBe('100 Stk')
    expect(offeredUnit('Stk', 1)).toBe('Stk')
  })

  it('zieht den Händlerrabatt nur von Listenpreisen ab und rundet erst am Ende', () => {
    expect(list(100000, 1, 40).purchasePriceCents).toBe(60000)
    expect(list(3375, 1, 33.5).purchasePriceCents).toBe(2244)
    // 1.003,40 € je 100 − 25 % = 752,55 ct; vom gerundeten Stückpreis (10,03 €) wären es 752,25 ct
    expect(list(100340, 100, 25)).toMatchObject({ unitQuantity: 1, catalogPriceCents: 1003, purchasePriceCents: 753 })
    expect(catalogPrices({ priceCents: 100000, priceUnit: 1, priceKind: 'net', discountPercent: 40 }).purchasePriceCents).toBe(100000)
    expect(
      catalogPrices({ priceCents: 1000, priceUnit: 1, priceKind: 'list', discountPercent: 10, netPriceCents: 700 }).purchasePriceCents,
    ).toBe(700)
  })

  it('behandelt einen Preis von 0 als unbekannt', () => {
    expect(list(0, 1, 40)).toMatchObject({ catalogPriceCents: 0, purchasePriceCents: null, exactPurchasePrice: null })
    expect(catalogPrices({ priceCents: 1000, priceUnit: 1, priceKind: 'list', discountPercent: 10, netPriceCents: 0 })).toMatchObject({
      netPriceCents: null,
      purchasePriceCents: 900,
    })
  })

  it('vergleicht ungerundet und rechnet zwischen Einheiten um', () => {
    const a = list(450, 1000, 0).exactPurchasePrice!
    const b = list(46, 100, 0).exactPurchasePrice!
    expect(compareExactCents(a, b)).toBe(-1)
    expect(compareExactCents(b, a)).toBe(1)
    expect(compareExactCents(a, a)).toBe(0)
    expect(convertUnitPrice(5, 1, 100)).toBe(500)
    expect(convertUnitPrice(5000, 100, 1)).toBe(50)
    expect(convertUnitPrice(450, 1000, 1)).toBeNull()
  })

  it('prüft die Gültigkeit von Aktionspreisen', () => {
    const promo = { validFrom: '2026-06-01', validTo: '2026-12-31' }
    expect(promoActive(promo, '2026-12-02')).toBe(true)
    expect(promoActive(promo, '2027-01-01')).toBe(false)
    expect(promoActive(null, '2026-12-02')).toBe(false)
  })

  it('ordnet Mengeneinheiten zu', () => {
    expect(datanormUnit('Stk')).toBe('PIECES')
    expect(datanormUnit('lfm')).toBe('METERS')
    expect(datanormUnit('Set')).toBe('SET')
    expect(datanormUnit('m2')).toBe('UNIT')
  })
})

describe('Rabatt- und Preisdateien', () => {
  // Aufbau wie `Datanorm.rab` und `Datpreis.001` von IMPEX bzw. Sanitär Heinze, Inhalte erfunden.
  const RAB = [
    `V 020626Rabattliste per 02.06.2026${' '.repeat(90)}04EUR`,
    'R;;0005;1;3000;Testgruppe Wannen                       ;',
    'R;;7624;1;0000;Werkzeug                                ;',
    'R;;OW05;1;3250;;',
    '\u001a',
  ].join('\r\n')
  const PREIS = [
    `V 020626Nettopreise per 02.06.2026${' '.repeat(90)}04EUR`,
    `P;A;ART-1;2;4611;${';'.repeat(24)}`,
    `P;A;ART-2;2;14900;;;;;;;ART-3;1;250;;;;;;;${';'.repeat(9)}`,
    '\u001a',
  ].join('\r\n')

  function readConditions(text: string) {
    const discounts: unknown[] = []
    const prices: unknown[] = []
    let header: DatanormHeader | null = null
    const reader = new DatanormReader({
      header: (h) => (header = h),
      article: () => {},
      discount: (d) => discounts.push(d),
      price: (p) => prices.push(p),
    })
    reader.push(text)
    reader.end()
    return { discounts, prices, reader, header: header as DatanormHeader | null }
  }

  it('liest Rabattsätze (Prozent mit zwei Nachkommastellen)', () => {
    const { discounts, reader, header } = readConditions(RAB)
    expect(reader.errorCount).toBe(0)
    expect(header).toMatchObject({ date: '2026-06-02', info: 'Rabattliste per 02.06.2026', version: '04' })
    expect(discounts).toEqual([
      { kind: 'discount', action: 'new', discountGroup: '0005', percent: 30, label: 'Testgruppe Wannen' },
      { kind: 'discount', action: 'new', discountGroup: '7624', percent: 0, label: 'Werkzeug' },
      { kind: 'discount', action: 'new', discountGroup: 'OW05', percent: 32.5, label: '' },
    ])
  })

  it('liest Preissätze mit bis zu drei Artikeln je Zeile', () => {
    const { prices, reader } = readConditions(PREIS)
    expect(reader.errorCount).toBe(0)
    expect(prices).toEqual([
      { articleNo: 'ART-1', priceKind: 'net', priceCents: 4611, action: 'change' },
      { articleNo: 'ART-2', priceKind: 'net', priceCents: 14900, action: 'change' },
      { articleNo: 'ART-3', priceKind: 'list', priceCents: 250, action: 'change' },
    ])
  })

  it('liest die Rabattgruppe im Preissatz (Rabattkennzeichen 0, wie bei Holter)', () => {
    expect(parseDatanormLine('P;A;CO100AR025;1;10400;0;J12A;;;;;CO100AR050;1;14000;0;J12A;;;;;')).toEqual({
      kind: 'prices',
      action: 'change',
      items: [
        { articleNo: 'CO100AR025', priceKind: 'list', priceCents: 10400, discountGroup: 'J12A' },
        { articleNo: 'CO100AR050', priceKind: 'list', priceCents: 14000, discountGroup: 'J12A' },
      ],
    })
  })

  it('meldet unbekannte Rabattkennzeichen und Artikelrabatte als Fehler statt zu raten', () => {
    expect(() => parseDatanormLine('R;;0005;2;9500;Faktor;')).toThrow(/Rabattkennzeichen „2“/)
    expect(() => parseDatanormLine('R;;0005;1;12000;zu viel;')).toThrow(/zwischen 0 und 100/)
    expect(() => parseDatanormLine('P;A;ART-1;1;1000;1;1500;;;;;')).toThrow(/Artikelrabatt/)
    expect(() => parseDatanormLine('P;A;;2;1000;')).toThrow(/ohne Artikelnummer/)
  })
})
