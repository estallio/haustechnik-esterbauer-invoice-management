// Daten für das PDF-Template `apps/pdf/templates/invoice-v2.typ` (Format wie `sample-v2.json`
// bzw. `company.example.json`). Alle gedruckten Beträge kommen fertig gerechnet als ganzzahlige Cent aus
// `calculateDocumentTotals` (einzige Rechenquelle); das Template formatiert nur und summiert für den Seitenübertrag
// die bereits gerundeten Zeilenbeträge in Cent (ganzzahlig, exakt).
import { z } from 'zod'

import { calculateDocumentTotals } from './calc.ts'
import type { AlternativeTotals, LineAmounts } from './calc.ts'
import { formatDate } from './dates.ts'
import { centsToEuros } from './money.ts'
import { derivePositionNumbers } from './positionNumbers.ts'
import { DocumentTypeSchema, UnitSchema } from './schemas.ts'
import type { Alternative, Document, ServicePeriod } from './schemas.ts'

const Cents = z.int()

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

/** Zeile (Position oder Alternative). Gedruckt werden nur die Cent-Felder; `price` ist der Einzelpreis in Euro (informativ). */
export const TypstLineSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Einzelpreis in Euro (informativ, vom Template nicht verwendet; gedruckt wird `priceCents`). */
  price: z.number(),
  /** Einzelpreis in Cent */
  priceCents: Cents,
  /** Menge */
  amount: z.number(),
  unit: UnitSchema,
  /** Rabatt in Prozent; fehlt bei 0. */
  discount: z.number().optional(),
  text: z.string(),
  /** Einzelpreis × Menge ohne Rabatt, gerundet („statt …“). */
  listTotalCents: Cents,
  /** Rabattbetrag der Zeile (`listTotalCents − lineTotalCents`). */
  discountCents: Cents,
  /** Gesamtpreis der Zeile nach Rabatt. */
  lineTotalCents: Cents,
})

export const TypstAlternativeSchema = TypstLineSchema.extend({
  /**
   * Mehr- (positiv) bzw. Minderpreis (negativ) gegenüber der rabattierten Position. `toTypstData` setzt ihn immer;
   * optional nur, damit Positionen weiterhin als `TypstAlternative` (gemeinsamer Zeilentyp) verwendbar bleiben
   * (`__fixtures__/sample.ts`). Fehlt er, bricht das Template mit einem Fehler ab (statt falsch zu drucken).
   */
  differenceCents: Cents.optional(),
  /** „A“ … „Z“, „AA“ … aus `alternativeLetter`; optional aus demselben Grund wie `differenceCents`. */
  letter: z.string().optional(),
})
export type TypstAlternative = z.infer<typeof TypstAlternativeSchema>

export const TypstGroupSchema = z.object({
  id: z.string(),
  type: z.literal('GROUP'),
  /** „1.“ */
  pos: z.string(),
  title: z.string(),
  /** Summe der Positionen dieser Gruppe (nach Positionsrabatt, vor Belegrabatt). */
  subtotalCents: Cents,
})
export type TypstGroup = z.infer<typeof TypstGroupSchema>

export const TypstPositionSchema = TypstLineSchema.extend({
  type: z.literal('POSITION'),
  /** „1.“ bzw. „1.1“ */
  pos: z.string(),
  alternatives: z.array(TypstAlternativeSchema),
})
export type TypstPosition = z.infer<typeof TypstPositionSchema>

/** Belegdaten für das Template (`--input data=…`). */
export const TypstDocumentDataSchema = z.object({
  /** Draft preview: the template prints “Entwurf”. Absent for issued PDFs. */
  preview: z.literal(true).optional(),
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
    /** UID des Empfängers (nur Unternehmen), wird unter der Anschrift gedruckt. */
    uid: z.string().optional(),
  }),
  /** Betreff; fehlt, wenn leer. */
  subject: z.string().optional(),
  headline: z.string(),
  headerText: z.string(),
  /** USt.-Satz in Prozent */
  tax: z.number(),
  /** Übergang der Steuerschuld (§ 19 Abs. 1a UStG); fehlt, wenn nicht gesetzt. */
  reverseCharge: z.literal(true).optional(),
  /** Belegrabatt in Prozent; fehlt bei 0. */
  discount: z.number().optional(),
  positions: z.array(z.discriminatedUnion('type', [TypstGroupSchema, TypstPositionSchema])),
  /** Belegsummen aus `calculateDocumentTotals`, in Cent. */
  totals: z.object({
    /** Summe aller Positionen (nach Positionsrabatten). */
    positionsSumCents: Cents,
    /** Positions before the first group; only present if there are groups and such positions (row in the summary). */
    ungroupedCents: Cents.optional(),
    /** Belegrabatt (positiver Betrag, wird abgezogen). */
    documentDiscountCents: Cents,
    netCents: Cents,
    vatCents: Cents,
    grossCents: Cents,
  }),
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

