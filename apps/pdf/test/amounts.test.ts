// Renders real PDFs for documents whose amounts used to come out wrong when the template computed in floating
// point, extracts the text with pdftotext and checks every printed sum against the shared calculation
// (`calculateDocumentTotals` in @hte/shared): gross, net, VAT, document discount, group subtotals (inline and in the
// summary), line totals, alternative differences and the page carry-overs ("Übertrag").
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DocumentSchema,
  calculateDocumentTotals,
  calculateLineTotal,
  createEmptyDocument,
  formatMoney,
  toTypstData,
} from '../../../packages/shared/src/index.ts';
import type {
  Company,
  Document,
  DocumentItem,
  DocumentTotals,
} from '../../../packages/shared/src/index.ts';
import { loadEnv } from '../src/env.ts';
import { renderPdf } from '../src/render.ts';

const env = loadEnv({});

function findBinary(candidates: string[], args: string[]): string | null {
  for (const bin of candidates) {
    try {
      execFileSync(bin, args, { stdio: 'ignore' });
      return bin;
    } catch {
      // try the next one
    }
  }
  return null;
}
const typst = findBinary([env.TYPST_BIN], ['--version']);
const pdftotext = findBinary(
  ['pdftotext', '/opt/homebrew/bin/pdftotext', '/usr/local/bin/pdftotext'],
  ['-v'],
);
if (!typst || !pdftotext) {
  const problem = `[pdf tests] ${!typst ? `'${env.TYPST_BIN}'` : 'pdftotext (poppler)'} not found`;
  // In CI a skipped amount test would look like a passed one.
  if (process.env.CI) throw new Error(problem);
  console.warn(`${problem}: amount render tests are skipped`);
}

const company: Company = {
  name: 'Firma Muster',
  address: 'Straße 1',
  place: '1234 Ort',
  tel: '+43 000 000000',
  email: 'office@example.at',
  website: 'www.example.at',
  iban: 'AT00 0000 0000 0000 0000',
  bic: 'XXXXATXXXXX',
  uid: 'ATU00000000',
};

/** What the template used to print for a line: euro float, `calc.round(x, digits: 2)`. */
const floatLineCents = (priceCents: number, qty: number, discount: number) => {
  const x = (priceCents / 100) * qty * (1 - discount / 100);
  return Math.sign(x) * Math.round(Math.abs(x) * 100);
};

/**
 * Deterministic list of (price, quantity, discount) lines where the old float calculation is off by a cent, e.g.
 * 1,15 € × 0,5 = 0,575 → float 0,57499… → 0,57 instead of 0,58.
 */
const trickyLines = (() => {
  const quantities = [0.5, 9.45, 1.5, 2.5, 0.25, 3.15, 12.75, 0.125, 7.5, 1.05, 0.35, 4.65];
  const discounts = [0, 0, 12.5, 7.77, 3];
  const out: Array<{ unitPriceCents: number; quantity: number; discountPercent: number }> = [];
  // prices 1,15 € … in steps of 3,37 €: realistic spread, fully deterministic
  for (let k = 0; out.length < 60 && k < 100_000; k++) {
    const line = {
      unitPriceCents: 115 + 337 * k,
      quantity: quantities[k % quantities.length]!,
      discountPercent: discounts[Math.floor(k / quantities.length) % discounts.length]!,
    };
    if (floatLineCents(line.unitPriceCents, line.quantity, line.discountPercent) !== calculateLineTotal(line))
      out.push(line);
  }
  return out;
})();

const base = (type: 'OFFER' | 'INVOICE', id: string) =>
  createEmptyDocument(type, { id, now: '2027-03-12T08:00:00.000Z' });

