import dayjs from 'dayjs';
import { nanoid } from 'nanoid';

import { db } from './db';
import { INVOICE, OFFER, POSITION } from './constants';

import { parseUnixFromString } from '../utils/timeUtils';
import { textToNumber } from '../utils/numberUtils';
import { getDocumentTypeName } from '../utils/documentUtils';

export const EXPORT_FORMAT = 'haustechnik-esterbauer-invoices';
export const EXPORT_VERSION = 2;

const INVOICE_FOOTER_TEXT = `Vielen Dank für Ihren Auftrag!
Zahlbar innerhalb von 14 Tagen nach Rechnungserhalt, 2% Skonto innerhalb von 8 Tagen nach Rechnungserhalt.
Es gelten die allgemeinen Geschäftsbedingungen, die Sie unter www.haustechnik-esterbauer.at finden.`;

const OFFER_FOOTER_TEXT = `Im Angebot sind keine Stemm-, Maurer- oder Elektroarbeiten enthalten.
Abrechnung erfolgt nach tatsächlichem Aufwand.
Angebot gültig bis

Für Fragen stehen wir Ihnen jederzeit zur Verfügung!
Mit freundlichen Grüßen

Es gelten die allgemeinen Geschäftsbedingungen, die Sie unter www.haustechnik-esterbauer.at finden.`;

const now = () => dayjs().unix();

export const createEmptyDocument = (type = INVOICE) => ({
  id: `${type}-${nanoid()}`,
  documentId: '',
  date: now(),
  createdAt: now(),
  updatedAt: now(),
  deletedAt: -1,
  type,
  customer: { name: '', address: '' },
  subject: '',
  headline: getDocumentTypeName(type),
  headerText: '',
  tax: 20,
  positions: [],
  footerText: type === INVOICE ? INVOICE_FOOTER_TEXT : OFFER_FOOTER_TEXT,
  amount: 0,
});

// net amount, denormalized for searching/sorting
export const calculateAmount = (positions = []) =>
  positions
    .filter((item) => item.type === POSITION)
    .reduce((sum, item) => sum + item.amount * item.price, 0);

const withComputedFields = (document) => ({
  ...document,
  amount: calculateAmount(document.positions),
  updatedAt: now(),
});

const run = async (errorMessage, fn) => {
  try {
    return { response: await fn() };
  } catch (ex) {
    console.error(ex);
    return { error: errorMessage };
  }
};

const getExisting = async (id) => {
  const doc = await db.documents.get(id);
  if (!doc) throw new Error(`Document ${id} not found`);
  return doc;
};

export const saveDocument = (document) =>
  run('Speichern fehlgeschlagen', async () => {
    const existing = await getExisting(document.id);
    const { _id, _rev, ...data } = document;
    const updated = withComputedFields({
      ...existing,
      ...data,
      createdAt: existing.createdAt,
    });
    await db.documents.put(updated);
    return { document: updated };
  });

export const createDocument = (type = INVOICE) =>
  run('Speichern fehlgeschlagen', async () => {
    const doc = withComputedFields(createEmptyDocument(type));
    await db.documents.add(doc);
    return { document: doc };
  });

export const createOffer = () => createDocument(OFFER);
export const createInvoice = () => createDocument(INVOICE);

const includesIgnoreCase = (value, search) =>
  `${value ?? ''}`.toLowerCase().includes(`${search}`.toLowerCase());

export const filterDocuments = (documents, searchParams = {}) => {
  const {
    documentId,
    subject,
    type,
    customerName,
    dateFrom,
    dateTo,
    amountFrom,
    amountTo,
  } = searchParams;

  const from = dateFrom ? parseUnixFromString(dateFrom) : null;
  const to = dateTo ? parseUnixFromString(dateTo) : null;
  const minAmount = amountFrom ? textToNumber(amountFrom) : null;
  const maxAmount = amountTo ? textToNumber(amountTo) : null;

  return documents.filter(
    (doc) =>
      doc.deletedAt < 0 &&
      (!type || doc.type === type) &&
      (!documentId || includesIgnoreCase(doc.documentId, documentId)) &&
      (!subject || includesIgnoreCase(doc.subject, subject)) &&
      (!customerName || includesIgnoreCase(doc.customer?.name, customerName)) &&
      (from === null || doc.date >= from) &&
      (to === null || doc.date <= to) &&
      (minAmount === null || doc.amount >= minAmount) &&
      (maxAmount === null || doc.amount <= maxAmount),
  );
};

