// Prüfungen (Checks) – Grundsatz „frei bearbeitbar + Prüfungen“: Fast alles bleibt frei bearbeitbar; statt zu
// blockieren meldet `runChecks` Probleme mit Schweregrad Hinweis (`info`) / Warnung (`warning`) / Fehler (`error`).
// Speichern scheitert nie an Prüfungen; Fehler verhindern höchstens das Ausstellen (siehe `hasErrors`).
import { z } from 'zod'

import { calculateDocumentTotals, calculateListTotal } from './calc.ts'
import type { DocumentTotals } from './calc.ts'
import { formatDate } from './dates.ts'
import { formatMoney, formatPercent } from './money.ts'
import { NUMBER_WARNING_CODES, checkNumberChange, hasHigherNumber } from './numberRanges.ts'
import type { NumberWarningCode, UsedNumberInput } from './numberRanges.ts'
import { alternativeLetter, derivePositionNumbers, positionLabel } from './positionNumbers.ts'
import { positionMargin } from './pricing.ts'
import { INVOICE_STATUS_LABELS } from './schemas.ts'
import type { Document, DocumentType, InvoiceStatus } from './schemas.ts'
import type { Company } from './typst.ts'

/** Ab diesem Bruttobetrag (in Cent, exklusive) muss die UID des Empfängers auf der Rechnung stehen (AT, § 11 UStG). */
export const RECIPIENT_UID_THRESHOLD_CENTS = 1_000_000

/**
 * Bis zu diesem Bruttobetrag (in Cent, inklusive) gilt eine Rechnung als Kleinbetragsrechnung (§ 11 Abs. 6 UStG):
 * Name und Anschrift des Empfängers sowie die UID des Absenders sind dann keine Pflichtangaben (nur Warnungen).
 * Gilt nicht bei Übergang der Steuerschuld.
 */
export const SMALL_INVOICE_THRESHOLD_CENTS = 40_000

/**
 * Rechnungsstatus, die eine ausgestellte Rechnung erwarten lassen. Der Status ist frei setzbar; ohne Ausstellen gibt es
 * die Warnung `STATUS_NOT_ISSUED`.
 */
export const INVOICE_STATUSES_EXPECTING_ISSUE: readonly InvoiceStatus[] = ['SENT', 'PAID']

// Übergang der Steuerschuld: `toTypstData` übergibt `reverseCharge`, das Template druckt den Hinweis unter dem Summenblock.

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
  /** Position/Alternative ohne Bezeichnung (leer: auch ohne Zusatztext und mit 0,00 € – würde so gedruckt). */
  'POSITION_TITLE_MISSING',
  'ALTERNATIVES_ON_INVOICE',
  'DISCOUNT_OUT_OF_RANGE',
  'DISCOUNT_FULL',
  /** Verkaufspreis (nach Positionsrabatt) unter dem Einkaufspreis aus der Preisherkunft. */
  'BELOW_PURCHASE_PRICE',
  'TOTAL_ZERO',
  'TOTAL_NEGATIVE',
  /** Übergang der Steuerschuld ohne UID des Empfängers. */
  'REVERSE_CHARGE_UID_MISSING',
  /** 0 % USt. ohne Übergang der Steuerschuld. */
  'VAT_ZERO',
  'COMPANY_MISSING',
  'COMPANY_UID_MISSING',
  /** Rechnung ist als versendet/bezahlt markiert, wurde aber noch nicht ausgestellt (Warnung). */
  'STATUS_NOT_ISSUED',
  /** Ausgestellte Rechnung löschen bzw. umnummerieren: nur mit Bestätigung. */
  'ISSUED_INVOICE_DELETE',
  'ISSUED_INVOICE_RENUMBER',
  /** Beim Ausstellen wurde das Rechnungsdatum auf das Ausstellungsdatum gesetzt. */
  'DATE_SET_TO_ISSUE_DATE',
  /** Nummer wird frei (Beleg gelöscht oder Nummer entfernt). */
  'NUMBER_FREED',
  /** Nummer eines ausgestellten Belegs bleibt gesperrt (wird nie erneut vergeben). */
  'NUMBER_RETIRED',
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
   * Firmendaten (Absender). `null` = nicht hinterlegt → Fehler `COMPANY_MISSING` (kein Ausstellen möglich).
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
     * geprüft (Format, Jahr, Lücke davor, Datumsreihenfolge). `previousNumberRetired`: die bisherige Nummer war
     * ausgestellt und bleibt gesperrt (Hinweis `NUMBER_RETIRED` statt „wird frei“).
     */
    change?: { previousNumber: string | null; previousNumberRetired?: boolean }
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
  /** Der Beleg wurde bereits ausgestellt (endgültiges PDF erzeugt). */
  issued?: boolean
}): Check {
  const { type, number } = input
  const label = NUMBER_LABELS[type]
  const higher = hasHigherNumber(input.pattern, number, input.usedNumbers)
  let message: string
  if (higher === true) message = `${label} ${number} wird frei – Lücke im Nummernkreis.`
  else if (higher === false) message = `${label} ${number} wird frei und als nächste Nummer erneut vergeben.`
  else message = `${label} ${number} wird frei.`
  if (input.issued) message += ` Der Beleg wurde bereits ausgestellt.`
  return { code: 'NUMBER_FREED', severity: type === 'INVOICE' ? 'warning' : 'info', message, path: ['number'] }
}

