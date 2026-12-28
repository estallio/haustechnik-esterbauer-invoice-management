// Nummernkreise: Nummern aus einem Muster, getrennt für Angebote, Rechnungen und Kunden.
//
// Platzhalter im Muster:
//   {YYYY}   Jahr vierstellig (aus dem Belegdatum)
//   {YY}     Jahr zweistellig
//   {SEQ}    laufende Nummer
//   {SEQ:n}  laufende Nummer, mit Nullen auf mindestens n Stellen aufgefüllt
// Enthält das Muster ein Jahr, beginnt die laufende Nummer jedes Jahr bei 1.
// Alle anderen Zeichen werden wörtlich übernommen, z. B. `R-{YYYY}/{SEQ:4}` → `R-2027/0018`.
//
// Zeitpunkt der Vergabe je Belegart (`assignOn`): beim Anlegen (`create`, Standard für Angebote) oder erst beim
// Ausstellen (`issue`, Standard für Rechnungen – Entwürfe haben keine Nummer, gelöschte Entwürfe hinterlassen keine
// Lücken). Kundennummern werden immer beim Anlegen vergeben.
import { z } from 'zod'

import { formatDate, yearOf } from './dates.ts'
import type { DocumentType } from './schemas.ts'

/**
 * Höchstens so viele Stellen hat eine laufende Nummer. Längere (vertippte) Nummern passen nicht zum Muster und zählen
 * nicht mit – sonst ließe sich die nächste Nummer nicht mehr exakt berechnen.
 */
const MAX_SEQ_DIGITS = 9
const MAX_SEQ = 10 ** MAX_SEQ_DIGITS - 1

type Token = { kind: 'literal'; text: string } | { kind: 'year'; digits: 2 | 4 } | { kind: 'seq'; minDigits: number }

const TOKEN = /\{([^{}]*)\}/g

function tokenize(pattern: string): Token[] {
  const tokens: Token[] = []
  let last = 0
  for (const match of pattern.matchAll(TOKEN)) {
    const index = match.index
    if (index > last) tokens.push({ kind: 'literal', text: pattern.slice(last, index) })
    const name = match[1] ?? ''
    if (name === 'YYYY') tokens.push({ kind: 'year', digits: 4 })
    else if (name === 'YY') tokens.push({ kind: 'year', digits: 2 })
    else if (name === 'SEQ') tokens.push({ kind: 'seq', minDigits: 1 })
    else if (/^SEQ:[1-9]$/.test(name)) tokens.push({ kind: 'seq', minDigits: Number(name.slice(4)) })
    else throw new Error(`Unbekannter Platzhalter {${name}} im Nummernmuster`)
    last = index + match[0].length
  }
  if (last < pattern.length) tokens.push({ kind: 'literal', text: pattern.slice(last) })
  if (tokens.some((token) => token.kind === 'literal' && /[{}]/.test(token.text))) {
    throw new Error('Nummernmuster: nicht geschlossene Klammer')
  }
  if (tokens.filter((token) => token.kind === 'seq').length !== 1) {
    throw new Error('Nummernmuster braucht genau einen Platzhalter {SEQ} bzw. {SEQ:n}')
  }
  if (tokens.filter((token) => token.kind === 'year').length > 1) {
    throw new Error('Nummernmuster darf das Jahr nur einmal enthalten')
  }
  return tokens
}

/** Prüft ein Muster; gibt eine deutsche Fehlermeldung oder `null` zurück. */
export function validateNumberPattern(pattern: string): string | null {
  try {
    tokenize(pattern)
    return null
  } catch (error) {
    return (error as Error).message
  }
}

export const NumberPatternSchema = z.string().superRefine((pattern, ctx) => {
  const error = validateNumberPattern(pattern)
  if (error) ctx.addIssue({ code: 'custom', message: error })
})

/** Nummernkreise: je einer für Angebote, Rechnungen und Kunden. */
export const NUMBER_RANGE_TYPES = ['OFFER', 'INVOICE', 'CUSTOMER'] as const
export type NumberRangeType = (typeof NUMBER_RANGE_TYPES)[number]

