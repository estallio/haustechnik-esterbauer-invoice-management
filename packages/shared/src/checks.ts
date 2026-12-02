// Prüfungen, die Hinweise liefern, aber nichts blockieren (z. B. Pflichtangaben auf Rechnungen).
import type { CustomerSnapshot, DocumentType } from './schemas.ts'

/** Ab diesem Bruttobetrag (in Cent, exklusive) muss die UID des Empfängers auf der Rechnung stehen (AT, § 11 UStG). */
export const RECIPIENT_UID_THRESHOLD_CENTS = 1_000_000

export type DocumentWarningCode = 'RECIPIENT_UID_MISSING'

export interface DocumentWarning {
  code: DocumentWarningCode
  /** Deutscher Hinweistext für die UI. */
  message: string
}

export interface DocumentCheckInput {
  type: DocumentType
  customer: Pick<CustomerSnapshot, 'uid' | 'isBusiness'>
  /** Bruttobetrag in Cent (aus `calculateDocumentTotals`). */
  grossCents: number
}

/** Hinweise zu Pflichtangaben: Rechnung über 10.000 € brutto an ein Unternehmen ohne UID. */
export function checkDocument(input: DocumentCheckInput): DocumentWarning[] {
  const warnings: DocumentWarning[] = []
  if (
    input.type === 'INVOICE' &&
    input.grossCents > RECIPIENT_UID_THRESHOLD_CENTS &&
    input.customer.isBusiness &&
    !input.customer.uid?.trim()
  ) {
    warnings.push({
      code: 'RECIPIENT_UID_MISSING',
      message: 'Bei Rechnungen über 10.000 € brutto an Unternehmen ist die UID des Empfängers anzugeben.',
    })
  }
  return warnings
}
