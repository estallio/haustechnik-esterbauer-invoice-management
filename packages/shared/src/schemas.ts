// Domänenmodell als zod-Schemas. Beträge in Cent (Ganzzahl), Mengen als Dezimalzahl (max. 3 Stellen),
// Prozentsätze als Dezimalzahl (max. 2 Stellen).
import { z } from 'zod'

import { hasMaxDecimals } from './money.ts'
import { UNITS } from './units.ts'

// ---------- Grundtypen ----------

const roundTo = (value: number, decimals: number) => Math.round(value * 10 ** decimals) / 10 ** decimals

export const IdSchema = z.string().min(1)

/** Kalenderdatum `YYYY-MM-DD`. */
export const IsoDateSchema = z.iso.date()

/** Zeitstempel ISO 8601 mit Zeitzone. */
export const IsoDateTimeSchema = z.iso.datetime({ offset: true })

/** Betrag in Cent (Ganzzahl, darf negativ sein, z. B. Gutschrift/Abzug). */
export const CentsSchema = z.int()

/**
 * Obergrenzen der Eingaben (Beträge bleiben damit weit unter `Number.MAX_SAFE_INTEGER` und passen in `bigint`-
 * Spalten). Größere Werte sind Tippfehler und werden als Eingabefehler (422) gemeldet, nicht gespeichert.
 */
export const MAX_QUANTITY = 1_000_000
/** Höchster Einzelpreis: 10 Mio. € (in Cent). */
export const MAX_UNIT_PRICE_CENTS = 1_000_000_000
/** Rabatte: Betrag höchstens 999,99 % (Werte außerhalb 0–100 meldet die Prüfung `DISCOUNT_OUT_OF_RANGE`). */
export const MAX_DISCOUNT_PERCENT = 999.99
/** Höchste Belegsumme (netto/brutto): 10 Mrd. € (in Cent) – prüft die API nach der Berechnung. */
export const MAX_DOCUMENT_TOTAL_CENTS = 1_000_000_000_000

/** Einzelpreis in Cent (darf negativ sein), Betrag höchstens `MAX_UNIT_PRICE_CENTS`. */
export const UnitPriceCentsSchema = z
  .int()
  .min(-MAX_UNIT_PRICE_CENTS, { message: 'Einzelpreis: höchstens 10.000.000,00 € (Betrag)' })
  .max(MAX_UNIT_PRICE_CENTS, { message: 'Einzelpreis: höchstens 10.000.000,00 € (Betrag)' })

/** Menge mit höchstens 3 Nachkommastellen (darf negativ sein), Betrag höchstens `MAX_QUANTITY`. */
export const QuantitySchema = z
  .number()
  .min(-MAX_QUANTITY, { message: 'Menge: höchstens 1.000.000 (Betrag)' })
  .max(MAX_QUANTITY, { message: 'Menge: höchstens 1.000.000 (Betrag)' })
  .refine((value) => hasMaxDecimals(value, 3), { message: 'Menge: höchstens 3 Nachkommastellen' })
  .overwrite((value) => roundTo(value, 3)) // Gleitkommarauschen entfernen (0.1 + 0.2 → 0.3)

/** Prozentsatz 0–100 mit höchstens 2 Nachkommastellen. */
export const PercentSchema = z
  .number()
  .min(0)
  .max(100)
  .refine((value) => hasMaxDecimals(value, 2), { message: 'Prozent: höchstens 2 Nachkommastellen' })
  .overwrite((value) => roundTo(value, 2))

/**
 * Rabatt in Prozent mit höchstens 2 Nachkommastellen. Bewusst ohne Bereichsgrenze 0–100 (Grundsatz „frei
 * bearbeitbar“): Werte unter 0 oder über 100 meldet die Prüfung `DISCOUNT_OUT_OF_RANGE` (siehe `checks.ts`). Nur
 * Beträge über 999,99 % sind Eingabefehler (passen nicht in die Datenbank).
 */