/** Wann ein Beleg seine Nummer bekommt: beim Anlegen oder erst beim Ausstellen. */
export const NUMBER_ASSIGNMENTS = ['create', 'issue'] as const
export const NumberAssignmentSchema = z.enum(NUMBER_ASSIGNMENTS)
export type NumberAssignment = z.infer<typeof NumberAssignmentSchema>

export const DEFAULT_NUMBER_PATTERN = '{YYYY}-{SEQ:3}'
export const DEFAULT_CUSTOMER_NUMBER_PATTERN = 'K-{SEQ:4}'

/** Standard-Zeitpunkt der Nummernvergabe: Angebote beim Anlegen, Rechnungen beim Ausstellen. */
export const DEFAULT_NUMBER_ASSIGNMENT: Readonly<Record<DocumentType, NumberAssignment>> = {
  OFFER: 'create',
  INVOICE: 'issue',
}

const documentRangeSchema = (assignOn: NumberAssignment) =>
  z.object({ pattern: NumberPatternSchema, assignOn: NumberAssignmentSchema.default(assignOn) })

/** Nummernkreis einer Belegart: Muster + Zeitpunkt der Vergabe. */
export const DocumentNumberRangeSchema = documentRangeSchema('create')
export type DocumentNumberRange = z.infer<typeof DocumentNumberRangeSchema>

/** Nummernkreis der Kunden (Vergabe immer beim Anlegen). */
export const CustomerNumberRangeSchema = z.object({ pattern: NumberPatternSchema })
export type CustomerNumberRange = z.infer<typeof CustomerNumberRangeSchema>

export const NumberRangesSchema = z.object({
  OFFER: documentRangeSchema(DEFAULT_NUMBER_ASSIGNMENT.OFFER),
  INVOICE: documentRangeSchema(DEFAULT_NUMBER_ASSIGNMENT.INVOICE),
  CUSTOMER: CustomerNumberRangeSchema,
})
export type NumberRanges = z.infer<typeof NumberRangesSchema>

export const DEFAULT_NUMBER_RANGES: NumberRanges = {
  OFFER: { pattern: DEFAULT_NUMBER_PATTERN, assignOn: DEFAULT_NUMBER_ASSIGNMENT.OFFER },
  INVOICE: { pattern: DEFAULT_NUMBER_PATTERN, assignOn: DEFAULT_NUMBER_ASSIGNMENT.INVOICE },
  CUSTOMER: { pattern: DEFAULT_CUSTOMER_NUMBER_PATTERN },
}

export function numberPatternFor(ranges: NumberRanges, type: NumberRangeType): string {
  return ranges[type].pattern
}

/** true, wenn das Muster ein Jahr enthält (dann Zählung je Jahr). */
export function patternHasYear(pattern: string): boolean {
  return tokenize(pattern).some((token) => token.kind === 'year')
}

export interface ParsedDocumentNumber {
  /** Jahr laut Nummer (`null`, wenn das Muster kein Jahr enthält). */
  year: number | null
  seq: number
}

