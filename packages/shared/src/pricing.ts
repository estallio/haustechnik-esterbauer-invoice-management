// Preise je Position aus einem Katalogartikel: Listenpreis übernehmen, unsichtbarer oder sichtbarer Rabatt auf den
// Listenpreis, Aufschlag auf den Einkaufspreis oder ein eigener Preis. Der Einkaufspreis bleibt intern (Preisherkunft)
// und dient nur der Margenanzeige und der Prüfung „Verkauf unter Einkauf“.
import { percentOf } from './money.ts'
import type { Alternative, PriceSource } from './schemas.ts'
import type { Unit } from './units.ts'

/**
 * - `list`: Listenpreis als Einzelpreis
 * - `hiddenDiscount`: Einzelpreis = Listenpreis − `percent` % (der Kunde sieht nur den reduzierten Preis)
 * - `visibleDiscount`: Einzelpreis = Listenpreis, Positionsrabatt `percent` % (Liste, Rabatt und Netto werden gedruckt)
 * - `markup`: Einzelpreis = Einkaufspreis + `percent` %
 * - `custom`: eigener Einzelpreis `unitPriceCents`
 */
export type PricingMode = 'list' | 'hiddenDiscount' | 'visibleDiscount' | 'markup' | 'custom'

export const PRICING_MODES = ['list', 'hiddenDiscount', 'visibleDiscount', 'markup', 'custom'] as const satisfies readonly PricingMode[]

export interface Pricing {
  mode: PricingMode
  /** Rabatt bzw. Aufschlag in Prozent (bei `hiddenDiscount`, `visibleDiscount`, `markup`). */
  percent?: number
  /** Eigener Einzelpreis in Cent (bei `custom`). */
  unitPriceCents?: number
}

export interface CatalogArticleForPosition {
  supplierId: string | null
  supplierName: string
  articleNo: string
  shortText1: string
  shortText2: string
  extraText?: string
  unit: Unit
  /** Unit as offered, e.g. `Stk` or `100 Stk`. */
  catalogUnit?: string
  /** Catalog units per `unit` that the prices are for (100 for `100 Stk`), default 1. */
  unitQuantity?: number
  listPriceCents: number | null
  purchasePriceCents: number | null
}

export interface PricedPosition {
  title: string
  text: string
  quantity: number
  unit: Unit
  unitPriceCents: number
  discountPercent: number
  priceSource: PriceSource
}

export class PricingError extends Error {
  override name = 'PricingError'
}

/** Vorgeschlagener Verkaufspreis: Einkaufspreis + Aufschlag in Prozent, kaufmännisch auf den Cent gerundet. */
export function suggestSalesPrice(purchasePriceCents: number, markupPercent: number): number {
  return purchasePriceCents + percentOf(purchasePriceCents, markupPercent)
}

/** Einzelpreis und Positionsrabatt nach der gewählten Preisart. Wirft `PricingError`, wenn ein Preis fehlt. */
export function applyPricing(
  prices: { listPriceCents: number | null; purchasePriceCents: number | null },
  pricing: Pricing,
): { unitPriceCents: number; discountPercent: number } {
  const percent = pricing.percent ?? 0
  const list = () => {
    if (prices.listPriceCents === null) {
      throw new PricingError(
        prices.purchasePriceCents === null
          ? 'Für diesen Artikel ist kein Preis bekannt – bitte einen eigenen Preis angeben.'
          : 'Für diesen Artikel gibt es keinen Listenpreis (nur Nettopreis).',
      )
    }
    return prices.listPriceCents
  }
  switch (pricing.mode) {
    case 'list':
      return { unitPriceCents: list(), discountPercent: 0 }
    case 'hiddenDiscount':
      return { unitPriceCents: list() - percentOf(list(), percent), discountPercent: 0 }
    case 'visibleDiscount':
      return { unitPriceCents: list(), discountPercent: percent }
    case 'markup': {
      if (prices.purchasePriceCents === null) throw new PricingError('Der Einkaufspreis ist unbekannt (Rabattgruppe fehlt).')
      return { unitPriceCents: suggestSalesPrice(prices.purchasePriceCents, percent), discountPercent: 0 }
    }
    case 'custom':
      if (pricing.unitPriceCents === undefined) throw new PricingError('Für „eigener Preis“ fehlt der Einzelpreis.')
      return { unitPriceCents: pricing.unitPriceCents, discountPercent: 0 }
  }
}

/**
 * Position aus einem Katalogartikel: Titel = Kurztext 1, Text = Kurztext 2 und Zusatztext, Preis nach `pricing`.
 * An article offered per 100 or 1000 gets the unit „Einheit“, and the text says what one is („Einheit: 100 Stk“);
 * `quantity` counts these units.
 */
export function catalogPosition(
  article: CatalogArticleForPosition,
  options: { pricing: Pricing; quantity?: number; date: string; origin?: PriceSource['origin'] },
): PricedPosition {
  const unitQuantity = article.unitQuantity ?? 1
  return {
    title: article.shortText1 || article.articleNo,
    text: [article.shortText2, article.extraText, unitQuantity > 1 ? `Einheit: ${article.catalogUnit || unitQuantity}` : '']
      .filter(Boolean)
      .join('\n'),
    quantity: options.quantity ?? 1,
    unit: article.unit,
    ...applyPricing(article, options.pricing),
    priceSource: {
      supplierId: article.supplierId,
      supplierName: article.supplierName,
      articleNo: article.articleNo,
      listPriceCents: article.listPriceCents,
      purchasePriceCents: article.purchasePriceCents,
      ...(unitQuantity > 1 ? { unitQuantity } : {}),
      ...(options.pricing.mode === 'markup' ? { markupPercent: options.pricing.percent ?? 0 } : {}),
      origin: options.origin ?? 'catalog',
      date: options.date,
    },
  }
}

export interface PositionMargin {
  /** Einzelpreis nach Positionsrabatt. */
  netUnitPriceCents: number
  purchasePriceCents: number
  /** Marge je Einheit (Verkauf − Einkauf). */
  marginCents: number
  /** Marge in Prozent vom Verkaufspreis (null bei Verkaufspreis 0). */
  marginPercent: number | null
  /** Abstand zum Listenpreis in Prozent (positiv = unter Liste), null ohne Listenpreis. */
  belowListPercent: number | null
}

/** Marge einer Position je Einheit (nur mit bekanntem Einkaufspreis; der Belegrabatt ist nicht eingerechnet). */
export function positionMargin(position: Pick<Alternative, 'unitPriceCents' | 'discountPercent' | 'priceSource'>): PositionMargin | null {
  const purchase = position.priceSource?.purchasePriceCents
  if (purchase === null || purchase === undefined) return null
  const net = position.unitPriceCents - percentOf(position.unitPriceCents, position.discountPercent)
  const list = position.priceSource?.listPriceCents ?? null
  const round1 = (value: number) => Math.round(value * 10) / 10
  return {
    netUnitPriceCents: net,
    purchasePriceCents: purchase,
    marginCents: net - purchase,
    marginPercent: net === 0 ? null : round1(((net - purchase) / net) * 100),
    belowListPercent: list ? round1(((list - net) / list) * 100) : null,
  }
}
