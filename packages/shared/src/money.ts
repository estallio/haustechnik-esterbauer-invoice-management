// Geld, Mengen, Prozent: Ganzzahl-Arithmetik und Formatierung (de-AT, wie im Typst-Template).

/** Kaufmännisch runden (half-up, bei negativen Werten „weg von null“) für `numerator / denominator`. */
export function roundDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError('Division durch 0')
  if (denominator < 0n) {
    numerator = -numerator
    denominator = -denominator
  }
  const quotient = numerator / denominator // schneidet Richtung 0 ab
  const remainder = numerator % denominator
  const absRemainder = remainder < 0n ? -remainder : remainder
  if (absRemainder * 2n >= denominator) return quotient + (numerator < 0n ? -1n : 1n)
  return quotient
}

/** Kaufmännisch runden einer Gleitkommazahl auf eine Ganzzahl (half-up, weg von null). */
export function roundHalfUp(value: number): number {
  // toPrecision(15) entfernt Gleitkommarauschen wie 100.49999999999999 (= 1.005 * 100)
  const cleaned = Number.parseFloat(value.toPrecision(15))
  const rounded = Math.sign(cleaned) * Math.round(Math.abs(cleaned))
  return rounded === 0 ? 0 : rounded // kein -0
}

/** true, wenn `value` endlich ist und höchstens `decimals` Nachkommastellen hat. */
export function hasMaxDecimals(value: number, decimals: number): boolean {
  if (!Number.isFinite(value)) return false
  const factor = 10 ** decimals
  const scaled = value * factor
  return Math.abs(scaled - Math.round(scaled)) < 1e-6
}

/** Menge (max. 3 Nachkommastellen) als ganzzahlige Tausendstel. */
export function quantityToMilli(quantity: number): bigint {
  return BigInt(Math.round(quantity * 1000))
}

/** Prozentsatz (max. 2 Nachkommastellen) als ganzzahlige Hundertstel-Prozent (Basispunkte). */
export function percentToBasisPoints(percent: number): bigint {
  return BigInt(Math.round(percent * 100))
}

/** Euro-Betrag (Gleitkomma, z. B. aus Altdaten) → Cent, kaufmännisch gerundet. */
export function eurosToCents(euros: number): number {
  return roundHalfUp(euros * 100)
}

/** Cent → Euro als Zahl (z. B. für die Typst-JSON). */
export function centsToEuros(cents: number): number {
  return cents / 100
}

/** `percent` % von `cents`, kaufmännisch auf den Cent gerundet. */
export function percentOf(cents: number, percent: number): number {
  return Number(roundDiv(BigInt(cents) * percentToBasisPoints(percent), 10_000n))
}

const NBSP = ' '
const MINUS = '−'

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/**
 * Cent-Betrag im Format des PDF-Templates: `24.359,00 €` (geschütztes Leerzeichen vor €,
 * echtes Minuszeichen). `sign: true` stellt positiven Beträgen ein `+` voran.
 */
export function formatMoney(cents: number, options: { sign?: boolean; currency?: boolean } = {}): string {
  const { sign = false, currency = true } = options
  const abs = Math.abs(cents)
  const euros = groupThousands(String(Math.trunc(abs / 100)))
  const rest = String(abs % 100).padStart(2, '0')
  const prefix = cents < 0 ? MINUS : sign && cents > 0 ? '+' : ''
  return `${prefix}${euros},${rest}${currency ? `${NBSP}€` : ''}`
}

/** Zahl mit bis zu `maxDecimals` Nachkommastellen, ohne überflüssige Nullen: `1.234,5`. */
export function formatDecimal(value: number, maxDecimals = 3): string {
  const fixed = Math.abs(value).toFixed(maxDecimals)
  const [intPart = '0', fracPart = ''] = fixed.split('.')
  const frac = fracPart.replace(/0+$/, '')
  const body = groupThousands(intPart) + (frac ? `,${frac}` : '')
  return value < 0 && body !== '0' ? `${MINUS}${body}` : body
}

/** Menge, wie im PDF: `1,5`, `12`, `1.000`. */
export function formatQuantity(quantity: number): string {
  return formatDecimal(quantity, 3)
}

/** Prozentsatz ohne Prozentzeichen: `5`, `2,5`. */
export function formatPercent(percent: number): string {
  return formatDecimal(percent, 2)
}