type LineInput = { unitPriceCents: number; quantity: number; discountPercent?: number };
const position = (n: number, line: LineInput, alternatives: LineInput[] = []): DocumentItem => ({
  id: `p${n}`,
  type: 'POSITION',
  title: `Artikel ${String(n).padStart(2, '0')}`,
  text: n % 4 === 0 ? 'Zusatztext für etwas mehr Höhe\nzweite Zeile' : '',
  unit: 'PIECES',
  discountPercent: 0,
  ...line,
  alternatives: alternatives.map((alt, i) => ({
    id: `p${n}${'abc'[i]}`,
    title: `Variante ${String(n).padStart(2, '0')}${'abc'[i]}`,
    text: '',
    unit: 'PIECES',
    discountPercent: 0,
    ...alt,
  })),
});

const make = (
  type: 'OFFER' | 'INVOICE',
  id: string,
  items: DocumentItem[],
  discountPercent = 0,
  vatRate = 20,
): Document => {
  const doc = DocumentSchema.parse({ ...base(type, id), number: id, items, discountPercent, vatRate });
  return doc;
};

const pick = (i: number) => trickyLines[i % trickyLines.length]!;

/** Three groups, 42 positions over several pages, alternatives, position and document discounts, a credit line. */
function groupedDocument(): Document {
  const items: DocumentItem[] = [];
  let n = 1;
  for (const [g, title] of ['Heizung', 'Sanitär', 'Regie'].entries()) {
    items.push({ id: `g${g}`, type: 'GROUP', title: `Gruppe ${title}` });
    for (let i = 0; i < 14; i++, n++) {
      const alts = n % 9 === 0 ? [pick(n + 7), pick(n + 13)] : [];
      items.push(position(n, n === 30 ? { unitPriceCents: -115, quantity: 0.5 } : pick(n), alts));
    }
  }
  return make('OFFER', 'T-GRUPPEN', items, 3);
}

/** No groups, 45 positions → several pages with carry-overs, document discount 7,77 %, VAT 13 %. */
function flatDocument(): Document {
  const items = Array.from({ length: 45 }, (_, i) => position(i + 1, pick(3 * i + 1)));
  return make('INVOICE', 'T-OHNE', items, 7.77, 13);
}

const cases: Array<[string, Document]> = [
  [
    '486,90 € × 9,45 + 1,15 € × 0,5 (API: 5.522,15 €)',
    make('INVOICE', 'T-KLEIN', [
      position(1, { unitPriceCents: 48690, quantity: 9.45 }),
      position(2, { unitPriceCents: 115, quantity: 0.5 }),
    ]),
  ],
  ['with groups, alternatives and discounts over several pages', groupedDocument()],
  ['without groups over several pages', flatDocument()],
];

// pdftotext turns the non-breaking space before € into a plain space
const money = (cents: number, sign = false) => formatMoney(cents, { sign }).replace(/[\u00a0\u202f]/g, ' ');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const line = (...parts: string[]) => new RegExp(`^\\s*${parts.map(esc).join('\\s+')}\\s*$`, 'm');

