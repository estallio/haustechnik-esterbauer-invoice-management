// Daten für das PDF-Template `apps/pdf/templates/invoice-v2.typ` (Format wie `sample-v2.json`
// bzw. `company.example.json`). Das Template rechnet selbst; hier werden nur Rohdaten geliefert.
import { z } from 'zod'

import { formatDate } from './dates.ts'
import { centsToEuros } from './money.ts'
import { derivePositionNumbers } from './positionNumbers.ts'
import { DocumentTypeSchema, UnitSchema } from './schemas.ts'
import type { Alternative, Document, ServicePeriod } from './schemas.ts'

/** Firmendaten für Kopf und Fußzeile des PDFs (`--input company=…`). */
export const CompanySchema = z.object({
  name: z.string(),
  /** Straße */
  address: z.string(),
  /** PLZ und Ort */
  place: z.string(),
  tel: z.string(),
  email: z.string(),
  website: z.string(),
  iban: z.string(),
  bic: z.string(),
  /** UID des Absenders */
  uid: z.string(),
})
export type Company = z.infer<typeof CompanySchema>

export const TypstAlternativeSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Einzelpreis in Euro */
  price: z.number(),
  /** Menge */
  amount: z.number(),
  unit: UnitSchema,
  /** Rabatt in Prozent; fehlt bei 0. */
  discount: z.number().optional(),
  text: z.string(),
})
export type TypstAlternative = z.infer<typeof TypstAlternativeSchema>

export const TypstGroupSchema = z.object({
  id: z.string(),
  type: z.literal('GROUP'),
  /** „1.“ */
  pos: z.string(),
  title: z.string(),
})
export type TypstGroup = z.infer<typeof TypstGroupSchema>

export const TypstPositionSchema = TypstAlternativeSchema.extend({
  type: z.literal('POSITION'),
  /** „1.“ bzw. „1.1“ */
  pos: z.string(),
  alternatives: z.array(TypstAlternativeSchema),
})
export type TypstPosition = z.infer<typeof TypstPositionSchema>

/** Belegdaten für das Template (`--input data=…`). */
export const TypstDocumentDataSchema = z.object({
  type: DocumentTypeSchema,
  /** Belegnummer; leer bei Entwürfen ohne Nummer. */
  documentId: z.string(),
  /** `TT.MM.JJJJ` */
  date: z.string(),
  validUntil: z.string().optional(),
  /** Printed customer number. Template key stays `customerId` (the Typst template reads it); the domain field is `customer.customerNumber`. */
  customerId: z.string().optional(),
  servicePeriod: z.string().optional(),
  customer: z.object({
    name: z.string(),
    address: z.string(),
    /** UID des Empfängers – vom Template derzeit noch nicht angezeigt. */
    uid: z.string().optional(),
  }),
  /** Betreff; fehlt, wenn leer. */
  subject: z.string().optional(),
  headline: z.string(),
  headerText: z.string(),
  /** USt.-Satz in Prozent */
  tax: z.number(),
  /** Belegrabatt in Prozent; fehlt bei 0. */
  discount: z.number().optional(),
  positions: z.array(z.discriminatedUnion('type', [TypstGroupSchema, TypstPositionSchema])),
  footerText: z.string(),
})
export type TypstDocumentData = z.infer<typeof TypstDocumentDataSchema>

/** Request-Body des PDF-Dienstes (`apps/pdf`): beide Template-Eingaben. */
export const TypstInputSchema = z.object({
  data: TypstDocumentDataSchema,
  company: CompanySchema,
})
export type TypstInput = z.infer<typeof TypstInputSchema>

/** Leistungsdatum/-zeitraum als Text: `12.03.2027`, `01.03.2027 – 15.03.2027` oder Freitext. */
export function formatServicePeriod(period: ServicePeriod): string {
  switch (period.kind) {
    case 'DATE':
      return formatDate(period.date)
    case 'RANGE':
      return period.from === period.to ? formatDate(period.from) : `${formatDate(period.from)} – ${formatDate(period.to)}`
    case 'TEXT':
      return period.text
  }
}

function toTypstLine(line: Alternative): TypstAlternative {
  return {
    id: line.id,
    title: line.title,
    price: centsToEuros(line.unitPriceCents),
    amount: line.quantity,
    unit: line.unit,
    ...(line.discountPercent !== 0 ? { discount: line.discountPercent } : {}),
    text: line.text,
  }
}

/**
 * Baut die Eingaben für das Typst-Template. Optionale Felder (Gültig bis, Kundennummer, Leistungszeitraum, Betreff,
 * Rabatte = 0) werden weggelassen, wie in den Beispieldaten. Die UID des Empfängers wird als
 * `customer.uid` mitgegeben, falls vorhanden (vom Template derzeit noch nicht angezeigt).
 */
export function toTypstData(document: Document, company: Company): TypstInput {
  const numbers = derivePositionNumbers(document.items)
  const { customer } = document
  const data: TypstDocumentData = {
    type: document.type,
    documentId: document.number ?? '',
    date: formatDate(document.date),
    ...(document.type === 'OFFER' && document.validUntil ? { validUntil: formatDate(document.validUntil) } : {}),
    ...(customer.customerNumber ? { customerId: customer.customerNumber } : {}),
    ...(document.servicePeriod ? { servicePeriod: formatServicePeriod(document.servicePeriod) } : {}),
    customer: {
      name: customer.name,
      address: customer.address,
      ...(customer.uid ? { uid: customer.uid } : {}),
    },
    ...(document.subject.trim() !== '' ? { subject: document.subject } : {}),
    headline: document.headline,
    headerText: document.headerText,
    tax: document.vatRate,
    ...(document.discountPercent !== 0 ? { discount: document.discountPercent } : {}),
    positions: document.items.map((item): TypstGroup | TypstPosition => {
      const pos = numbers.get(item.id) ?? ''
      if (item.type === 'GROUP') return { id: item.id, type: 'GROUP', pos, title: item.title }
      const { id, ...line } = toTypstLine(item)
      return { id, type: 'POSITION', pos, ...line, alternatives: item.alternatives.map(toTypstLine) }
    }),
    footerText: document.footerText,
  }
  return { data, company: CompanySchema.parse(company) }
}