export type TypstLine = z.infer<typeof TypstLineSchema>

function toTypstLine(line: Alternative, amounts: LineAmounts): TypstLine {
  return {
    id: line.id,
    title: line.title,
    price: centsToEuros(line.unitPriceCents),
    priceCents: line.unitPriceCents,
    amount: line.quantity,
    unit: line.unit,
    ...(line.discountPercent !== 0 ? { discount: line.discountPercent } : {}),
    text: line.text,
    listTotalCents: amounts.listTotalCents,
    discountCents: amounts.discountCents,
    lineTotalCents: amounts.lineTotalCents,
  }
}

function toTypstAlternative(line: Alternative, amounts: AlternativeTotals | undefined): TypstAlternative {
  if (!amounts) throw new Error(`Keine Beträge für Alternative ${line.id}`)
  return { ...toTypstLine(line, amounts), differenceCents: amounts.differenceCents, letter: amounts.letter }
}

/**
 * Baut die Eingaben für das Typst-Template. Optionale Felder (Gültig bis, Kundennummer, Leistungszeitraum, Betreff,
 * Rabatte = 0) werden weggelassen, wie in den Beispieldaten. Die UID des Empfängers wird als
 * `customer.uid` mitgegeben, falls vorhanden (vom Template derzeit noch nicht angezeigt).
 *
 * Alle Beträge (Zeilen, Alternativen-Differenzen, Gruppensummen, Belegsummen) stammen aus
 * `calculateDocumentTotals` und werden als ganzzahlige Cent übergeben – das Template rechnet nicht selbst.
 *
 * `options.preview` marks the PDF as a draft (“Entwurf”); never set it for a PDF that gets issued.
 */
export function toTypstData(document: Document, company: Company, options: { preview?: boolean } = {}): TypstInput {
  const numbers = derivePositionNumbers(document.items)
  const totals = calculateDocumentTotals(document)
  const { customer } = document
  const ungrouped = totals.groups.length > 0 ? totals.positions.filter((position) => position.groupId === null) : []
  // Zuordnung über die Reihenfolge, nicht über die ID (Altdaten können doppelte IDs enthalten).
  let positionIndex = 0
  let groupIndex = 0
  const data: TypstDocumentData = {
    ...(options.preview ? { preview: true as const } : {}),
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
    ...(document.reverseCharge ? { reverseCharge: true as const } : {}),
    ...(document.discountPercent !== 0 ? { discount: document.discountPercent } : {}),
    positions: document.items.map((item): TypstGroup | TypstPosition => {
      const pos = numbers.get(item.id) ?? ''
      if (item.type === 'GROUP') {
        const group = totals.groups[groupIndex++]
        if (!group) throw new Error(`Keine Summe für Gruppe ${item.id}`)
        return { id: item.id, type: 'GROUP', pos, title: item.title, subtotalCents: group.subtotalCents }
      }
      const amounts = totals.positions[positionIndex++]
      if (!amounts) throw new Error(`Keine Beträge für Position ${item.id}`)
      const { id, ...line } = toTypstLine(item, amounts)
      return {
        id,
        type: 'POSITION',
        pos,
        ...line,
        alternatives: item.alternatives.map((alternative, index) => toTypstAlternative(alternative, amounts.alternatives[index])),
      }
    }),
    totals: {
      positionsSumCents: totals.positionsSumCents,
      ...(ungrouped.length > 0 ? { ungroupedCents: ungrouped.reduce((sum, position) => sum + position.lineTotalCents, 0) } : {}),
      documentDiscountCents: totals.documentDiscountCents,
      netCents: totals.netCents,
      vatCents: totals.vatCents,
      grossCents: totals.grossCents,
    },
    footerText: document.footerText,
  }
  return { data, company: CompanySchema.parse(company) }
}