export const loadDocuments = (searchParams = {}) =>
  run('Laden fehlgeschlagen', async () => {
    const all = await db.documents.orderBy('date').reverse().toArray();
    return { documents: filterDocuments(all, searchParams) };
  });

export const loadDocument = (id) =>
  run('Laden fehlgeschlagen', async () => ({
    document: await getExisting(id),
  }));

export const deleteDocument = (id) =>
  run('Löschen fehlgeschlagen', async () => {
    const existing = await getExisting(id);
    const updated = { ...existing, deletedAt: now(), updatedAt: now() };
    await db.documents.put(updated);
    return { document: updated };
  });

export const duplicateDocument = (id, type = null, date = null) =>
  run('Duplizieren fehlgeschlagen', async () => {
    const { id: _oldId, ...data } = await getExisting(id);
    const targetType = type || data.type;

    // offer -> invoice: adapt untouched headline and footer
    if (data.type === OFFER && targetType === INVOICE) {
      if (data.headline === getDocumentTypeName(OFFER)) {
        data.headline = getDocumentTypeName(INVOICE);
      }
      data.footerText = INVOICE_FOOTER_TEXT;
    }

    const doc = withComputedFields({
      ...createEmptyDocument(targetType),
      ...data,
      id: `${targetType}-${nanoid()}`,
      type: targetType,
      date: date || data.date,
      createdAt: now(),
      deletedAt: -1,
    });

    await db.documents.add(doc);
    return { document: doc };
  });

export const createInvoiceFromOffer = (id) =>
  duplicateDocument(id, INVOICE, now());

/**
 * EXPORT / IMPORT
 */

export const exportDump = async () => ({
  format: EXPORT_FORMAT,
  version: EXPORT_VERSION,
  exportedAt: new Date().toISOString(),
  documents: await db.documents.toArray(),
});

const toNumber = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

// Brings documents from any known export format/version into the current shape.
export const migrateDocument = (raw) => {
  const type = raw.type === OFFER ? OFFER : INVOICE;
  const base = createEmptyDocument(type);

  const positions = (raw.positions || []).map((position) => ({
    ...position,
    price: toNumber(position.price),
    amount: toNumber(position.amount),
    text: position.text ?? '',
    alternatives: (position.alternatives || []).map((alternative) => ({
      ...alternative,
      price: toNumber(alternative.price),
      amount: toNumber(alternative.amount),
      text: alternative.text ?? '',
    })),
  }));

  return {
    ...base,
    ...raw,
    id: raw.id || raw._id || base.id,
    type,
    customer: { ...base.customer, ...(raw.customer || {}) },
    // schema v0 (RxDB) had no tax field
    tax: raw.tax === undefined ? 20 : toNumber(raw.tax, 20),
    deletedAt: raw.deletedAt === undefined ? -1 : raw.deletedAt,
    positions,
    amount: calculateAmount(positions),
  };
};

// Accepts the new export format and the RxDB JSON dump of the old Electron app
// ({ name: 'documents', schemaHash, docs: [...] }).
export const parseDump = (dump) => {
  const json = typeof dump === 'string' ? JSON.parse(dump) : dump;

  let docs;
  if (json?.format === EXPORT_FORMAT) docs = json.documents;
  else if (Array.isArray(json?.docs)) docs = json.docs;
  else if (Array.isArray(json)) docs = json;

  if (!Array.isArray(docs)) {
    throw new Error('Unbekanntes Export-Format');
  }

  return docs.map(({ _rev, _deleted, _attachments, _meta, ...doc }) =>
    migrateDocument(doc),
  );
};

export const importDump = async (dump) => {
  const documents = parseDump(dump);

  await db.transaction('rw', db.documents, async () => {
    await db.documents.clear();
    await db.documents.bulkPut(documents);
  });

  return documents.length;
};
