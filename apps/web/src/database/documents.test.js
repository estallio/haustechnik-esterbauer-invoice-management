import { beforeEach, describe, expect, it } from 'vitest';

import { db } from './db';
import {
  createDocument,
  createInvoiceFromOffer,
  deleteDocument,
  duplicateDocument,
  exportDump,
  importDump,
  loadDocument,
  loadDocuments,
  parseDump,
  saveDocument,
} from './documents';
import { INVOICE, OFFER, POSITION } from './constants';
import { legacyRxdbDump } from '../test/fixtures/legacyDocuments';

const position = (price, amount) => ({
  id: `${price}-${amount}`,
  type: POSITION,
  pos: '1.',
  title: 'Test',
  price,
  amount,
  unit: 'PIECES',
  text: '',
  alternatives: [],
});

beforeEach(async () => {
  await db.documents.clear();
});

describe('documents repository', () => {
  it('creates documents with defaults', async () => {
    const { response } = await createDocument(OFFER);
    expect(response.document).toMatchObject({
      type: OFFER,
      headline: 'Angebot',
      tax: 20,
      deletedAt: -1,
      amount: 0,
    });
    expect(response.document.id).toMatch(/^OFFER-/);
  });

  it('saves and recomputes the net amount', async () => {
    const { response } = await createDocument(INVOICE);
    const saved = await saveDocument({
      ...response.document,
      positions: [position(10, 2), position(2.5, 4)],
    });
    expect(saved.response.document.amount).toBe(30);
    expect(
      (await loadDocument(response.document.id)).response.document.amount,
    ).toBe(30);
  });

  it('returns an error for unknown documents', async () => {
    expect(await loadDocument('nope')).toEqual({
      error: 'Laden fehlgeschlagen',
    });
  });

  it('filters and sorts documents, hides deleted ones', async () => {
    const a = (await createDocument(INVOICE)).response.document;
    const b = (await createDocument(OFFER)).response.document;
    await saveDocument({
      ...a,
      date: 100,
      customer: { name: 'Huber' },
      documentId: 'R-1',
    });
    await saveDocument({ ...b, date: 200, customer: { name: 'Maier' } });

    let docs = (await loadDocuments()).response.documents;
    expect(docs.map((d) => d.id)).toEqual([b.id, a.id]);

    docs = (await loadDocuments({ customerName: 'hub' })).response.documents;
    expect(docs.map((d) => d.id)).toEqual([a.id]);

    docs = (await loadDocuments({ type: OFFER })).response.documents;
    expect(docs.map((d) => d.id)).toEqual([b.id]);

    // special regex characters must not break the search
    docs = (await loadDocuments({ documentId: '(' })).response.documents;
    expect(docs).toEqual([]);

    await deleteDocument(a.id);
    docs = (await loadDocuments()).response.documents;
    expect(docs.map((d) => d.id)).toEqual([b.id]);
  });

  it('duplicates documents and converts offers into invoices', async () => {
    const offer = (await createDocument(OFFER)).response.document;
    await saveDocument({ ...offer, positions: [position(100, 1)] });

    const copy = (await duplicateDocument(offer.id)).response.document;
    expect(copy.id).not.toBe(offer.id);
    expect(copy.type).toBe(OFFER);
    expect(copy.amount).toBe(100);

    const invoice = (await createInvoiceFromOffer(offer.id)).response.document;
    expect(invoice.type).toBe(INVOICE);
    expect(invoice.headline).toBe('Rechnung');
    expect(invoice.footerText).toMatch(/Vielen Dank/);
  });
});

describe('export / import', () => {
  it('round-trips the new export format', async () => {
    const doc = (await createDocument(INVOICE)).response.document;
    await saveDocument({ ...doc, positions: [position(5, 5)] });

    const dump = await exportDump();
    await db.documents.clear();
    expect(await importDump(JSON.parse(JSON.stringify(dump)))).toBe(1);

    const loaded = (await loadDocument(doc.id)).response.document;
    expect(loaded.amount).toBe(25);
  });

  it('imports the RxDB dump of the old Electron app', async () => {
    expect(await importDump(legacyRxdbDump)).toBe(2);

    const invoice = (await loadDocument('INVOICE-abc123')).response.document;
    expect(invoice._rev).toBeUndefined();
    expect(invoice.customer.name).toBe('Max Mustermann');
    expect(invoice.positions).toHaveLength(4);
    expect(invoice.amount).toBe(8500 + 65.5 * 12);

    const offer = (await loadDocument('OFFER-old0')).response.document;
    expect(offer.tax).toBe(20);
    expect(offer.customer.address).toBe('');
  });

  it('rejects unknown files', () => {
    expect(() => parseDump({ foo: 1 })).toThrow('Unbekanntes Export-Format');
  });
});
