// Prüfungen (Checks) – Grundsatz „frei bearbeitbar + Prüfungen“: Fast alles bleibt frei bearbeitbar; statt zu
// blockieren meldet `runChecks` Probleme mit Schweregrad Hinweis (`info`) / Warnung (`warning`) / Fehler (`error`).
// Speichern scheitert nie an Prüfungen; Fehler verhindern höchstens den Export (siehe `hasErrors`).
import { z } from 'zod'

import { calculateDocumentTotals } from './calc.ts'
import type { DocumentTotals } from './calc.ts'
import { formatMoney, formatPercent } from './money.ts'
import { NUMBER_WARNING_CODES, checkNumberChange, hasHigherNumber } from './numberRanges.ts'
import type { NumberWarningCode, UsedNumberInput } from './numberRanges.ts'
import { derivePositionNumbers, positionLabel } from './positionNumbers.ts'
import type { Document, DocumentType } from './schemas.ts'
import type { Company } from './typst.ts'

/** Ab diesem Bruttobetrag (in Cent, exklusive) muss die UID des Empfängers auf der Rechnung stehen (AT, § 11 UStG). */
export const RECIPIENT_UID_THRESHOLD_CENTS = 1_000_000

/** Bis zu diesem Bruttobetrag (in Cent, inklusive) ist eine Kleinbetragsrechnung ohne Empfängeranschrift zulässig. */
export const SMALL_INVOICE_THRESHOLD_CENTS = 40_000

export const CHECK_SEVERITIES = ['info', 'warning', 'error'] as const
export const CheckSeveritySchema = z.enum(CHECK_SEVERITIES)
export type CheckSeverity = z.infer<typeof CheckSeveritySchema>

export const CHECK_CODES = [
  'CUSTOMER_NAME_MISSING',
  'CUSTOMER_ADDRESS_MISSING',
  'RECIPIENT_UID_MISSING',
  'SERVICE_PERIOD_MISSING',
  'NO_POSITIONS',
  'GROUP_NOT_FIRST',
  'EMPTY_GROUP',
  'ALTERNATIVES_ON_INVOICE',
  'DISCOUNT_OUT_OF_RANGE',
  'DISCOUNT_FULL',
  'TOTAL_ZERO',
  'TOTAL_NEGATIVE',
  'COMPANY_MISSING',
  'COMPANY_UID_MISSING',
  /** Nummer wird frei (Beleg gelöscht oder Nummer entfernt). */
  'NUMBER_FREED',
  // Nummernprüfungen aus `checkNumberChange`
  ...NUMBER_WARNING_CODES,
] as const
export const CheckCodeSchema = z.enum(CHECK_CODES)
export type CheckCode = z.infer<typeof CheckCodeSchema>

/** Ergebnis einer Prüfung. `path` zeigt auf das betroffene Feld im Beleg (z. B. `['customer', 'name']`). */
export const CheckSchema = z.object({
  code: CheckCodeSchema,
  severity: CheckSeveritySchema,
  /** Deutscher Hinweistext für die UI. */
  message: z.string(),
  path: z.array(z.union([z.string(), z.number()])).optional(),
})
export type Check = z.infer<typeof CheckSchema>

export interface CheckContext {
  /**
   * Firmendaten (Absender). `null` = nicht hinterlegt → Fehler `COMPANY_MISSING` (kein Export möglich).
   * Fehlt der Schlüssel, werden die Firmendaten nicht geprüft.
   */
  company?: Company | null
  /** Nummernprüfungen (über `checkNumberChange`); ohne Angabe keine. */
  numbers?: {
    /** Muster des Nummernkreises dieses Belegtyps. */
    pattern: string
    /** Nummern der anderen Belege desselben Typs (ohne diesen Beleg), optional mit Datum. */
    usedNumbers: Iterable<UsedNumberInput>
    /**
     * Die Nummer wurde gerade geändert (oder vergeben): bisherige Nummer. Dann gelten alle Hinweise von
     * `checkNumberChange` (inkl. Reihenfolge und frei gewordener Nummer). Ohne Angabe wird die gespeicherte Nummer
     * geprüft (Format, Jahr, Lücke davor, Datumsreihenfolge).
     */
    change?: { previousNumber: string | null }
  }
  /** Bereits berechnete Summen (sonst werden sie berechnet). */
  totals?: DocumentTotals
}