export const DiscountPercentSchema = z
  .number()
  .min(-MAX_DISCOUNT_PERCENT, { message: 'Rabatt: höchstens 999,99 % (Betrag)' })
  .max(MAX_DISCOUNT_PERCENT, { message: 'Rabatt: höchstens 999,99 % (Betrag)' })
  .refine((value) => hasMaxDecimals(value, 2), { message: 'Rabatt: höchstens 2 Nachkommastellen' })
  .overwrite((value) => roundTo(value, 2))

export const UnitSchema = z.enum(UNITS)

export const DOCUMENT_TYPES = ['OFFER', 'INVOICE'] as const
export const DocumentTypeSchema = z.enum(DOCUMENT_TYPES)
export type DocumentType = z.infer<typeof DocumentTypeSchema>

export const OFFER_STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'INVOICED'] as const
export const OfferStatusSchema = z.enum(OFFER_STATUSES)
export type OfferStatus = z.infer<typeof OfferStatusSchema>

export const INVOICE_STATUSES = ['DRAFT', 'SENT', 'PAID', 'CANCELLED'] as const
export const InvoiceStatusSchema = z.enum(INVOICE_STATUSES)
export type InvoiceStatus = z.infer<typeof InvoiceStatusSchema>

// ---------- Positionen ----------

/**
 * Preisherkunft einer Position (intern, wird nie gedruckt): woher Listen- und Einkaufspreis stammen, z. B. aus dem
 * Datanorm-Katalog eines Großhändlers. Momentaufnahme – spätere Katalogänderungen ändern die Position nicht.
 */
export const PriceSourceSchema = z.object({
  /** Lieferant (Katalog), falls bekannt. */
  supplierId: IdSchema.nullable(),
  supplierName: z.string(),
  articleNo: z.string(),
  /** Listenpreis je Einheit in Cent (null: nur Nettopreis bekannt). */
  listPriceCents: z.int().nullable(),
  /** Einkaufspreis je Einheit in Cent (null: unbekannt, z. B. Rabattgruppe fehlt). */
  purchasePriceCents: z.int().nullable(),
  /** Catalog units one unit of the position stands for (100 for „100 Stk“); missing = 1. */
  unitQuantity: z.int().positive().optional(),
  /** Aufschlag auf den Einkaufspreis in Prozent, wenn der Verkaufspreis so vorgeschlagen wurde (nur Vorschlag). */
  markupPercent: z.number().nullable().optional(),
  /** `catalog` = Datanorm, `live` = Webshop-Abfrage, `manual` = von Hand eingetragen. */
  origin: z.enum(['catalog', 'live', 'manual']),
  /** Stand des Preises (Datum des Katalogs bzw. der Abfrage). */
  date: IsoDateSchema,
})
export type PriceSource = z.infer<typeof PriceSourceSchema>

/** Alternative zu einer Position: wird angezeigt, zählt aber nicht zur Summe. */
export const AlternativeSchema = z.object({
  id: IdSchema,
  title: z.string(),
  /** Zusatztext, mehrzeilig. */
  text: z.string().default(''),
  quantity: QuantitySchema,
  unit: UnitSchema,
  unitPriceCents: UnitPriceCentsSchema,
  /** Rabatt in Prozent auf diese Zeile. */
  discountPercent: DiscountPercentSchema.default(0),
  /** Preisherkunft (Katalog/Einkaufspreis), intern; fehlt bei frei erfassten Positionen. */
  priceSource: PriceSourceSchema.nullable().optional(),
})
export type Alternative = z.infer<typeof AlternativeSchema>

export const PositionSchema = AlternativeSchema.extend({
  type: z.literal('POSITION'),
  alternatives: z.array(AlternativeSchema).default([]),
})
export type Position = z.infer<typeof PositionSchema>

export const GroupSchema = z.object({
  id: IdSchema,
  type: z.literal('GROUP'),
  title: z.string(),
})
export type Group = z.infer<typeof GroupSchema>

export const DocumentItemSchema = z.discriminatedUnion('type', [GroupSchema, PositionSchema])
export type DocumentItem = z.infer<typeof DocumentItemSchema>