/** Hinweis: Die Nummer eines ausgestellten Belegs bleibt gesperrt und wird nie erneut vergeben. */
export function retiredNumberCheck(type: DocumentType, number: string): Check {
  return {
    code: 'NUMBER_RETIRED',
    severity: 'info',
    message: `${NUMBER_LABELS[type]} ${number} wurde bereits ausgestellt und bleibt gesperrt – sie wird nicht erneut vergeben.`,
    path: ['number'],
  }
}

/**
 * Prüfungen beim (endgültigen) Löschen eines Belegs: Wird eine Nummer frei? Die Nummer eines ausgestellten Belegs
 * wird nicht frei (`NUMBER_RETIRED`).
 */
export function checkDocumentDeletion(
  document: Pick<Document, 'type' | 'number' | 'issuedAt'>,
  context: { pattern: string; usedNumbers: Iterable<UsedNumberInput> },
): Check[] {
  if (!document.number) return []
  if (document.issuedAt !== null) return [retiredNumberCheck(document.type, document.number)]
  return [freedNumberCheck({ type: document.type, number: document.number, pattern: context.pattern, usedNumbers: context.usedNumbers })]
}

/** Alle Prüfungen eines Belegs. Reihenfolge: Kunde, Leistungszeitraum, Status, Positionen, Summen, Firma, Nummer. */
export function runChecks(document: Document, context: CheckContext = {}): Check[] {
  const checks: Check[] = []
  const add = (code: CheckCode, severity: CheckSeverity, message: string, path?: (string | number)[]) =>
    checks.push(path ? { code, severity, message, path } : { code, severity, message })
  const totals = context.totals ?? calculateDocumentTotals(document)
  const isInvoice = document.type === 'INVOICE'
  const { customer } = document

  // ---------- Kunde ----------
  const grossAbs = Math.abs(totals.grossCents)
  const reverseCharge = document.reverseCharge
  /** Kleinbetragsrechnung (§ 11 Abs. 6 UStG): bis 400 € brutto, nicht bei Übergang der Steuerschuld. */
  const smallInvoice = isInvoice && !reverseCharge && grossAbs <= SMALL_INVOICE_THRESHOLD_CENTS
  if (!customer.name.trim()) {
    add(
      'CUSTOMER_NAME_MISSING',
      smallInvoice ? 'warning' : 'error',
      smallInvoice
        ? 'Der Name des Kunden fehlt (bei Kleinbetragsrechnungen bis 400 € brutto keine Pflichtangabe).'
        : 'Der Name des Kunden fehlt.',
      ['customer', 'name'],
    )
  }
  if (!customer.address.trim()) {
    const required = isInvoice && !smallInvoice
    add(
      'CUSTOMER_ADDRESS_MISSING',
      required ? 'error' : 'warning',
      required
        ? 'Die Anschrift des Kunden fehlt (Pflichtangabe auf Rechnungen über 400 € brutto).'
        : 'Die Anschrift des Kunden fehlt.',
      ['customer', 'address'],
    )
  }
  const recipientUidMissing = !customer.uid?.trim()
  if (reverseCharge && recipientUidMissing) {
    add(
      'REVERSE_CHARGE_UID_MISSING',
      isInvoice ? 'error' : 'warning',
      'Bei Übergang der Steuerschuld (§ 19 Abs. 1a UStG) ist die UID des Empfängers anzugeben.',
      ['customer', 'uid'],
    )
  } else if (isInvoice && grossAbs > RECIPIENT_UID_THRESHOLD_CENTS && customer.isBusiness && recipientUidMissing) {
    add(
      'RECIPIENT_UID_MISSING',
      'error',
      'Bei Rechnungen über 10.000 € brutto an Unternehmen ist die UID des Empfängers anzugeben.',
      ['customer', 'uid'],
    )
  }

  // ---------- Leistungszeitraum ----------
  if (isInvoice && document.servicePeriod === null) {
    add(
      'SERVICE_PERIOD_MISSING',
      'warning',
      'Das Leistungsdatum bzw. der Leistungszeitraum fehlt (gehört auf jede Rechnung; ohne Angabe gilt meist das Rechnungsdatum).',
      ['servicePeriod'],
    )
  }

  // ---------- Status ----------
  if (document.type === 'INVOICE' && document.issuedAt === null && INVOICE_STATUSES_EXPECTING_ISSUE.includes(document.status)) {
    add(
      'STATUS_NOT_ISSUED',
      'warning',
      `Die Rechnung ist als „${INVOICE_STATUS_LABELS[document.status]}“ markiert, wurde aber noch nicht ausgestellt ` +
        '(kein endgültiges PDF, ggf. keine Rechnungsnummer). Bitte die Rechnung ausstellen.',
      ['status'],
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
    // Without a title the PDF prints a bare row („2.1  1 Stück  0,00 €“) – a warning, never blocking.
    const checkTitle = (line: typeof item | (typeof item.alternatives)[number], what: string, path: (string | number)[]) => {
      if (line.title.trim()) return
      const empty = !line.text.trim() && calculateListTotal(line) === 0
      add(
        'POSITION_TITLE_MISSING',
        'warning',
        empty
          ? `${what} ist leer (keine Bezeichnung, ${formatMoney(0)}) – sie wird so gedruckt. Bezeichnung ergänzen oder Zeile löschen.`
          : `${what} hat keine Bezeichnung.`,
        [...path, 'title'],
      )
    }
    checkTitle(item, `Position ${pos}`, ['items', index])
    item.alternatives.forEach((alternative, altIndex) =>
      checkTitle(alternative, `Alternative ${alternativeLetter(altIndex)} zu Position ${pos}`, ['items', index, 'alternatives', altIndex]),
    )
    checkDiscount(item.discountPercent, `Position ${pos}`, ['items', index, 'discountPercent'])
    const margin = positionMargin(item)
    if (margin && margin.marginCents < 0) {
      add(
        'BELOW_PURCHASE_PRICE',
        'warning',
        `Position ${pos}: Verkaufspreis ${formatMoney(margin.netUnitPriceCents)} liegt unter dem Einkaufspreis ${formatMoney(margin.purchasePriceCents)}.`,
        ['items', index, 'unitPriceCents'],
      )
    }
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

  // ---------- Summen, USt. ----------
  if (items.some((item) => item.type === 'POSITION')) {
    if (totals.grossCents === 0) add('TOTAL_ZERO', 'info', 'Die Summe des Belegs ist 0,00 €.', ['items'])
    else if (totals.grossCents < 0) {
      add('TOTAL_NEGATIVE', 'warning', `Die Summe des Belegs ist negativ (${formatMoney(totals.grossCents)} brutto).`, ['items'])
    }
    if (!reverseCharge && document.vatRate === 0) {
      add(
        'VAT_ZERO',
        'warning',
        '0 % USt. ohne Übergang der Steuerschuld – bitte prüfen (Steuerbefreiung im Text begründen bzw. „Übergang der Steuerschuld“ aktivieren).',
        ['vatRate'],
      )
    }
  }

  // ---------- Firma (Absender) ----------
  if (context.company === null) {
    add('COMPANY_MISSING', 'error', 'Die Firmendaten fehlen (Einstellungen → Firma) – ohne sie kann kein PDF erstellt werden.')
  } else if (context.company && isInvoice && !context.company.uid.trim()) {
    add(
      'COMPANY_UID_MISSING',
      smallInvoice ? 'warning' : 'error',
      smallInvoice
        ? 'Die UID des Absenders fehlt in den Firmendaten (bei Kleinbetragsrechnungen bis 400 € brutto keine Pflichtangabe).'
        : 'Die UID des Absenders fehlt in den Firmendaten (Pflichtangabe auf Rechnungen).',
    )
  }

  // ---------- Nummer ----------
  if (context.numbers) {
    const { pattern, usedNumbers, change } = context.numbers
    const used = [...usedNumbers]
    const retired = Boolean(change?.previousNumberRetired && change.previousNumber && change.previousNumber !== document.number)
    if (retired) checks.push(retiredNumberCheck(document.type, change!.previousNumber!))
    else if (change && change.previousNumber && document.number === null) {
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
      if (retired && warning.code === 'PREVIOUS_NUMBER_FREED') continue
      add(warning.code, numberSeverity(warning.code, document.type), warning.message, ['number'])
    }
  }

  return checks
}

// ---------- Prüfungen der API (Ausstellen, Löschen, Umnummerieren) ----------

/**
 * Fehler: Eine ausgestellte Rechnung soll gelöscht bzw. umnummeriert werden. Das ist nur mit ausdrücklicher
 * Bestätigung möglich (die bisherige Nummer bleibt gesperrt); rechtlich sauber ist Stornieren + Gutschrift.
 */
export function issuedInvoiceChangeCheck(action: 'delete' | 'renumber', number: string | null): Check {
  const label = number ? `Die Rechnung ${number}` : 'Die Rechnung'
  const what = action === 'delete' ? 'gelöscht' : 'umnummeriert'
  return {
    code: action === 'delete' ? 'ISSUED_INVOICE_DELETE' : 'ISSUED_INVOICE_RENUMBER',
    severity: 'error',
    message:
      `${label} wurde bereits ausgestellt und kann nur mit ausdrücklicher Bestätigung ${what} werden ` +
      '(wird protokolliert, die bisherige Nummer bleibt gesperrt). Empfohlen: die Rechnung stornieren (Status „Storniert“) ' +
      'und eine Gutschrift bzw. neue Rechnung ausstellen.',
    path: action === 'delete' ? [] : ['number'],
  }
}

/** Hinweis: Beim Ausstellen wurde das (frühere) Rechnungsdatum auf das Ausstellungsdatum gesetzt. */
export function issueDateCheck(previousDate: string, issueDate: string): Check {
  return {
    code: 'DATE_SET_TO_ISSUE_DATE',
    severity: 'info',
    message: `Das Rechnungsdatum wurde beim Ausstellen vom ${formatDate(previousDate)} auf den ${formatDate(issueDate)} (Ausstellungsdatum) gesetzt.`,
    path: ['date'],
  }
}

/** true, wenn eine Prüfung das Ausstellen verhindert (Schweregrad `error`). */
export function hasErrors(checks: readonly Pick<Check, 'severity'>[]): boolean {
  return checks.some((check) => check.severity === 'error')
}