/** Nummer aus Jahr und laufender Nummer bilden. */
export function formatDocumentNumber(pattern: string, parts: { year: number; seq: number }): string {
  if (!Number.isInteger(parts.seq) || parts.seq < 1) throw new RangeError(`Ungültige laufende Nummer: ${parts.seq}`)
  return tokenize(pattern)
    .map((token) => {
      if (token.kind === 'literal') return token.text
      if (token.kind === 'year') return token.digits === 4 ? String(parts.year).padStart(4, '0') : String(parts.year % 100).padStart(2, '0')
      return String(parts.seq).padStart(token.minDigits, '0')
    })
    .join('')
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Nummer in Jahr und laufende Nummer zerlegen; `null`, wenn sie nicht zum Muster passt (auch: mehr als 9 Stellen). */
export function parseDocumentNumber(pattern: string, number: string): ParsedDocumentNumber | null {
  const tokens = tokenize(pattern)
  const groups: ('year2' | 'year4' | 'seq')[] = []
  const source = tokens
    .map((token) => {
      if (token.kind === 'literal') return escapeRegExp(token.text)
      if (token.kind === 'year') {
        groups.push(token.digits === 4 ? 'year4' : 'year2')
        return token.digits === 4 ? '(\\d{4})' : '(\\d{2})'
      }
      groups.push('seq')
      return `(\\d{${token.minDigits},${MAX_SEQ_DIGITS}})`
    })
    .join('')
  const match = new RegExp(`^${source}$`).exec(number.trim())
  if (!match) return null
  let year: number | null = null
  let seq = 0
  groups.forEach((group, index) => {
    const value = Number(match[index + 1])
    if (group === 'seq') seq = value
    else year = group === 'year4' ? value : 2000 + value
  })
  if (seq < 1) return null
  return { year, seq }
}

/** Eine bereits vergebene Nummer, optional mit Belegdatum (für die Prüfung der Reihenfolge). */
export interface UsedNumber {
  number: string
  date?: string | null
}

export type UsedNumberInput = string | UsedNumber | null | undefined

function normalizeUsed(used: Iterable<UsedNumberInput>): UsedNumber[] {
  const out: UsedNumber[] = []
  for (const entry of used) {
    if (entry === null || entry === undefined) continue
    const item = typeof entry === 'string' ? { number: entry } : entry
    if (item.number.trim() !== '') out.push(item)
  }
  return out
}

interface ParsedUsed extends UsedNumber, ParsedDocumentNumber {}

function parseUsed(pattern: string, used: UsedNumber[], year: number | null): ParsedUsed[] {
  const out: ParsedUsed[] = []
  for (const item of used) {
    const parsed = parseDocumentNumber(pattern, item.number)
    if (parsed && parsed.year === year) out.push({ ...item, ...parsed })
  }
  return out
}

/**
 * Nächste freie Nummer: höchste vergebene laufende Nummer (im Jahr des Belegdatums) + 1.
 * Nummern, die nicht zum Muster passen, werden ignoriert. Manuell vergebene höhere Nummern
 * zählen mit (die Folge setzt dahinter fort). Ist die höchstmögliche Nummer schon vergeben (vertippt), geht es nach der
 * höchsten Nummer weiter, hinter der noch eine frei ist.
 */
export function nextDocumentNumber(pattern: string, usedNumbers: Iterable<UsedNumberInput>, date: string): string {
  const year = yearOf(date)
  const scopeYear = patternHasYear(pattern) ? year : null
  const parsed = parseUsed(pattern, normalizeUsed(usedNumbers), scopeYear)
  let last = parsed.reduce((highest, item) => Math.max(highest, item.seq), 0)
  if (last >= MAX_SEQ) {
    const seqs = new Set(parsed.map((item) => item.seq))
    last = Math.max(0, ...[...seqs].filter((seq) => seq < MAX_SEQ && !seqs.has(seq + 1)))
  }
  return formatDocumentNumber(pattern, { year, seq: last + 1 })
}

/**
 * true, wenn es im selben Jahr (bzw. ohne Jahr im Muster insgesamt) eine höhere laufende Nummer gibt – wird
 * `number` frei, entsteht dann eine Lücke. `null`, wenn `number` nicht zum Muster passt.
 */
export function hasHigherNumber(pattern: string, number: string, usedNumbers: Iterable<UsedNumberInput>): boolean | null {
  const parsed = parseDocumentNumber(pattern, number)
  if (!parsed) return null
  return parseUsed(pattern, normalizeUsed(usedNumbers), parsed.year).some((item) => item.seq > parsed.seq)
}

export const NUMBER_WARNING_CODES = [
  'EMPTY',
  'DUPLICATE',
  'PATTERN_MISMATCH',
  'DIFFERENT_YEAR',
  'GAP',
  'OUT_OF_SEQUENCE',
  'DATE_ORDER',
  'PREVIOUS_NUMBER_FREED',
] as const
export type NumberWarningCode = (typeof NUMBER_WARNING_CODES)[number]

export interface NumberWarning {
  code: NumberWarningCode
  /** Deutscher Hinweistext für die UI. */
  message: string
}

export interface NumberChangeInput {
  /** Muster des Nummernkreises dieses Belegtyps. */
  pattern: string
  /** Neue Nummer (`null` = keine Nummer, z. B. Entwurf). */
  number: string | null
  /** Bisherige Nummer dieses Belegs. */
  previousNumber?: string | null
  /** Belegdatum `YYYY-MM-DD`. */
  date: string
  /** Nummern der anderen Belege desselben Typs (ohne diesen Beleg), optional mit Datum. */
  usedNumbers: Iterable<UsedNumberInput>
}

/**
 * Prüft eine (manuell) geänderte Belegnummer und liefert Hinweise. Blockiert nichts –
 * die UI zeigt die Hinweise an, die Eindeutigkeit sichert später die Datenbank.
 */
export function checkNumberChange(input: NumberChangeInput): NumberWarning[] {
  const { pattern, date } = input
  if (input.number === null) return []
  const number = input.number.trim()
  if (number === '') return [{ code: 'EMPTY', message: 'Die Nummer ist leer.' }]

  const previous = input.previousNumber?.trim() || null
  if (previous === number) return [] // unverändert
  const used = normalizeUsed(input.usedNumbers).filter((item) => item.number.trim() !== previous)
  const warnings: NumberWarning[] = []

  if (used.some((item) => item.number.trim() === number)) {
    warnings.push({ code: 'DUPLICATE', message: `Die Nummer ${number} ist bereits an einen anderen Beleg vergeben.` })
  }

  const parsed = parseDocumentNumber(pattern, number)
  if (!parsed) {
    const example = nextDocumentNumber(pattern, used, date)
    warnings.push({
      code: 'PATTERN_MISMATCH',
      message: `Die Nummer ${number} entspricht nicht dem Nummernkreis ${pattern} (z. B. ${example}).`,
    })
    return warnings
  }

  const dateYear = yearOf(date)
  if (parsed.year !== null && parsed.year !== dateYear) {
    warnings.push({
      code: 'DIFFERENT_YEAR',
      message: `Das Jahr in der Nummer (${parsed.year}) passt nicht zum Belegdatum (${formatDate(date)}).`,
    })
  }

  const year = parsed.year ?? dateYear
  const sameScope = parseUsed(pattern, used, parsed.year)
  const highest = sameScope.reduce<ParsedUsed | null>((best, item) => (!best || item.seq > best.seq ? item : best), null)
  const maxSeq = highest?.seq ?? 0
  const fmt = (seq: number) => formatDocumentNumber(pattern, { year, seq })

  if (parsed.seq > maxSeq + 1) {
    const first = maxSeq + 1
    const last = parsed.seq - 1
    const missing = last - first + 1
    const range = missing === 1 ? fmt(first) : `${fmt(first)} bis ${fmt(last)}`
    warnings.push({
      code: 'GAP',
      message: `Die Nummer erzeugt eine Lücke: ${range} ${missing === 1 ? 'wird' : 'werden'} übersprungen.`,
    })
  } else if (highest && parsed.seq < maxSeq && !sameScope.some((item) => item.seq === parsed.seq)) {
    warnings.push({
      code: 'OUT_OF_SEQUENCE',
      message: `Die Nummer liegt vor der zuletzt vergebenen Nummer ${highest.number} – die Nummern sind dann nicht mehr fortlaufend.`,
    })
  }

  const laterWithLowerNumber = sameScope
    .filter((item) => item.seq < parsed.seq && item.date && item.date > date)
    .sort((a, b) => b.seq - a.seq)[0]
  if (laterWithLowerNumber?.date) {
    warnings.push({
      code: 'DATE_ORDER',
      message: `Der Beleg ${laterWithLowerNumber.number} hat eine kleinere Nummer, aber ein späteres Datum (${formatDate(laterWithLowerNumber.date)}).`,
    })
  }

  if (previous && previous !== number) {
    const prevParsed = parseDocumentNumber(pattern, previous)
    if (prevParsed) {
      const prevScope = parseUsed(pattern, used, prevParsed.year)
      if (prevScope.some((item) => item.seq > prevParsed.seq)) {
        warnings.push({
          code: 'PREVIOUS_NUMBER_FREED',
          message: `Die bisherige Nummer ${previous} wird frei – dadurch entsteht eine Lücke im Nummernkreis.`,
        })
      }
    }
  }

  return warnings
}
