// Standardtexte und leere Belege (Texte aus der alten App, `apps/web/src/database/documents.js`).
import { isoDateInTimeZone } from './dates.ts'
import { DOCUMENT_TYPE_LABELS, DocumentSchema } from './schemas.ts'
import type { Document, DocumentType } from './schemas.ts'

export const DEFAULT_VAT_RATE = 20

export const DEFAULT_INVOICE_FOOTER_TEXT = `Vielen Dank für Ihren Auftrag!
Zahlbar innerhalb von 14 Tagen nach Rechnungserhalt, 2% Skonto innerhalb von 8 Tagen nach Rechnungserhalt.
Es gelten die allgemeinen Geschäftsbedingungen, die Sie unter www.haustechnik-esterbauer.at finden.`

export const DEFAULT_OFFER_FOOTER_TEXT = `Im Angebot sind keine Stemm-, Maurer- oder Elektroarbeiten enthalten.
Abrechnung erfolgt nach tatsächlichem Aufwand.
Angebot gültig bis

Für Fragen stehen wir Ihnen jederzeit zur Verfügung!
Mit freundlichen Grüßen

Es gelten die allgemeinen Geschäftsbedingungen, die Sie unter www.haustechnik-esterbauer.at finden.`

/** Standard-Einleitung eines Angebots. */
export const DEFAULT_OFFER_HEADER_TEXT = 'Vielen Dank für Ihre Anfrage. Gerne bieten wir Ihnen folgende Leistungen an:'

/** Standard-Einleitung einer Rechnung (z. B. nach dem Umwandeln eines Angebots). */
export const DEFAULT_INVOICE_HEADER_TEXT = 'Für die durchgeführten Arbeiten erlauben wir uns, wie folgt zu verrechnen:'

export function defaultFooterText(type: DocumentType): string {
  return type === 'INVOICE' ? DEFAULT_INVOICE_FOOTER_TEXT : DEFAULT_OFFER_FOOTER_TEXT
}

/** Erzeugt eine neue ID (UUID). Für Tests per Option ersetzbar. */
export function randomId(): string {
  return globalThis.crypto.randomUUID()
}

export interface CreateDocumentOptions {
  id?: string
  /** Zeitstempel für createdAt/updatedAt (ISO). Standard: jetzt. */
  now?: string
  /** Belegdatum. Standard: Datum von `now` in Wien. */
  date?: string
}

/**
 * Leerer Beleg wie in der alten App: Überschrift = Belegart, Standard-Fußtext, 20 % USt.; Angebote bekommen die
 * Standard-Einleitung (`DEFAULT_OFFER_HEADER_TEXT`, frei änderbar).
 */
export function createEmptyDocument(type: DocumentType, options: CreateDocumentOptions = {}): Document {
  const now = options.now ?? new Date().toISOString()
  return DocumentSchema.parse({
    id: options.id ?? randomId(),
    type,
    date: options.date ?? isoDateInTimeZone(now),
    customer: { name: '', address: '' },
    headline: DOCUMENT_TYPE_LABELS[type],
    headerText: type === 'OFFER' ? DEFAULT_OFFER_HEADER_TEXT : '',
    footerText: defaultFooterText(type),
    vatRate: DEFAULT_VAT_RATE,
    createdAt: now,
    updatedAt: now,
  })
}
