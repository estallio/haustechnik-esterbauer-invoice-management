// Parsing of numbers typed in German format („1.234,56“, „12,5 %“, „−3“). Formatting comes from @hte/shared.
import { formatMoney, formatPercent, formatQuantity, roundHalfUp } from '@hte/shared'

/**
 * German decimal input → number, `null` if it isn't a number (also trailing garbage like `1e3` – never cut off).
 * Accepts `1.234,56`, `1234,56`, `1234.56`, `€`/`%`/spaces, `−` or `-` as minus. Dots followed by groups of exactly
 * three digits are thousands separators (`1.234`, `12.345.678`) – unless the number starts with 0 (`0.125` = 0,125).
 * A dot after the comma (English `1,234.56`) is rejected instead of being read as 1,23456.
 */
export function parseDecimal(text: string): number | null {
  let s = text.replace(/[\s\u00a0€%]/g, '').replace(/[−–]/g, '-')
  if (s === '' || s === '-') return null
  if (/,.*\./.test(s)) return null
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.')
  else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return null
  const value = Number(s)
  return Number.isFinite(value) ? value : null
}

/** Euro input → cents (rounded half-up), `null` if invalid. */
export function parseMoneyCents(text: string): number | null {
  const value = parseDecimal(text)
  return value === null ? null : roundHalfUp(value * 100)
}

/** Rounded to `decimals` places (quantities 3, percentages 2). */
export function parseRounded(text: string, decimals: number): number | null {
  const value = parseDecimal(text)
  if (value === null) return null
  const factor = 10 ** decimals
  return roundHalfUp(value * factor) / factor
}

/** Cents as input text without currency: `9.840,00`. */
export const formatMoneyInput = (cents: number) => formatMoney(cents, { currency: false })
export { formatPercent, formatQuantity }
