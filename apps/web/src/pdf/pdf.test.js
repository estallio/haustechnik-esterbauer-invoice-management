// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import pdfmake from 'pdfmake';

import { buildDocDefinition, getPdfFileName, setFontData } from './index';
import { FONTS } from './constants';
import { legacyRxdbDump } from '../test/fixtures/legacyDocuments';
import { GROUP, POSITION } from '../database/constants';

const fontDir = path.resolve(__dirname, 'fonts');
const fontFiles = Object.fromEntries(
  [
    'Exo/Exo-Medium.ttf',
    ...['Light', 'LightItalic', 'Regular', 'Italic', 'Semibold'].map(
      (v) => `OpenSans/OpenSans-${v}.ttf`,
    ),
  ].map((file) => [
    path.basename(file),
    fs.readFileSync(path.join(fontDir, file)),
  ]),
);

const render = async (docDefinition) => {
  const buffer = await pdfmake.createPdf(docDefinition).getBuffer();
  const pages = (buffer.toString('latin1').match(/\/Type \/Page\b/g) || [])
    .length;
  return { buffer, pages };
};

const longDocument = (count) => ({
  ...legacyRxdbDump.docs[0],
  positions: Array.from({ length: count }, (_, i) =>
    i % 10 === 0
      ? {
          id: `g${i}`,
          type: GROUP,
          pos: `${i / 10 + 1}.`,
          title: `Gruppe ${i / 10 + 1}`,
        }
      : {
          id: `p${i}`,
          type: POSITION,
          pos: `${Math.floor(i / 10) + 1}.${i % 10}`,
          title: `Position ${i} mit einem etwas längeren Titel`,
          price: 12.5,
          amount: 2,
          unit: 'PIECES',
          text: i % 3 === 0 ? 'Zusatztext\nüber zwei Zeilen' : '',
          alternatives: [],
        },
  ),
});

beforeAll(() => {
  setFontData(fontFiles);
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy(() => true);
  pdfmake.setFonts(
    Object.fromEntries(
      Object.entries(FONTS).map(([name, variants]) => [
        name,
        Object.fromEntries(
          Object.entries(variants).map(([k, file]) => [
            k,
            path.join(
              fontDir,
              file.startsWith('Exo') ? 'Exo' : 'OpenSans',
              file,
            ),
          ]),
        ),
      ]),
    ),
  );
});

describe('PDF generation', () => {
  it('builds a file name without forbidden characters', () => {
    expect(
      getPdfFileName({ ...legacyRxdbDump.docs[0], customer: { name: 'A/B' } }),
    ).toBe('Rechnung_2021-042_A-B_10.10.2021.pdf');
  });

  it('renders a short invoice on one page', async () => {
    const { buffer, pages } = await render(
      buildDocDefinition(legacyRxdbDump.docs[0]),
    );
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pages).toBe(1);
  });

  it('breaks long invoices over several pages and repeats the table header', async () => {
    const definition = buildDocDefinition(longDocument(80));
    const headers = JSON.stringify(definition.content).match(
      /"Bezeichnung"/g,
    ).length;
    const { buffer, pages } = await render(definition);
    // SAMPLE_PDF_DIR=/some/dir pnpm test -> writes the PDF for visual checks
    if (process.env.SAMPLE_PDF_DIR) {
      fs.writeFileSync(
        path.join(process.env.SAMPLE_PDF_DIR, 'sample-long.pdf'),
        buffer,
      );
    }
    expect(pages).toBeGreaterThan(1);
    // one table header per page with positions
    expect(headers).toBeGreaterThanOrEqual(pages - 1);
  });
});
