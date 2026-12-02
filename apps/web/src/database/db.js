import Dexie from 'dexie';

// Single local IndexedDB database. Will be replaced/complemented by the
// server API later – keep all access inside src/database/documents.js.
export const db = new Dexie('haustechnik-esterbauer-invoices');

db.version(1).stores({
  // primary key first, then indexed fields used for sorting/filtering
  documents: 'id, documentId, type, date, amount, deletedAt',
});