const work = mkdtempSync(join(tmpdir(), 'hte-amounts-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function renderText(doc: Document): Promise<string[]> {
  const { data } = toTypstData(doc, company);
  const pdf = await renderPdf(data, company, {
    templatesDir: env.TEMPLATES_DIR,
    typstBin: typst!,
    timeoutMs: env.RENDER_TIMEOUT_MS,
    tempPrefix: 'hte-amounts-render-', // not 'hte-pdf-': render.test.ts counts those
  });
  const file = join(work, `${doc.id}.pdf`);
  writeFileSync(file, pdf);
  const text = execFileSync(pdftotext!, ['-layout', '-enc', 'UTF-8', file, '-'], { encoding: 'utf8' });
  return text.split('\f').filter((page) => page.trim() !== '');
}

describe('test documents', () => {
  it('are tricky: the old float template would have printed wrong sums', () => {
    expect(trickyLines).toHaveLength(60);
    for (const [, doc] of cases) {
      const totals = calculateDocumentTotals(doc);
      const r2 = (x: number) => Math.sign(x) * Math.round(Math.abs(x) * 100);
      const lines = doc.items.flatMap((i) =>
        i.type === 'POSITION' ? [floatLineCents(i.unitPriceCents, i.quantity, i.discountPercent) / 100] : [],
      );
      const sum = lines.reduce((a, b) => a + b, 0);
      const discount = r2((sum * (doc.discountPercent ?? 0)) / 100) / 100;
      const net = r2(sum - discount) / 100;
      const gross = r2(net + r2((net * doc.vatRate) / 100) / 100);
      expect(gross).not.toBe(totals.grossCents);
    }
  });
});

describe.skipIf(!typst || !pdftotext)('printed amounts equal the shared calculation', () => {
  it.each(cases)('%s', async (_name, doc) => {
    const pages = await renderText(doc);
    const text = pages.join('\n');
    const totals: DocumentTotals = calculateDocumentTotals(doc);

    // totals box
    expect(text).toMatch(line('Gesamtbetrag', money(totals.grossCents)));
    expect(text).toMatch(line('Nettobetrag', money(totals.netCents)));
    expect(text).toMatch(line(`zuzüglich ${doc.vatRate} % Umsatzsteuer`, money(totals.vatCents)));
    if (totals.documentDiscountCents !== 0) {
      expect(text).toMatch(line('Summe der Positionen', money(totals.positionsSumCents)));
      expect(text).toMatch(
        line(`abzüglich ${String(doc.discountPercent).replace('.', ',')} % Rabatt`, money(-totals.documentDiscountCents)),
      );
    }

    // group subtotals: below the group and in the summary
    for (const group of totals.groups) {
      expect(text).toMatch(line(`Summe ${group.title}`, money(group.subtotalCents)));
      expect(text).toMatch(line(group.pos.replace(/\.$/, ''), group.title, money(group.subtotalCents)));
    }

    // every position row ends with its line total, every alternative with its difference
    const pageOf = new Map<string, number>();
    for (const p of totals.positions) {
      const item = doc.items.find((i) => i.id === p.id)!;
      const title = item.type === 'POSITION' ? item.title : '';
      const row = new RegExp(`^\\s*${esc(p.pos)}\\s+${esc(title)}\\b.*\\s${esc(money(p.lineTotalCents))}\\s*$`, 'm');
      const found = pages.flatMap((page, index) => (row.test(page) ? [index + 1] : []));
      expect(found, `${p.pos} ${title}`).toHaveLength(1);
      pageOf.set(p.id, found[0]!);
      if (item.type !== 'POSITION') continue;
      p.alternatives.forEach((a, i) => {
        const altTitle = item.alternatives[i]!.title;
        expect(text).toMatch(
          new RegExp(`^\\s*${esc(altTitle)}\\b.*\\s${esc(money(a.differenceCents, true))}\\s*$`, 'm'),
        );
      });
    }

    // carry-over: sum of the line totals on all pages up to p (exact, in cents)
    const lastPositionPage = Math.max(...pageOf.values());
    const carry = (page: number) =>
      totals.positions.filter((p) => pageOf.get(p.id)! <= page).reduce((s, p) => s + p.lineTotalCents, 0);
    let expectedCarries = 0;
    for (let page = 1; page <= pages.length; page++) {
      const content = pages[page - 1]!;
      if (page < lastPositionPage) {
        expect(content).toMatch(line(`Übertrag auf Seite ${page + 1}`, money(carry(page))));
        expectedCarries++;
      }
      if (page > 1 && page <= lastPositionPage) {
        expect(content).toMatch(line(`Übertrag von Seite ${page - 1}`, money(carry(page - 1))));
        expectedCarries++;
      }
    }
    expect(text.match(/Übertrag (auf|von) Seite/g) ?? []).toHaveLength(expectedCarries);
    if (doc.items.length > 10) expect(expectedCarries).toBeGreaterThanOrEqual(2); // really multi-page
  });
});
