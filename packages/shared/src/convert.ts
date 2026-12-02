// Angebot → Rechnung.
import { isoDateInTimeZone } from './dates.ts'
import { DEFAULT_INVOICE_FOOTER_TEXT, DEFAULT_INVOICE_HEADER_TEXT, DEFAULT_OFFER_HEADER_TEXT, randomId } from './defaults.ts'
import { DOCUMENT_TYPE_LABELS, InvoiceSchema } from './schemas.ts'
import type { DocumentItem, Invoice, Offer } from './schemas.ts'

/**
 * Auswahl des Kunden je Position mit Alternativen: Positions-ID → ID der gewählten Alternative.
 * `null` oder fehlender Eintrag = ursprüngliche Position behalten.
 */
export type AlternativeSelection = Readonly<Record<string, string | null | undefined>>

export interface ConvertOfferOptions {
  /** ID-Erzeuger für den neuen Beleg und alle Elemente (Standard: UUID). */
  newId?: () => string
  /** Zeitstempel für createdAt/updatedAt (ISO). Standard: jetzt. */
  now?: string
  /** Rechnungsdatum. Standard: Datum von `now` in Wien. */
  date?: string
  /** Fußtext der Rechnung. Standard: Rechnungs-Fußtext der alten App. */
  footerText?: string
}

const isDefaultOfferIntro = (text: string) => text.trim() === '' || text.trim() === DEFAULT_OFFER_HEADER_TEXT

/**
 * Erzeugt eine Rechnung (Entwurf, ohne Nummer) aus einem Angebot.
 * - Gewählte Alternativen ersetzen ihre Position (Titel, Text, Menge, Einheit, Preis, Rabatt der Alternative).
 * - Die Rechnung enthält keine Alternativen.
 * - Einleitung: leer oder Standard-Angebotstext → Standard-Rechnungstext, sonst unverändert.
 * - Überschrift „Angebot“ wird zu „Rechnung“, wenn sie unverändert war; Fußtext = Rechnungs-Standardtext.
 * - Kunde, Standort, Leistungszeitraum, USt., Belegrabatt werden übernommen.
 * - Alle Elemente bekommen neue IDs; `sourceDocumentId` verweist auf das Angebot.
 * - Ein Angebot kann beliebig oft umgewandelt werden (keine Teilrechnungslogik).
 * Wirft einen Fehler, wenn die Auswahl auf unbekannte Positionen oder Alternativen verweist.
 */
export function convertOfferToInvoice(
  offer: Offer,
  selection: AlternativeSelection = {},
  options: ConvertOfferOptions = {},
): Invoice {
  const newId = options.newId ?? randomId
  const now = options.now ?? new Date().toISOString()

  const positionsById = new Map(
    offer.items.filter((item) => item.type === 'POSITION').map((position) => [position.id, position]),
  )
  for (const [positionId, alternativeId] of Object.entries(selection)) {
    if (alternativeId === null || alternativeId === undefined) continue
    const position = positionsById.get(positionId)
    if (!position) throw new Error(`Auswahl: Position ${positionId} gibt es im Angebot nicht.`)
    if (!position.alternatives.some((alternative) => alternative.id === alternativeId)) {
      throw new Error(`Auswahl: Position ${positionId} hat keine Alternative ${alternativeId}.`)
    }
  }

  const items: DocumentItem[] = offer.items.map((item) => {
    if (item.type === 'GROUP') return { ...item, id: newId() }
    const chosenId = selection[item.id]
    const chosen = chosenId ? item.alternatives.find((alternative) => alternative.id === chosenId) : undefined
    const source = chosen ?? item
    return {
      id: newId(),
      type: 'POSITION',
      title: source.title,
      text: source.text,
      quantity: source.quantity,
      unit: source.unit,
      unitPriceCents: source.unitPriceCents,
      discountPercent: source.discountPercent,
      ...(source.priceSource ? { priceSource: source.priceSource } : {}),
      alternatives: [],
    }
  })

  const headline = offer.headline === DOCUMENT_TYPE_LABELS.OFFER ? DOCUMENT_TYPE_LABELS.INVOICE : offer.headline

  return InvoiceSchema.parse({
    id: newId(),
    type: 'INVOICE',
    status: 'DRAFT',
    number: null,
    date: options.date ?? isoDateInTimeZone(now),
    servicePeriod: offer.servicePeriod,
    customer: { ...offer.customer },
    site: offer.site ? { ...offer.site } : null,
    subject: offer.subject,
    projectName: offer.projectName,
    headline,
    headerText: isDefaultOfferIntro(offer.headerText) ? DEFAULT_INVOICE_HEADER_TEXT : offer.headerText,
    footerText: options.footerText ?? DEFAULT_INVOICE_FOOTER_TEXT,
    vatRate: offer.vatRate,
    discountPercent: offer.discountPercent,
    reverseCharge: offer.reverseCharge,
    items,
    sourceDocumentId: offer.id,
    createdAt: now,
    updatedAt: now,
    issuedAt: null,
  })
}