/**
 * Flache Liste aus Gruppen und Positionen (wie in der alten App): Eine Gruppe gilt bis zur nächsten.
 * IDs (inkl. Alternativen) sind eindeutig. Die Gruppenregel (gibt es Gruppen, soll das erste Element eine Gruppe
 * sein) blockiert nicht, sondern ist eine Prüfung (`GROUP_NOT_FIRST` in `checks.ts`).
 */
export const DocumentItemsSchema = z.array(DocumentItemSchema).superRefine((items, ctx) => {
  const seen = new Set<string>()
  const check = (id: string, path: (string | number)[]) => {
    if (seen.has(id)) ctx.addIssue({ code: 'custom', message: `Doppelte ID: ${id}`, path })
    seen.add(id)
  }
  items.forEach((item, index) => {
    check(item.id, [index, 'id'])
    if (item.type === 'POSITION') {
      item.alternatives.forEach((alternative, altIndex) =>
        check(alternative.id, [index, 'alternatives', altIndex, 'id']),
      )
    }
  })
})

// ---------- Kunde, Leistungszeitraum ----------

/** Kundendaten, wie sie zum Zeitpunkt des Belegs galten (Momentaufnahme, kein Verweis). */
export const CustomerSnapshotSchema = z.object({
  /** Name, ggf. mehrzeilig (z. B. Firma + Ansprechperson). */
  name: z.string(),
  /** Anschrift, mehrzeilig. */
  address: z.string().default(''),
  /** UID-Nummer des Empfängers (bei Rechnungen ab 10.000 € brutto Pflicht). */
  uid: z.string().min(1).nullable().default(null),
  /** Kundennummer, wird im Belegkopf als „Kundennummer“ angezeigt (z. B. `K-0412`). */
  customerNumber: z.string().min(1).nullable().default(null),
  /** Unternehmen (hat ggf. eine UID); Privatkunden haben keine UID. */
  isBusiness: z.boolean().default(false),
})
export type CustomerSnapshot = z.infer<typeof CustomerSnapshotSchema>

/**
 * Leistungsdatum/-zeitraum: ein Tag, ein Zeitraum von–bis oder Freitext (z. B. „KW 16–18/2027“).
 */
export const ServicePeriodSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('DATE'), date: IsoDateSchema }),
  z
    .object({ kind: z.literal('RANGE'), from: IsoDateSchema, to: IsoDateSchema })
    .refine((range) => range.from <= range.to, { message: 'Leistungszeitraum: „von“ liegt nach „bis“', path: ['to'] }),
  z.object({ kind: z.literal('TEXT'), text: z.string().min(1) }),
])
export type ServicePeriod = z.infer<typeof ServicePeriodSchema>

/**
 * Standort (Baustelle/Adresse) eines Kunden, wie er zum Zeitpunkt des Belegs galt (Momentaufnahme, wie `customer`).
 * Wird derzeit nicht gedruckt (nur Suche/Listen).
 */
export const SiteSnapshotSchema = z.object({
  /** Bezeichnung, z. B. „Baustelle Leonding“. */
  name: z.string(),
  /** Anschrift, mehrzeilig. */
  address: z.string().default(''),
})
export type SiteSnapshot = z.infer<typeof SiteSnapshotSchema>

// ---------- Beleg ----------

