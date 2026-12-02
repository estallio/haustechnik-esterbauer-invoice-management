// Berechnungen. Alle Beträge in Cent (Ganzzahl), exakt mit BigInt gerechnet, kaufmännisch gerundet.
//
//   Zeile:    Einzelpreis × Menge × (1 − Positionsrabatt %), einmal auf den Cent gerundet
//   Summe:    Summe der Zeilen (nur Positionen, keine Alternativen)
//   Rabatt:   Summe × Belegrabatt %, gerundet
//   Netto:    Summe − Rabatt
//   USt.:     Netto × USt.-Satz %, gerundet (0 bei Übergang der Steuerschuld, `reverseCharge`)
//   Brutto:   Netto + USt.
// Das entspricht der Rechnung im Typst-Template `apps/pdf/templates/invoice-v2.typ`.
import { percentOf, percentToBasisPoints, quantityToMilli, roundDiv } from './money.ts'
import { alternativeLetter, derivePositionNumbers } from './positionNumbers.ts'
import type { Alternative, DocumentItem } from './schemas.ts'

/** Alles, was zur Berechnung einer Zeile nötig ist (Position oder Alternative). */
export type PricedLine = Pick<Alternative, 'unitPriceCents' | 'quantity'> & { discountPercent?: number }

export interface LineAmounts {
  /** Einzelpreis × Menge, gerundet (ohne Rabatt; „statt …“). */
  listTotalCents: number
  /** Rabattbetrag dieser Zeile. */
  discountCents: number
  /** Gesamtpreis der Zeile nach Rabatt. */
  lineTotalCents: number
}

/** Einzelpreis × Menge, ohne Rabatt, auf den Cent gerundet. */
export function calculateListTotal(line: PricedLine): number {
  return Number(roundDiv(BigInt(line.unitPriceCents) * quantityToMilli(line.quantity), 1000n))
}

/** Gesamtpreis einer Zeile: Einzelpreis × Menge abzüglich Positionsrabatt, einmal auf den Cent gerundet. */
export function calculateLineTotal(line: PricedLine): number {
  const factor = 10_000n - percentToBasisPoints(line.discountPercent ?? 0)
  return Number(roundDiv(BigInt(line.unitPriceCents) * quantityToMilli(line.quantity) * factor, 10_000_000n))
}

export function calculateLine(line: PricedLine): LineAmounts {
  const listTotalCents = calculateListTotal(line)
  const lineTotalCents = calculateLineTotal(line)
  return { listTotalCents, discountCents: listTotalCents - lineTotalCents, lineTotalCents }
}

/**
 * Mehr- (positiv) bzw. Minderpreis (negativ) einer Alternative gegenüber der rabattierten Position.
 */
export function calculateAlternativeDifference(alternative: PricedLine, parent: PricedLine): number {
  return calculateLineTotal(alternative) - calculateLineTotal(parent)
}

/** Rabattbetrag des Belegrabatts auf die Positionssumme. */
export function calculateDocumentDiscount(positionsSumCents: number, discountPercent: number): number {
  return percentOf(positionsSumCents, discountPercent)
}

/** Umsatzsteuer auf den Nettobetrag. */
export function calculateVat(netCents: number, vatRate: number): number {
  return percentOf(netCents, vatRate)
}

export interface AlternativeTotals extends LineAmounts {
  id: string
  /** „A“, „B“, … */
  letter: string
  /** Mehr-/Minderpreis gegenüber der rabattierten Position. */
  differenceCents: number
}

export interface PositionTotals extends LineAmounts {
  id: string
  /** Abgeleitete Positionsnummer („1.“ bzw. „1.1“). */
  pos: string
  /** Gruppe, zu der die Position gehört (`null` ohne Gruppen). */
  groupId: string | null
  alternatives: AlternativeTotals[]
}

export interface GroupTotals {
  id: string
  pos: string
  title: string
  /** Summe der Positionen dieser Gruppe (nach Positionsrabatt, vor Belegrabatt). */
  subtotalCents: number
  positionCount: number
}

export interface DocumentTotals {
  positions: PositionTotals[]
  groups: GroupTotals[]
  /** Summe aller Positionen (nach Positionsrabatten). */
  positionsSumCents: number
  /** Belegrabatt (positiver Betrag, wird abgezogen). */
  documentDiscountCents: number
  netCents: number
  vatCents: number
  grossCents: number
}

export interface CalculableDocument {
  items: readonly DocumentItem[]
  vatRate: number
  discountPercent?: number
  /** Übergang der Steuerschuld (§ 19 Abs. 1a UStG): USt. 0, unabhängig von `vatRate`. */
  reverseCharge?: boolean
}

/** Wirksamer USt.-Satz: 0 bei Übergang der Steuerschuld, sonst `vatRate`. */
export function effectiveVatRate(document: Pick<CalculableDocument, 'vatRate' | 'reverseCharge'>): number {
  return document.reverseCharge ? 0 : document.vatRate
}

/** Alle Summen eines Belegs. */
export function calculateDocumentTotals(document: CalculableDocument): DocumentTotals {
  const numbers = derivePositionNumbers(document.items)
  const positions: PositionTotals[] = []
  const groups: GroupTotals[] = []
  let currentGroup: GroupTotals | null = null

  for (const item of document.items) {
    if (item.type === 'GROUP') {
      currentGroup = { id: item.id, pos: numbers.get(item.id) ?? '', title: item.title, subtotalCents: 0, positionCount: 0 }
      groups.push(currentGroup)
      continue
    }
    const amounts = calculateLine(item)
    positions.push({
      id: item.id,
      pos: numbers.get(item.id) ?? '',
      groupId: currentGroup?.id ?? null,
      ...amounts,
      alternatives: item.alternatives.map((alternative, index) => {
        const altAmounts = calculateLine(alternative)
        return {
          id: alternative.id,
          letter: alternativeLetter(index),
          ...altAmounts,
          differenceCents: altAmounts.lineTotalCents - amounts.lineTotalCents,
        }
      }),
    })
    if (currentGroup) {
      currentGroup.subtotalCents += amounts.lineTotalCents
      currentGroup.positionCount += 1
    }
  }

  const positionsSumCents = positions.reduce((sum, position) => sum + position.lineTotalCents, 0)
  const documentDiscountCents = calculateDocumentDiscount(positionsSumCents, document.discountPercent ?? 0)
  const netCents = positionsSumCents - documentDiscountCents
  const vatCents = calculateVat(netCents, effectiveVatRate(document))
  return {
    positions,
    groups,
    positionsSumCents,
    documentDiscountCents,
    netCents,
    vatCents,
    grossCents: netCents + vatCents,
  }
}