/** Schweregrad der Nummernhinweise: Duplikate/leer sind Fehler; sonst Warnung bei Rechnungen, Hinweis bei Angeboten. */
function numberSeverity(code: NumberWarningCode, type: DocumentType): CheckSeverity {
  if (code === 'DUPLICATE' || code === 'EMPTY') return 'error'
  return type === 'INVOICE' ? 'warning' : 'info'
}

/** In der Prüfung einer gespeicherten Nummer bedeutungslos (beziehen sich auf eine Änderung). */
const CHANGE_ONLY_CODES: ReadonlySet<NumberWarningCode> = new Set(['OUT_OF_SEQUENCE', 'PREVIOUS_NUMBER_FREED'])

const NUMBER_LABELS: Readonly<Record<DocumentType, string>> = { OFFER: 'Angebotsnummer', INVOICE: 'Rechnungsnummer' }

/**
 * Hinweis, wenn die Nummer eines Belegs frei wird (Beleg gelöscht oder Nummer entfernt): Bei Rechnungen eine
 * Warnung (Lücke im Nummernkreis bzw. erneute Vergabe), bei Angeboten ein Hinweis.
 */
export function freedNumberCheck(input: {
  type: DocumentType
  number: string
  pattern: string
  /** Nummern der anderen Belege desselben Typs. */
  usedNumbers: Iterable<UsedNumberInput>
  /** Der Beleg wurde bereits exportiert (PDF erzeugt/verschickt). */
  exported?: boolean
}): Check {
  const { type, number } = input
  const label = NUMBER_LABELS[type]
  const higher = hasHigherNumber(input.pattern, number, input.usedNumbers)
  let message: string
  if (higher === true) message = `${label} ${number} wird frei – Lücke im Nummernkreis.`
  else if (higher === false) message = `${label} ${number} wird frei und als nächste Nummer erneut vergeben.`
  else message = `${label} ${number} wird frei.`
  if (input.exported) message += ` Der Beleg wurde bereits exportiert.`
  return { code: 'NUMBER_FREED', severity: type === 'INVOICE' ? 'warning' : 'info', message, path: ['number'] }
}

/** Prüfungen beim (endgültigen) Löschen eines Belegs: Wird eine Nummer frei? */
export function checkDocumentDeletion(
  document: Pick<Document, 'type' | 'number' | 'exportedAt'>,
  context: { pattern: string; usedNumbers: Iterable<UsedNumberInput> },
): Check[] {
  if (!document.number) return []
  return [
    freedNumberCheck({
      type: document.type,
      number: document.number,
      pattern: context.pattern,
      usedNumbers: context.usedNumbers,
      exported: document.exportedAt !== null,
    }),
  ]
}