const DocumentBaseSchema = z.object({
  id: IdSchema,
  /** Belegnummer; `null` bei Entwürfen ohne Nummer. Eindeutigkeit prüft DB/API. */
  number: z.string().min(1).nullable().default(null),
  date: IsoDateSchema,
  /** Leistungsdatum/-zeitraum; optional (bei Rechnungen meldet eine Warnung, wenn er fehlt). */
  servicePeriod: ServicePeriodSchema.nullable().default(null),
  customer: CustomerSnapshotSchema,
  /** Standort des Kunden (Momentaufnahme); `null` = keiner. */
  site: SiteSnapshotSchema.nullable().default(null),
  /** Betreff; für Suche/Listen, im PDF gedruckt, wenn gesetzt. */
  subject: z.string().default(''),
  /** Interne Projektbezeichnung (z. B. „Berger Leonding Bad“); nur für Suche/Listen, nicht im PDF. */
  projectName: z.string().default(''),
  /** Überschrift unter „Angebot“/„Rechnung“ im PDF. */
  headline: z.string().default(''),
  headerText: z.string().default(''),
  footerText: z.string().default(''),
  /** USt.-Satz in Prozent. */
  vatRate: PercentSchema.default(20),
  /** Rabatt auf die Summe der Positionen (vor USt.) in Prozent. */
  discountPercent: DiscountPercentSchema.default(0),
  /**
   * ERWEITERT / AUSGEBLENDET (nur bei Bedarf in der UI zeigen; Standard `false`, dann ändert sich nichts):
   * Übergang der Steuerschuld (Reverse Charge, § 19 Abs. 1a UStG – Bauleistungen an Unternehmer): Die USt. ist 0
   * (der Empfänger schuldet sie), die UID des Empfängers ist Pflicht, das PDF druckt
   * „Übergang der Steuerschuld gemäß § 19 Abs. 1a UStG“. `vatRate` bleibt gespeichert, zählt aber nicht.
   */
  reverseCharge: z
    .boolean()
    .default(false)
    .describe('Erweitert (ausgeblendet): Übergang der Steuerschuld § 19 Abs. 1a UStG – USt. 0. Standard false; normalerweise weglassen.'),
  items: DocumentItemsSchema.default([]),
  /** Herkunft, z. B. das Angebot, aus dem eine Rechnung erzeugt wurde. */
  sourceDocumentId: IdSchema.nullable().default(null),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  /**
   * Zeitpunkt des ersten Ausstellens (endgültiges PDF erzeugt und gespeichert, Nummer vergeben); `null` = noch nicht
   * ausgestellt. Wird vom System gesetzt. Löschen ist endgültig – es gibt kein `deletedAt`.
   */
  issuedAt: IsoDateTimeSchema.nullable().default(null),
})

export const OfferSchema = DocumentBaseSchema.extend({
  type: z.literal('OFFER'),
  status: OfferStatusSchema.default('DRAFT'),
  /** „Gültig bis“. */
  validUntil: IsoDateSchema.nullable().default(null),
})
export type Offer = z.infer<typeof OfferSchema>

export const InvoiceSchema = DocumentBaseSchema.extend({
  type: z.literal('INVOICE'),
  status: InvoiceStatusSchema.default('DRAFT'),
})
export type Invoice = z.infer<typeof InvoiceSchema>

export const DocumentSchema = z.discriminatedUnion('type', [OfferSchema, InvoiceSchema])
export type Document = z.infer<typeof DocumentSchema>
/** Eingabeform (Felder mit Standardwert dürfen fehlen). */
export type DocumentInput = z.input<typeof DocumentSchema>
export type OfferInput = z.input<typeof OfferSchema>
export type InvoiceInput = z.input<typeof InvoiceSchema>

// ---------- Anzeige ----------

export const DOCUMENT_TYPE_LABELS: Readonly<Record<DocumentType, string>> = {
  OFFER: 'Angebot',
  INVOICE: 'Rechnung',
}

export const OFFER_STATUS_LABELS: Readonly<Record<OfferStatus, string>> = {
  DRAFT: 'In Arbeit',
  SENT: 'Beim Kunden',
  ACCEPTED: 'Angenommen',
  REJECTED: 'Abgelehnt',
  INVOICED: 'Verrechnet',
}

export const INVOICE_STATUS_LABELS: Readonly<Record<InvoiceStatus, string>> = {
  DRAFT: 'In Arbeit',
  SENT: 'Wartet auf Zahlung',
  PAID: 'Bezahlt',
  CANCELLED: 'Storniert',
}

export function statusLabel(document: Pick<Offer, 'type' | 'status'> | Pick<Invoice, 'type' | 'status'>): string {
  return document.type === 'OFFER' ? OFFER_STATUS_LABELS[document.status] : INVOICE_STATUS_LABELS[document.status]
}
