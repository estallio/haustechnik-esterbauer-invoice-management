// Baut aus den Typst-Beispieldaten (`apps/pdf/templates/sample-v2*.json`) einen Beleg im neuen Modell.
import { parseDate } from '../dates.ts'
import { eurosToCents } from '../money.ts'
import { DocumentSchema } from '../schemas.ts'
import type { Document } from '../schemas.ts'
import { TypstDocumentDataSchema } from '../typst.ts'
import type { TypstAlternative } from '../typst.ts'

const line = (p: TypstAlternative) => ({
  id: p.id,
  title: p.title,
  text: p.text,
  quantity: p.amount,
  unit: p.unit,
  unitPriceCents: eurosToCents(p.price),
  discountPercent: p.discount ?? 0,
})

export function documentFromSample(raw: unknown): Document {
  const sample = TypstDocumentDataSchema.parse(raw)
  const now = '2027-03-12T08:00:00.000Z'
  return DocumentSchema.parse({
    id: `doc-${sample.documentId}`,
    type: sample.type,
    number: sample.documentId,
    date: parseDate(sample.date),
    ...(sample.validUntil ? { validUntil: parseDate(sample.validUntil) } : {}),
    servicePeriod: sample.servicePeriod ? { kind: 'TEXT', text: sample.servicePeriod } : null,
    customer: { ...sample.customer, customerNumber: sample.customerId ?? null, isBusiness: Boolean(sample.customer.uid) },
    subject: sample.subject ?? '',
    headline: sample.headline,
    headerText: sample.headerText,
    footerText: sample.footerText,
    vatRate: sample.tax,
    discountPercent: sample.discount ?? 0,
    items: sample.positions.map((p) =>
      p.type === 'GROUP' ? { id: p.id, type: 'GROUP', title: p.title } : { ...line(p), type: 'POSITION', alternatives: p.alternatives.map(line) },
    ),
    createdAt: now,
    updatedAt: now,
  })
}