/** Alle Prüfungen eines Belegs. Reihenfolge: Kunde, Leistungszeitraum, Positionen, Summen, Firma, Nummer. */
export function runChecks(document: Document, context: CheckContext = {}): Check[] {
  const checks: Check[] = []
  const add = (code: CheckCode, severity: CheckSeverity, message: string, path?: (string | number)[]) =>
    checks.push(path ? { code, severity, message, path } : { code, severity, message })
  const totals = context.totals ?? calculateDocumentTotals(document)
  const isInvoice = document.type === 'INVOICE'
  const { customer } = document

  // ---------- Kunde ----------
  if (!customer.name.trim()) add('CUSTOMER_NAME_MISSING', 'error', 'Der Name des Kunden fehlt.', ['customer', 'name'])
  if (!customer.address.trim()) {
    const required = isInvoice && totals.grossCents > SMALL_INVOICE_THRESHOLD_CENTS
    add(
      'CUSTOMER_ADDRESS_MISSING',
      required ? 'error' : 'warning',
      required
        ? 'Die Anschrift des Kunden fehlt (Pflichtangabe auf Rechnungen über 400 € brutto).'
        : 'Die Anschrift des Kunden fehlt.',
      ['customer', 'address'],
    )
  }
  if (isInvoice && totals.grossCents > RECIPIENT_UID_THRESHOLD_CENTS && customer.isBusiness && !customer.uid?.trim()) {
    add(
      'RECIPIENT_UID_MISSING',
      'warning',
      'Bei Rechnungen über 10.000 € brutto an Unternehmen ist die UID des Empfängers anzugeben.',
      ['customer', 'uid'],
    )
  }

  // ---------- Leistungszeitraum ----------
  if (isInvoice && document.servicePeriod === null) {
    add(
      'SERVICE_PERIOD_MISSING',
      'error',
      'Das Leistungsdatum bzw. der Leistungszeitraum fehlt (Pflichtangabe auf Rechnungen).',
      ['servicePeriod'],
    )
  }

  // ---------- Positionen ----------
  const { items } = document
  const numbers = derivePositionNumbers(items)
  const hasGroups = items.some((item) => item.type === 'GROUP')
  if (!items.some((item) => item.type === 'POSITION')) {
    add('NO_POSITIONS', 'error', 'Der Beleg enthält keine Positionen.', ['items'])
  }
  if (hasGroups && items[0]?.type !== 'GROUP') {
    add(
      'GROUP_NOT_FIRST',
      'warning',
      'Das erste Element ist keine Gruppe – Positionen vor der ersten Gruppe gehören zu keiner Gruppe.',
      ['items', 0],
    )
  }
  const checkDiscount = (percent: number, what: string, path: (string | number)[]) => {
    if (percent < 0 || percent > 100) {
      add('DISCOUNT_OUT_OF_RANGE', 'error', `${what}: Rabatt ${formatPercent(percent)} % liegt außerhalb von 0–100 %.`, path)
    } else if (percent === 100) {
      add('DISCOUNT_FULL', 'warning', `${what}: 100 % Rabatt – der Betrag ist 0,00 €.`, path)
    }
  }
  checkDiscount(document.discountPercent, 'Belegrabatt', ['discountPercent'])
  items.forEach((item, index) => {
    const pos = positionLabel(numbers.get(item.id) ?? String(index + 1))
    if (item.type === 'GROUP') {
      const next = items[index + 1]
      if (!next || next.type === 'GROUP') {
        add('EMPTY_GROUP', 'info', `Die Gruppe ${pos} „${item.title}“ enthält keine Positionen.`, ['items', index])
      }
      return
    }
    checkDiscount(item.discountPercent, `Position ${pos}`, ['items', index, 'discountPercent'])
    item.alternatives.forEach((alternative, altIndex) =>
      checkDiscount(alternative.discountPercent, `Alternative zu Position ${pos}`, [
        'items',
        index,
        'alternatives',
        altIndex,
        'discountPercent',
      ]),
    )
    if (isInvoice && item.alternatives.length > 0) {
      add(
        'ALTERNATIVES_ON_INVOICE',
        'warning',
        `Position ${pos} hat Alternativen – Rechnungen sollten keine Alternativen enthalten (sie werden gedruckt, zählen aber nicht zur Summe).`,
        ['items', index, 'alternatives'],
      )
    }
  })

  // ---------- Summen ----------
  if (items.some((item) => item.type === 'POSITION')) {
    if (totals.grossCents === 0) add('TOTAL_ZERO', 'info', 'Die Summe des Belegs ist 0,00 €.', ['items'])
    else if (totals.grossCents < 0) {
      add('TOTAL_NEGATIVE', 'warning', `Die Summe des Belegs ist negativ (${formatMoney(totals.grossCents)} brutto).`, ['items'])
    }
  }

  // ---------- Firma (Absender) ----------
  if (context.company === null) {
    add('COMPANY_MISSING', 'error', 'Die Firmendaten fehlen (Einstellungen → Firma) – ohne sie kann kein PDF erstellt werden.')
  } else if (context.company && isInvoice && !context.company.uid.trim()) {
    add('COMPANY_UID_MISSING', 'error', 'Die UID des Absenders fehlt in den Firmendaten (Pflichtangabe auf Rechnungen).')
  }

  // ---------- Nummer ----------
  if (context.numbers) {
    const { pattern, usedNumbers, change } = context.numbers
    const used = [...usedNumbers]
    if (change && change.previousNumber && document.number === null) {
      checks.push(freedNumberCheck({ type: document.type, number: change.previousNumber, pattern, usedNumbers: used }))
    }
    const warnings = checkNumberChange({
      pattern,
      number: document.number,
      previousNumber: change ? change.previousNumber : null,
      date: document.date,
      usedNumbers: used,
    })
    for (const warning of warnings) {
      if (!change && CHANGE_ONLY_CODES.has(warning.code)) continue
      add(warning.code, numberSeverity(warning.code, document.type), warning.message, ['number'])
    }
  }

  return checks
}

/** true, wenn eine Prüfung den Export verhindert (Schweregrad `error`). */
export function hasErrors(checks: readonly Pick<Check, 'severity'>[]): boolean {
  return checks.some((check) => check.severity === 'error')
}
